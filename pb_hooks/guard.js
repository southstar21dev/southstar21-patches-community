// SPDX-License-Identifier: AGPL-3.0-or-later
// What every request goes through, before PocketBase's limits and routes and after them.
//
//   DASHBOARD=on    opens PocketBase's dashboard (/_/) and signing in to it. Left out: closed.
//                   Tokens made earlier keep working either way.
//   ORIGIN_KEY      at least 32 characters that Cloudflare adds to each request as X-Origin-Key (a
//                   Transform Rule). With it, whoever reaches this server past Cloudflare gets
//                   nothing. Left out: not checked, and the visitor's address is only as good as
//                   the host's firewall.

const HOUR = 3600 * 1000;
/** Wrong dashboard passwords an hour, from all addresses together. */
const MAX_GUESSES = 20;
/** The most a request may send, but for reports with screenshots (their route has its own). */
const MAX_BODY = 64 << 10;
const MAX_WEBHOOK = 1 << 20;
/** Ways to sign in to the dashboard, or to get a new password for it. */
const DOORS = /^\/api\/collections\/([^/]+)\/(auth-with-|auth-methods|request-|confirm-)/;

function env(key) {
  return ($os.getenv(key) || "").trim();
}

function dashboardOpen() {
  return env("DASHBOARD").toLowerCase() === "on";
}

/** An IPv6 home line has a whole /64 to itself: its first half stands for all of it. */
function sameLine(address) {
  const ip = String(address || "").trim();
  if (ip.indexOf(":") < 0 || /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(ip)) return ip;
  const halves = ip.split("::");
  const head = halves[0] ? halves[0].split(":") : [];
  if (halves.length > 1) {
    const tail = halves[1] ? halves[1].split(":") : [];
    while (head.length + tail.length < 8) head.push("0");
    head.push.apply(head, tail);
  }
  return head.slice(0, 4).map((g) => g || "0").join(":") + "::";
}

/**
 * Around everything but the request log: puts the visitor's address into the form the limits
 * count, and leaves the log only what the privacy policy says: time, path and status.
 */
function around(e) {
  const header = e.request.header;
  const ip = header.get("CF-Connecting-IP");
  if (ip) header.set("CF-Connecting-IP", sameLine(ip));
  const out = e.response.header();
  out.set("Referrer-Policy", "no-referrer");
  if (env("APP_URL").indexOf("https://") === 0) out.set("Strict-Transport-Security", "max-age=31536000");
  const path = e.request.url.path;
  if (path.indexOf("/_/") !== 0) {
    // Answers are data; the pages that show something set their own.
    out.set("Content-Security-Policy", "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  }
  if (/^\/(review\/|api\/community\/(bugs|review)|api\/collections\/users\/)/.test(path)) out.set("Cache-Control", "no-store");
  try {
    return e.next();
  } finally {
    e.request.url.rawQuery = "";
    header.del("User-Agent");
    header.del("Referer");
  }
}

/** Before the limits: who gets in at all. */
function door(e) {
  const path = e.request.url.path;
  const key = env("ORIGIN_KEY");
  if (key) {
    const inside = path === "/api/health" && /^(127\.|::1$)/.test(e.remoteIP());
    if (!inside && !$security.equal(e.request.header.get("X-Origin-Key") || "", key)) throw new ForbiddenError("Not from here.");
    e.request.header.del("X-Origin-Key");
  }
  if (/^\/_(\/|$)/.test(path) && !dashboardOpen()) throw new NotFoundError("Not found.");
  const m = DOORS.exec(path);
  if (!m || !isAdmins(e.app, m[1])) return e.next();
  if (!dashboardOpen()) throw new NotFoundError("Not found.");
  return guess(e);
}

/** PocketBase takes a collection's name or its id. */
function isAdmins(app, nameOrId) {
  try {
    return app.findCachedCollectionByNameOrId(nameOrId).name === "_superusers";
  } catch (_) {
    return false;
  }
}

function recentGuesses(old) {
  const now = Date.now();
  return JSON.parse(old || "[]").filter((t) => t > now - HOUR);
}

/** Signing in to the dashboard: wrong passwords count for everyone together, wherever they come from. */
function guess(e) {
  const store = e.app.store();
  if (recentGuesses(store.get("guard:guesses")).length >= MAX_GUESSES) {
    throw new TooManyRequestsError("Too many wrong passwords. Try again in an hour.");
  }
  try {
    return e.next();
  } catch (err) {
    store.setFunc("guard:guesses", (old) => JSON.stringify(recentGuesses(old).concat(Date.now())));
    e.app.logger().warn("A dashboard sign-in failed", "failedThisHour", recentGuesses(store.get("guard:guesses")).length);
    throw err;
  }
}

/** After the limits: how much a request may send. */
function size(e) {
  const method = e.request.method;
  if (method === "GET" || method === "HEAD" || method === "OPTIONS" || e.hasSuperuserAuth()) return e.next();
  const path = e.request.url.path;
  if (/^\/api\/community\/bugs\/?$/.test(path)) return e.next();
  return $apis.bodyLimit(path === "/api/community/github/webhook" ? MAX_WEBHOOK : MAX_BODY).func(e);
}

module.exports = { around, door, size, sameLine, env };

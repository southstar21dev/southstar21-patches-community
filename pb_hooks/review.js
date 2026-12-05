// SPDX-License-Identifier: AGPL-3.0-or-later
// Reviewing themes from outside the dashboard: my issue tracker app asks for the queue of
// themes waiting for review and sends Approve or Reject, with one key set in the environment.
//
//   REVIEW_KEY   at least 32 characters, sent as the X-Review-Key header (not Authorization,
//                which PocketBase reads as its own sign-in). Left out: off.
//
// GET  /api/community/review/queue   the themes waiting, oldest first, and the last decided
// POST /api/community/review/{id}    {"decision": "approve", "reject" or "undo", "note": "why"}
// GET  /review/{id}?sig=…            a theme's page while it waits (the queue gives the link)

/** Fewer characters than this and the key is treated as not set. */
const MIN_KEY = 32;

function reviewKey() {
  const key = ($os.getenv("REVIEW_KEY") || "").trim();
  return key.length >= MIN_KEY ? key : "";
}

/** Throws unless the request carries the review key. */
function requireKey(e) {
  const key = reviewKey();
  // Off: as if these routes weren't there.
  if (!key) throw new NotFoundError("Not found.");
  const given = (e.request.header.get("X-Review-Key") || "").trim();
  if (!given || !$security.equal(given, key)) throw new UnauthorizedError("That review key isn't right.");
}

/** The preview link's signature: only the key's holder can make one, and nothing is stored. */
function signature(id) {
  return $security.hs256("review:" + id, reviewKey()).substring(0, 32);
}

function siteURL(app) {
  return (app.settings().meta.appURL || "").replace(/\/+$/, "");
}

/** A time as the apps read it: 2026-12-04T10:00:00Z. */
function iso(dt) {
  return dt.string().replace(" ", "T").replace(/\.\d+Z$/, "Z");
}

/** A theme as the tracker shows it: its name, who shared it, its code and its bar to draw. */
function item(app, base, theme) {
  const community = require(`${__hooks}/community.js`);
  const buildcode = require(`${__hooks}/buildcode.js`);
  const creator = theme.expandedOne("creator");
  const handle = creator ? creator.getString("handle") : "";
  const code = theme.getString("code");
  let bar = null;
  try {
    bar = community.preview(buildcode.decode(code), 340);
  } catch (_) {
    // A code from before a format change: shown without its bar.
  }
  return {
    id: theme.id,
    title: theme.getString("name"),
    subtitle: handle ? "by " + handle : "",
    detail: code,
    created: iso(theme.getDateTime("created")),
    preview: `${base}/review/${theme.id}?sig=${signature(theme.id)}`,
    decide: `${base}/api/community/review/${theme.id}`,
    bar,
  };
}

/**
 * GET /api/community/review/queue: the themes waiting, oldest first, and the 30 decided last
 * (here or in the dashboard), newest first, for Undo.
 */
function queue(e) {
  requireKey(e);
  const base = siteURL(e.app);
  const waiting = e.app.findRecordsByFilter("themes", 'status = "pending"', "created", 100, 0);
  const decided = e.app.findRecordsByFilter("themes", 'status != "pending"', "-updated", 30, 0);
  e.app.expandRecords(waiting.concat(decided), ["creator"], null);
  return e.json(200, {
    title: "Community themes",
    items: waiting.map((t) => item(e.app, base, t)),
    recent: decided.map((t) => Object.assign(item(e.app, base, t), {
      decision: t.getString("status"),
      note: t.getString("note"),
      decided: iso(t.getDateTime("updated")),
    })),
  });
}

/**
 * POST /api/community/review/{id}: {"decision": "approve", "reject" (with a "note") or "undo"}.
 * Undo puts a decided theme back in the queue.
 */
function decide(e) {
  requireKey(e);
  let theme = null;
  try {
    theme = e.app.findRecordById("themes", e.request.pathValue("id"));
  } catch (_) {
    throw new NotFoundError("This theme is gone: its creator deleted it.");
  }
  const body = e.requestInfo().body || {};
  const decision = String(body.decision || "");
  if (decision !== "approve" && decision !== "reject" && decision !== "undo") {
    throw new BadRequestError('Send "approve", "reject" or "undo".');
  }
  const status = theme.getString("status");
  const name = theme.getString("name");
  if (decision === "undo") {
    if (status === "pending") return e.json(409, { status: 409, message: "It's waiting for review already.", data: {} });
    theme.set("status", "pending");
    theme.set("note", "");
    e.app.save(theme);
    return e.json(200, { decision: "pending", message: `“${name}” is waiting for review again.` });
  }
  if (status !== "pending") return e.json(409, { status: 409, message: `It was ${status} already.`, data: {} });
  const note = String(body.note || "").replace(/\s+/g, " ").trim().substring(0, 200);
  theme.set("status", decision === "approve" ? "approved" : "rejected");
  theme.set("note", decision === "approve" ? "" : note);
  e.app.save(theme);
  return e.json(200, {
    decision: decision === "approve" ? "approved" : "rejected",
    message: decision === "approve"
      ? `“${name}” is in the gallery now.`
      : note ? `“${name}” was turned down. Its creator sees your reason.` : `“${name}” was turned down.`,
  });
}

/** GET /review/{id}?sig=…: the theme's page while it waits. */
function previewPage(e) {
  const id = e.request.pathValue("id");
  let theme = null;
  try {
    theme = e.app.findRecordById("themes", id);
  } catch (_) {
    // Deleted by its creator.
  }
  // Decided since: an approved theme has its public page.
  if (theme && theme.getString("status") === "approved") return e.redirect(302, "/t/" + id);
  const sig = e.request.url.query().get("sig");
  const valid = !!(theme && reviewKey() && sig && $security.equal(sig, signature(id)));
  if (!valid) return e.html(404, $template.loadFiles(`${__hooks}/views/missing.html`).render({}));
  return e.html(200, require(`${__hooks}/community.js`).renderTheme(e.app, theme, true));
}

module.exports = { queue, decide, previewPage };

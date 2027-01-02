// SPDX-License-Identifier: AGPL-3.0-or-later
// Reviewing themes from outside the dashboard: my issue tracker app asks for the queue of
// themes waiting for review and sends Approve or Reject, with one key set in the environment.
//
//   REVIEW_KEY   at least 32 characters, sent as the X-Review-Key header (not Authorization,
//                which PocketBase reads as its own sign-in). Left out: off.
//
// GET  /api/community/review/queue   the themes and bug reports waiting, oldest first, and the
//                                    last decided; each item says its "kind": "theme" or "bug",
//                                    and its "app".
//                                    "bug" is a report from an app: its "app", and "report",
//                                    "bug" or "suggestion"
// POST /api/community/review/{id}    a theme: {"decision": "approve", "reject" or "undo", "note"}
// GET  /review/{id}?sig=…            a theme's page while it waits (the queue gives the link)
//
// Bug reports from the app (see bugs.js), in the same queue and on their own:
//
// GET  /api/community/review/bugs/queue  only the reports
// POST /api/community/review/bugs/{id}   {"decision": "approve", "reject" or "undo"}
// GET  /review/bug/{id}?sig=…            the issue it would make, screenshots included
// GET  /review/bug/{id}/shot/{n}?sig=…   one of its screenshots, while the server has them
//
// Health status messages, written with the same key: see health.js.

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

/** Days a preview link works. The queue makes new ones each time. */
const LINK_DAYS = 7;

/** What [until] (8 hex digits, a time in seconds) and [what] are signed with. */
function seal(what, until) {
  return until + $security.hs256(what + ":" + until, reviewKey()).substring(0, 24);
}

/** The preview link's signature: only the key's holder can make one, and nothing is stored. */
function signature(id) {
  return sign("review:" + id);
}

/** A bug report's links' signature: never the same as a theme's with the same id. */
function bugSignature(id) {
  return sign("review-bug:" + id);
}

function sign(what) {
  return seal(what, Math.floor(Date.now() / 1000 + LINK_DAYS * 86400).toString(16).padStart(8, "0"));
}

/** Whether [sig] is one of ours for [what], and still good. */
function signed(what, sig) {
  if (!reviewKey() || !/^[0-9a-f]{32}$/.test(sig || "")) return false;
  const until = sig.substring(0, 8);
  return $security.equal(sig, seal(what, until)) && parseInt(until, 16) * 1000 > Date.now();
}

/** What was decided, in the log: never by name, title or text. */
function logged(app, kind, id, decision) {
  app.logger().info("Reviewed", "kind", kind, "id", id, "decision", decision);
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
    kind: "theme",
    app: theme.getString("app") || "instagram",
    title: theme.getString("name"),
    subtitle: handle ? "by " + handle : "",
    detail: code,
    created: iso(theme.getDateTime("created")),
    preview: `${base}/review/${theme.id}?sig=${signature(theme.id)}`,
    decide: `${base}/api/community/review/${theme.id}`,
    bar,
  };
}

/** A decided theme as Undo shows it. */
function decidedTheme(app, base, t) {
  return Object.assign(item(app, base, t), {
    decision: t.getString("status"),
    note: t.getString("note"),
    decided: iso(t.getDateTime("updated")),
  });
}

/**
 * GET /api/community/review/queue: the themes and bug reports waiting, oldest first, and the 30
 * decided last (here or in the dashboard), newest first, for Undo.
 */
function queue(e) {
  requireKey(e);
  const base = siteURL(e.app);
  const waiting = e.app.findRecordsByFilter("themes", 'status = "pending"', "created", 100, 0);
  const decided = e.app.findRecordsByFilter("themes", 'status != "pending"', "-updated", 30, 0);
  e.app.expandRecords(waiting.concat(decided), ["creator"], null);
  const bugs = bugLists(e.app, base);
  const items = waiting.map((t) => item(e.app, base, t)).concat(bugs.items);
  items.sort((x, y) => (x.created < y.created ? -1 : x.created > y.created ? 1 : 0));
  const recent = decided.map((t) => decidedTheme(e.app, base, t)).concat(bugs.recent);
  recent.sort((x, y) => (x.decided > y.decided ? -1 : x.decided < y.decided ? 1 : 0));
  return e.json(200, { title: "Community", items: items, recent: recent.slice(0, 30) });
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
    logged(e.app, "theme", theme.id, decision);
    return e.json(200, { decision: "pending", message: `“${name}” is waiting for review again.` });
  }
  if (status !== "pending") return e.json(409, { status: 409, message: `It was ${status} already.`, data: {} });
  const note = String(body.note || "").replace(/\s+/g, " ").trim().substring(0, 200);
  theme.set("status", decision === "approve" ? "approved" : "rejected");
  theme.set("note", decision === "approve" ? "" : note);
  e.app.save(theme);
  logged(e.app, "theme", theme.id, decision);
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
  const valid = !!theme && signed("review:" + id, sig);
  if (!valid) return require(`${__hooks}/community.js`).missing(e);
  return require(`${__hooks}/community.js`).themeHTML(e, theme, true);
}

/**
 * A bug report as the tracker shows it: its title, patch and labels, what happened, the issue
 * it would make, and its screenshots behind signed links while the server has them.
 */
function bugItem(app, base, report) {
  const bugs = require(`${__hooks}/bugs.js`);
  const count = report.getStringSlice("shots").length;
  const sig = bugSignature(report.id);
  const shots = [];
  for (let n = 1; n <= count; n++) shots.push(`${base}/review/bug/${report.id}/shot/${n}?sig=${sig}`);
  const what = report.getString("what").replace(/\s+/g, " ").trim();
  // A crash that is on an issue already: approving it adds a comment there, no new issue.
  const same = report.getInt("issue") ? null : require(`${__hooks}/same.js`).sameCrash(app, report);
  return {
    id: report.id,
    kind: "bug",
    app: bugs.appOf(report),
    report: bugs.kindOf(report),
    title: report.getString("title"),
    subtitle: (same ? `Same crash as #${same.issue}, ` : "") + (report.getString("patch") || "No patch") +
      (count ? (count === 1 ? ", 1 screenshot" : `, ${count} screenshots`) : ""),
    detail: what.length > 280 ? what.substring(0, 279).trim() + "\u2026" : what,
    body: bugs.issueBody(report, count ? (count === 1 ? "1 screenshot" : `${count} screenshots`) : ""),
    labels: bugs.labelsOf(report),
    joins: same ? same.issue : 0,
    shots: shots,
    created: iso(report.getDateTime("created")),
    preview: `${base}/review/bug/${report.id}?sig=${sig}`,
    decide: `${base}/api/community/review/bugs/${report.id}`,
  };
}

/** The reports waiting, oldest first, and the 30 decided last, newest first. */
function bugLists(app, base) {
  const waiting = app.findRecordsByFilter("bug_reports", 'state = "checking"', "created", 100, 0);
  const decided = app.findRecordsByFilter("bug_reports", 'state != "checking"', "-updated", 30, 0);
  return {
    items: waiting.map((r) => bugItem(app, base, r)),
    recent: decided.map((r) => Object.assign(bugItem(app, base, r), {
      decision: r.getString("state") === "rejected" ? "rejected" : "approved",
      note: "",
      issue: r.getInt("issue"),
      url: r.getString("url"),
      error: r.getString("error"),
      decided: iso(r.getDateTime("updated")),
    })),
  };
}

/** GET /api/community/review/bugs/queue: only the bug reports. */
function bugQueue(e) {
  requireKey(e);
  const lists = bugLists(e.app, siteURL(e.app));
  return e.json(200, { title: "Bug reports", items: lists.items, recent: lists.recent });
}

/** The report a signed bug link is for, or null when the link isn't right. */
function signedReport(e) {
  const id = e.request.pathValue("id");
  const sig = e.request.url.query().get("sig");
  if (!signed("review-bug:" + id, sig)) return null;
  try {
    return e.app.findRecordById("bug_reports", id);
  } catch (_) {
    return null;
  }
}

function escapeHTML(v) {
  return String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * GET /review/bug/{id}?sig=…: the issue the report would make, as it reads before going public,
 * its screenshots shown. Once it's on GitHub, the issue itself.
 */
function bugPreview(e) {
  const report = signedReport(e);
  if (!report) return require(`${__hooks}/community.js`).missing(e);
  const url = report.getString("url");
  if (url) return e.redirect(302, url);
  const bugs = require(`${__hooks}/bugs.js`);
  const count = report.getStringSlice("shots").length;
  // The link it was opened with, so its pictures end with it.
  const sig = e.request.url.query().get("sig");
  let shots = "";
  for (let n = 1; n <= count; n++) {
    const src = `/review/bug/${report.id}/shot/${n}?sig=${sig}`;
    shots += `<a href="${src}"><img src="${src}" alt="Screenshot ${n}"></a>`;
  }
  const labels = bugs.labelsOf(report).map((l) => `<span>${escapeHTML(l)}</span>`).join("");
  const state = report.getString("state");
  const note = state === "rejected" ? "Turned down: it stays private." : "Waiting for review: nothing of it is public yet.";
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHTML(report.getString("title"))}</title><meta name="robots" content="noindex"><link rel="icon" href="data:,">
<style>
  html, body { margin: 0; background: #07070A; color: #fff; }
  body { font: 15px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { font-size: 24px; margin: 0 0 6px; }
  .note { color: #AEAEB2; margin: 0 0 14px; }
  .labels span { display: inline-block; font-size: 13px; padding: 2px 10px; margin: 0 6px 6px 0; border-radius: 99px; background: #1C1C22; color: #D1D1D6; }
  .shots { display: flex; gap: 10px; overflow-x: auto; margin: 16px 0; }
  .shots img { width: 180px; border-radius: 12px; display: block; }
  pre { white-space: pre-wrap; word-break: break-word; background: #121217; border-radius: 14px; padding: 16px; font: 13px/1.5 ui-monospace, Menlo, monospace; color: #E5E5EA; }
</style></head><body><main>
<h1>${escapeHTML(bugs.KINDS[bugs.kindOf(report)].prefix + report.getString("title"))}</h1>
<p class="note">${note}</p>
<div class="labels">${labels}</div>
${shots ? `<div class="shots">${shots}</div>` : ""}
<pre>${escapeHTML(bugs.issueBody(report, count ? (count === 1 ? "1 screenshot" : `${count} screenshots`) : ""))}</pre>
</main></body></html>`;
  e.response.header().set("Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  return e.html(200, html);
}

/** GET /review/bug/{id}/shot/{n}?sig=…: one screenshot, while it's waiting for review. */
function bugShot(e) {
  const report = signedReport(e);
  const names = report ? report.getStringSlice("shots") : [];
  const n = parseInt(e.request.pathValue("n"), 10);
  if (!report || !(n >= 1 && n <= names.length)) throw new NotFoundError("Not found.");
  const fsys = e.app.newFilesystem();
  let bytes;
  try {
    const reader = fsys.getReader(report.baseFilesPath() + "/" + names[n - 1]);
    try {
      bytes = toBytes(reader, 11 << 20);
    } finally {
      reader.close();
    }
  } finally {
    fsys.close();
  }
  const type = require(`${__hooks}/bugs.js`).imageType(bytes) || "application/octet-stream";
  e.response.header().set("Cache-Control", "private, max-age=300");
  e.response.header().set("X-Content-Type-Options", "nosniff");
  return e.blob(200, type, bytes);
}

/**
 * POST /api/community/review/bugs/{id}: {"decision": "approve", "reject" or "undo"}. Approving
 * sends it to GitHub (bugs.js); undo puts a turned down one, or one not on GitHub yet, back.
 */
function bugDecide(e) {
  requireKey(e);
  let report = null;
  try {
    report = e.app.findRecordById("bug_reports", e.request.pathValue("id"));
  } catch (_) {
    throw new NotFoundError("This report is gone: its sender deleted it.");
  }
  const body = e.requestInfo().body || {};
  const decision = String(body.decision || "");
  if (decision !== "approve" && decision !== "reject" && decision !== "undo") {
    throw new BadRequestError('Send "approve", "reject" or "undo".');
  }
  const state = report.getString("state");
  const title = report.getString("title");
  if (decision === "undo") {
    if (state === "checking") return e.json(409, { status: 409, message: "It's waiting for review already.", data: {} });
    if (report.getInt("issue") > 0) return e.json(409, { status: 409, message: "It's on GitHub already.", data: {} });
    report.set("state", "checking");
    e.app.save(report);
    logged(e.app, "bug", report.id, decision);
    return e.json(200, { decision: "pending", message: `“${title}” is waiting for review again.` });
  }
  if (state !== "checking") {
    return e.json(409, { status: 409, message: `It was ${state === "rejected" ? "rejected" : "approved"} already.`, data: {} });
  }
  if (decision === "reject") {
    report.set("state", "rejected");
    e.app.save(report);
    logged(e.app, "bug", report.id, decision);
    return e.json(200, { decision: "rejected", message: `“${title}” was turned down. It stays private.` });
  }
  report.set("state", "approved");
  // Saving it sends it to GitHub (the hook in community.pb.js).
  e.app.save(report);
  logged(e.app, "bug", report.id, decision);
  let after = null;
  try {
    after = e.app.findRecordById("bug_reports", report.id);
  } catch (_) {
    throw new NotFoundError("This report is gone: its sender deleted it on its way to GitHub.");
  }
  const issue = after.getInt("issue");
  let message = `“${title}” is on GitHub now as #${issue}.`;
  if (!issue) {
    message = after.getString("error")
      ? `“${title}” is approved, but GitHub didn't take it yet (${after.getString("error")}). It's tried again every 5 minutes.`
      : `“${title}” is approved. It goes to GitHub once the server has a GitHub token.`;
  }
  return e.json(200, { decision: "approved", message: message, issue: issue, url: after.getString("url") });
}

module.exports = { requireKey, queue, decide, previewPage, bugQueue, bugDecide, bugPreview, bugShot };

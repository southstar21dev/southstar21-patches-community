// SPDX-License-Identifier: AGPL-3.0-or-later
// "I have this too": instead of one more report, a phone is added to the issue that is there. Each
// issue gets one comment of ours with the phones, changed as more come, so nobody is notified
// again and again. Nothing anybody typed goes out this way, so it doesn't wait for my OK: the phone,
// app and versions are checked to be only that.
//
// GET    /api/community/bugs/same?app=A         the issues this phone is on (X-Install)
// POST   /api/community/bugs/same/{issue}       {"install", "app", "phone"}: adds it
// DELETE /api/community/bugs/same/{issue}       takes it off again (X-Install)
// DELETE /api/community/bugs/same               takes it off every issue
//
// A crash report whose crash is on an issue already becomes a comment there: see sameCrash, and
// publish in bugs.js.

/** A phone can be added to this many issues a day. */
const PER_DAY = 10;
const DAY = 24 * 3600 * 1000;
/** Phones listed in the comment; the rest are counted. */
const LISTED = 60;
const KEEP_DAYS = 30;
/** Frames of a crash that have to be the same, in order. */
const FRAMES = 3;

function text(v) {
  return v === undefined || v === null ? "" : String(v);
}

function line(v) {
  return text(v).replace(/\s+/g, " ").trim();
}

function plain(v) {
  return JSON.parse(JSON.stringify(v));
}

// -------------------------------------------------------------------
// The phones on an issue

/**
 * A phone's details with only what they're meant to be in them, as they go out unread: whatever
 * isn't a version or looks unlike a phone's name is left out.
 */
function phoneOf(v, appName) {
  const given = v && typeof v === "object" ? v : {};
  const part = (key, shape) => {
    const s = line(given[key]);
    return shape.test(s) ? s : "";
  };
  const app = part("app", /^[A-Za-z ]{1,30} \d[\d.]{0,40}$/);
  return {
    app: app.replace(/ [^ ]*$/, "") === appName ? app : "",
    patches: part("patches", /^v?\d{1,4}\.\d{1,4}\.\d{1,4}(-[a-z]{1,8}\.\d{1,4})?$/),
    // Letters, digits, spaces and a few marks phones have in their names: no links, no @names.
    model: part("model", /^[\p{L}\d][\p{L}\d ()+_-]{0,59}$/u),
    android: part("android", /^Android \d{1,2}(\.\d{1,2}){0,2}$/),
  };
}

function phoneLine(phone) {
  const device = [phone.model, phone.android].filter((s) => !!s).join(", ") || "A phone";
  const versions = [phone.app, phone.patches ? "patches " + phone.patches : ""].filter((s) => !!s).join(", ");
  return versions ? `${device}: ${versions}` : device;
}

/** The comment with an issue's phones, oldest first. "" for none. */
function noteBody(app, issue) {
  const rows = app.findRecordsByFilter("same_here", "issue = {:n}", "created", 0, 0, { n: issue });
  if (!rows.length) return "";
  const shown = rows.slice(0, LISTED).map((r) => "- " + phoneLine(JSON.parse(r.getString("phone") || "{}")));
  if (rows.length > LISTED) shown.push(`- and ${rows.length - LISTED} more`);
  return `**${rows.length === 1 ? "1 more phone has" : rows.length + " more phones have"} this too**\n\n` +
    shown.join("\n") + "\n\n---\n\nAdded from the app with \"I have this too\"\n";
}

/** The row that remembers our comment on an issue; made on first use. */
function noteRow(app, issue) {
  try {
    return app.findFirstRecordByData("issue_notes", "issue", issue);
  } catch (_) {
    const row = new Record(app.findCollectionByNameOrId("issue_notes"));
    row.set("issue", issue);
    row.set("comment", 0);
    row.set("pending", true);
    app.save(row);
    return row;
  }
}

/**
 * Brings our comment on an issue up to date. Returns whether GitHub has it; if not, it stays
 * pending and the cron tries again.
 */
function sync(app, issue) {
  const bugs = require(`${__hooks}/bugs.js`);
  const store = app.store();
  const key = "same:writing:" + issue;
  const mark = $security.randomString(16);
  const setPending = (on) => app.db().newQuery("UPDATE issue_notes SET pending = {:p} WHERE issue = {:n}")
    .bind({ p: on, n: issue }).execute();
  const row = noteRow(app, issue);
  // One at a time per issue, or two first phones at once would make two comments.
  if (!bugs.token() || store.getOrSet(key, () => mark) !== mark) {
    setPending(true);
    return false;
  }
  try {
    setPending(false);
    const body = noteBody(app, issue);
    let comment = app.findRecordById("issue_notes", row.id).getInt("comment");
    const base = bugs.repoPath() + "/issues/";
    let res = null;
    if (!body) {
      if (comment) res = bugs.github("DELETE", base + "comments/" + comment, undefined, 8);
      if (res && !bugs.ok(res) && res.statusCode !== 404) throw new Error("GitHub answered " + res.statusCode);
      app.db().newQuery("DELETE FROM issue_notes WHERE issue = {:n}").bind({ n: issue }).execute();
      return true;
    }
    if (comment) {
      res = bugs.github("PATCH", base + "comments/" + comment, { body: body }, 8);
      // Somebody deleted it: a new one.
      if (res.statusCode === 404) comment = 0;
    }
    if (!comment) res = bugs.github("POST", base + issue + "/comments", { body: body }, 8);
    // 404, 410: the issue is gone. 403 on a locked one. Nothing to try again.
    if ([403, 404, 410].indexOf(res.statusCode) >= 0 && !/rate limit/i.test(text(res.json && res.json.message))) return false;
    if (!bugs.ok(res) || !res.json || !res.json.id) throw new Error("GitHub answered " + res.statusCode);
    app.db().newQuery("UPDATE issue_notes SET comment = {:c} WHERE issue = {:n}").bind({ c: res.json.id, n: issue }).execute();
    return true;
  } catch (err) {
    setPending(true);
    app.logger().warn("The phones on an issue couldn't be written yet", "issue", issue, "error", String(err));
    return false;
  } finally {
    store.remove(key);
  }
}

/** Every few minutes: the comments GitHub didn't take, and the ones that changed while one was being written. */
function retry(app) {
  const rows = app.findRecordsByFilter("issue_notes", "pending = true", "updated", 10, 0);
  for (const row of rows) sync(app, row.getInt("issue"));
}

/** A phone's row as the app lists it next to its reports. */
function rowJSON(app, row, fixes) {
  const bugs = require(`${__hooks}/bugs.js`);
  const closed = !row.getDateTime("closed").isZero();
  const fix = fixes[row.getInt("issue")];
  const fixedIn = fix ? fix.stable || fix.first : "";
  return {
    issue: row.getInt("issue"),
    app: row.getString("app"),
    title: row.getString("title"),
    url: row.getString("url"),
    created: bugs.iso(row.getDateTime("created")),
    closed: bugs.iso(row.getDateTime("closed")),
    state: !closed ? "open" : row.getString("close_reason") !== "not_planned" ? "fixed" : "closed",
    fixedIn: fixedIn,
  };
}

/** What the phone with this install's hash is on, in one app. */
function listFor(app, hash, of) {
  if (!hash) return [];
  const fixes = require(`${__hooks}/releases.js`).fixes(app);
  return app.findRecordsByFilter("same_here", "install = {:i} && app = {:a}", "-created", 100, 0, { i: hash, a: of })
    .map((r) => rowJSON(app, r, fixes));
}

function hashOf(install) {
  require(`${__hooks}/community.js`).checkInstall(install);
  return require(`${__hooks}/installs.js`).hash(install, "same_here");
}

function issueOf(e) {
  const n = parseInt(e.request.pathValue("issue"), 10);
  if (!(n > 0) || n > 9999999) throw new NotFoundError("That issue isn't there.");
  return n;
}

/** GET /api/community/bugs/same?app=A (X-Install) */
function list(e) {
  const bugs = require(`${__hooks}/bugs.js`);
  return e.json(200, { items: listFor(e.app, hashOf(bugs.installOf(e)), bugs.wanted(e).app) });
}

/** POST /api/community/bugs/same/{issue} */
function add(e) {
  const bugs = require(`${__hooks}/bugs.js`);
  const issue = issueOf(e);
  const body = plain(e.requestInfo().body || {});
  const install = text(body.install);
  const hash = hashOf(install);
  const of = bugs.oneOf(body.app, bugs.APPS, "instagram", bugs.UNKNOWN_APP);
  const phone = phoneOf(body.phone, bugs.APPS[of]);
  const old = require(`${__hooks}/releases.js`).outdated(e.app, phone.patches);
  if (old) throw new BadRequestError(old);

  const open = bugs.openFor(e.app, { app: of, kind: "all" }, "");
  if (!open) return e.json(502, bugs.NO_ANSWER);
  const found = open.find((i) => i.number === issue);
  if (!found) throw new BadRequestError("That issue was closed. If you still have it, send a report.");

  const mine = (n) => e.app.findRecordsByFilter("same_here", "issue = {:n} && install = {:i}", "", 1, 0, { n: n, i: hash })[0];
  // Their own report is about this issue already: nothing to add.
  const own = e.app.countRecords("bug_reports", $dbx.hashExp({
    issue: issue, install: require(`${__hooks}/installs.js`).hash(install, "bug_reports"),
  }));
  if (own) throw new BadRequestError("That one is yours already: it's under Your reports.");
  let row = mine(issue);
  const before = row ? row.getString("phone") : "";
  if (!row) {
    bugs.takeTurn(e.app, "same:" + hash, PER_DAY, `That's ${PER_DAY} a day, the most there is. Try again tomorrow.`, () =>
      e.app.countRecords("same_here", $dbx.exp("install = {:i} AND created >= {:since}",
        { i: hash, since: bugs.dbTime(Date.now() - DAY) })));
    row = new Record(e.app.findCollectionByNameOrId("same_here"));
    require(`${__hooks}/installs.js`).put(row, install, "same_here");
    row.set("issue", issue);
  }
  row.set("app", of);
  row.set("title", bugs.plainTitle(found.title, found.kind).substring(0, 200));
  row.set("url", found.url);
  row.set("phone", phone);
  try {
    e.app.save(row);
  } catch (err) {
    // Tapped twice: the other one is in.
    row = mine(issue);
    if (!row) throw err;
  }
  if (before !== row.getString("phone")) sync(e.app, issue);
  return e.json(200, rowJSON(e.app, row, require(`${__hooks}/releases.js`).fixes(e.app)));
}

function drop(e, rows) {
  const issues = rows.map((r) => r.getInt("issue"));
  for (const r of rows) e.app.delete(r);
  // The first few now; the rest stay pending for the cron.
  const until = Date.now() + 5000;
  for (const n of issues) {
    if (Date.now() < until) sync(e.app, n);
    else e.app.db().newQuery("UPDATE issue_notes SET pending = TRUE WHERE issue = {:n}").bind({ n: n }).execute();
  }
  return e.noContent(204);
}

/** DELETE /api/community/bugs/same/{issue} (X-Install) */
function remove(e) {
  const hash = hashOf(require(`${__hooks}/bugs.js`).installOf(e));
  return drop(e, e.app.findRecordsByFilter("same_here", "issue = {:n} && install = {:i}", "", 0, 0, { n: issueOf(e), i: hash }));
}

/** DELETE /api/community/bugs/same (X-Install) */
function removeAll(e) {
  const hash = hashOf(require(`${__hooks}/bugs.js`).installOf(e));
  return drop(e, e.app.findRecordsByFilter("same_here", "install = {:i}", "", 0, 0, { i: hash }));
}

/** GitHub said an issue closed, opened again, changed its title or went. */
function onIssue(app, p) {
  const bugs = require(`${__hooks}/bugs.js`);
  const issue = p.issue || {};
  if (!(issue.number > 0)) return;
  for (const row of app.findRecordsByFilter("same_here", "issue = {:n}", "", 0, 0, { n: issue.number })) {
    if (p.action === "closed" || p.action === "deleted") {
      row.set("closed", new DateTime());
      row.set("close_reason", p.action === "deleted" ? "not_planned" : line(issue.state_reason || "completed").substring(0, 20));
    } else if (p.action === "reopened") {
      row.set("closed", "");
      row.set("close_reason", "");
    } else if (p.action === "edited") {
      row.set("title", bugs.plainTitle(issue.title, "suggestion").substring(0, 200));
    } else {
      return;
    }
    app.save(row);
  }
}

/** Daily: phones leave the server 30 days after their issue closed. The comment stays, like the issue. */
function cleanup(app) {
  const cut = new Date(Date.now() - KEEP_DAYS * DAY).toISOString().replace("T", " ");
  for (const row of app.findRecordsByFilter("same_here", "closed != '' && closed < {:cut}", "closed", 500, 0, { cut: cut })) {
    app.delete(row);
  }
  app.db().newQuery("DELETE FROM issue_notes WHERE pending = FALSE AND issue NOT IN (SELECT issue FROM same_here)").execute();
}

// -------------------------------------------------------------------
// The same crash

/** What a frame is about, without what differs between phones: offsets, line numbers, compiler suffixes. */
function frameKey(frame) {
  return line(frame)
    .replace(/\s*\(\.__uniq.*$/, "")
    .replace(/\+\d+.*$/, "")
    .replace(/\(:?\d*\)|\([^()]*:\d+\)|\([\w.-]+\.so\)/g, "")
    .trim().substring(0, 100);
}

/**
 * What tells a crash apart: its kind (the exception or the signal) and where it was. "" when there
 * isn't enough to go by. [stopped] is a report's list; its latest crash comes first.
 */
function crashKey(stopped) {
  for (const s of stopped || []) {
    if (!/ closed$/.test(text(s.feature))) continue;
    const kind = line(s.error).split(/[\s:;(]/)[0];
    const frames = [];
    for (const f of s.frames || []) {
      const key = frameKey(f);
      // A function calling itself over and over counts once.
      if (key && frames[frames.length - 1] !== key) frames.push(key);
    }
    if (kind && frames.length >= 2) return [kind].concat(frames.slice(0, FRAMES)).join("\n");
  }
  return "";
}

/** A report made from a crash, its title left as the app filled it in: about the crash and nothing else. */
function aboutCrash(appName, title) {
  return line(title).toLowerCase() === (appName + " closed unexpectedly").toLowerCase();
}

/**
 * The open report with the same crash as this one, oldest first, or null: {issue, url}. Only for a
 * report about the crash itself, as a crash from earlier that day goes with every report.
 */
function sameCrash(app, record) {
  const bugs = require(`${__hooks}/bugs.js`);
  const of = bugs.appOf(record);
  if (bugs.kindOf(record) !== "bug" || !aboutCrash(bugs.APPS[of], record.getString("title"))) return null;
  const key = crashKey(bugs.jsonOf(record, "details", {}).stopped);
  if (!key) return null;
  const rows = app.findRecordsByFilter("bug_reports",
    "state = 'open' && issue > 0 && kind = 'bug' && app = {:a} && id != {:id}", "created", 500, 0, { a: of, id: record.id });
  for (const r of rows) {
    if (!aboutCrash(bugs.APPS[of], r.getString("title")) || r.getInt("comment") > 0) continue;
    if (crashKey(bugs.jsonOf(r, "details", {}).stopped) === key) return { issue: r.getInt("issue"), url: r.getString("url") };
  }
  return null;
}

module.exports = { list, add, remove, removeAll, onIssue, retry, cleanup, sync, listFor, crashKey, sameCrash, phoneOf, aboutCrash };

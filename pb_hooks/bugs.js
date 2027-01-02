// SPDX-License-Identifier: AGPL-3.0-or-later
// Bug reports and suggestions from the apps: taken here, checked by me first (unless BUG_REVIEW=off), then sent
// to GitHub as issues by a bot account, and kept in step with those issues through GitHub's
// webhook, so the app can show replies, closing and the release a fix landed in.
//
//   GITHUB_TOKEN           the bot account's token (fine-grained, Issues read and write on the
//                          repo). Left out: reports wait in "checking".
//   GITHUB_REPO            owner/name, southstar21dev/southstar21-patches when left out
//   GITHUB_WEBHOOK_SECRET  the webhook's secret. Left out: the webhook route is off.
//   BUG_REVIEW=off         reports go to GitHub at once, without waiting for my OK
//   GITHUB_API_URL, GITHUB_UPLOADS_URL   other addresses for GitHub's API, for the tests
//
// POST   /api/community/bugs                  a report: multipart, a "data" JSON part and up
//                                             to 4 "shot" images
// GET    /api/community/bugs                  your reports, newest first
// GET    /api/community/bugs/{id}             one of them
// DELETE /api/community/bugs/{id}             delete it; its issue is blanked and closed, and tried
//                                             again until GitHub takes it (issue_removals)
//
// The last three take the install's id in the X-Install header, so it stays out of the request
// logs (they keep the URL). Apps from before ask with ?install=X, which still works.
// GET    /api/community/bugs/known?patch=P    the open issues for a patch, counted
// GET    /api/community/bugs/open?patch=P     the open issues themselves, newest first, and the
//                                             ones fixed lately with the release that fixed them
// ...    /api/community/bugs/same             "I have this too", see same.js
//
// A bug report from patches older than the newest stable release isn't taken: the answer says how
// to update (releases.js). One about a crash that is on an open issue already becomes a comment
// there instead of an issue of its own (same.js).
//
// A report says which app sent it ("app", instagram when left out) and whether it is a "bug"
// (when left out) or a "suggestion" ("kind"). The lists take the same two as ?app= and &kind=,
// and &kind=all for both kinds at once.
// POST   /api/community/github/webhook        GitHub saying what changed
//
// Approving a report: set its state to "approved" in the dashboard (or Approve in my issue
// tracker app, see review.js). "rejected" keeps it private.

const MAX_SHOTS = 4;
/** Open issues listed in the app, newest first; past these, the app links to GitHub. */
const OPEN_LISTED = 100;
const MAX_SHOT_BYTES = 10 * 1024 * 1024;
// Reports an install can send a day: BUG_RATE_PER_DAY, or 3.
const RATE_PER_DAY = Math.max(1, parseInt($os.getenv("BUG_RATE_PER_DAY"), 10) || 3);
/** Reports waiting for my OK at once, and how many of them may have screenshots (40 MB each at most). */
const MAX_WAITING = 1000;
const MAX_WAITING_WITH_SHOTS = 100;
const DAY = 24 * 3600 * 1000;
/** Days a report stays on the server after its issue is closed. */
const KEEP_DAYS = 30;
const KNOWN_CACHE = 10 * 60 * 1000;
/** Days an issue counts as fixed lately, and how many of them the app gets. */
const FIXED_DAYS = 120;
const FIXED_LISTED = 60;
const MAX_REPLIES = 300;
const UA = "southstar21-patches-community";
const REMOVED = "Removed by the reporter.";
const REMOVED_TITLE = "Removed by the reporter";
const OTHER_SETS = ["Piko", "HushGram", "Morphe Patches", "HushPinterest", "X Swipe Patches", "bin0culars", "Adobo"];
/** The apps reports come from: what they send, and their label on GitHub. */
const APPS = {
  instagram: "Instagram",
  youtubemusic: "YouTube Music",
  reddit: "Reddit",
  x: "X",
  youtube: "YouTube",
  pinterest: "Pinterest",
  chrome: "Chrome",
};
/**
 * The two kinds of report. Issue titles on GitHub start with the prefix, as the issue forms'
 * do. The app never shows it: titles lose it on the way back, and one typed at the start isn't
 * doubled. "Bug" in the sentence itself ("Bug when I open Reels") stays, only "bug" with a
 * colon goes. A suggestion typed as "bug:" loses that too.
 */
const KINDS = {
  bug: { prefix: "bug: ", label: "bug", typed: /^(bug\s*:\s*)+/i },
  suggestion: { prefix: "feat: ", label: "enhancement", typed: /^((feat|bug)\s*:\s*)+/i },
};
// A title has to say something: "Button" doesn't. The app asks for the same.
const TITLE_MIN_WORDS = 3;
const TITLE_MIN_CHARS = 12;

function env(key) {
  return ($os.getenv(key) || "").trim();
}

function token() {
  return env("GITHUB_TOKEN");
}

function repo() {
  return env("GITHUB_REPO") || "southstar21dev/southstar21-patches";
}

function apiURL() {
  return (env("GITHUB_API_URL") || "https://api.github.com").replace(/\/+$/, "");
}

function uploadsURL() {
  return (env("GITHUB_UPLOADS_URL") || "https://uploads.github.com").replace(/\/+$/, "");
}

function reviewOn() {
  return env("BUG_REVIEW").toLowerCase() !== "off";
}

// -------------------------------------------------------------------
// Words and dates

function text(v) {
  return v === undefined || v === null ? "" : String(v);
}

/** One line: no line breaks or runs of spaces. */
function line(v) {
  return text(v).replace(/\s+/g, " ").trim();
}

/** A title without the "bug:" or "feat:" GitHub's titles start with, however often typed. */
function plainTitle(v, kind) {
  return line(v).replace(KINDS[kind].typed, "");
}

/** A report's app and kind; one with neither is an Instagram bug. */
function appOf(record) {
  return record.getString("app") || "instagram";
}

function kindOf(record) {
  return record.getString("kind") || "bug";
}

/** Several lines, as written, without the ends' blank space. */
function lines(v) {
  return text(v).replace(/\r\n?/g, "\n").trim();
}

/** A time as the apps read it: 2026-12-04T10:00:00Z, or "" when there's none. */
function iso(dt) {
  if (!dt || dt.isZero()) return "";
  return dt.string().replace(" ", "T").replace(/\.\d+Z$/, "Z");
}

/** A time as PocketBase writes dates, for filters: 2026-12-04 10:00:00.000Z. */
function dbTime(ms) {
  return new Date(ms).toISOString().replace("T", " ");
}

/** "Piko", "Piko and HushGram", "A, B and C". */
function andList(names) {
  if (names.length <= 1) return names.join("");
  return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

function plural(n, one, many) {
  return n + " " + (n === 1 ? one : many);
}

/**
 * What someone wrote, made safe to post: a space nobody sees after the @ of an @name, so GitHub
 * doesn't notify that person (code marks don't do it: a stray ` in the text turns them around), the
 * same in "owner/repo#1", which would show up in that other repo, and HTML can't open or close the
 * folded sections.
 */
function quiet(v) {
  return text(v)
    .replace(/</g, "&lt;")
    .replace(/(^|[^\w])@(?=[A-Za-z0-9])/g, "$1@\u200b")
    .replace(/([\w.-]+\/[\w.-]+)#(?=\d)/g, (all, other) => (other.toLowerCase() === repo().toLowerCase() ? all : other + "#\u200b"));
}

/** A table cell: one line, with the table's own characters escaped. */
function cell(v) {
  return quiet(line(v)).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}

/** A record's JSON field as plain JS values. */
function jsonOf(record, field, fallback) {
  const raw = record.getString(field);
  if (!raw) return fallback;
  try {
    const v = JSON.parse(raw);
    return v === null || v === undefined ? fallback : v;
  } catch (_) {
    return fallback;
  }
}

// -------------------------------------------------------------------
// GitHub

/** A request to GitHub's API: the response, or a throw when GitHub can't be reached. */
function github(method, path, body, timeout, accept) {
  const headers = {
    Accept: accept || "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": UA,
  };
  if (token()) headers.Authorization = "Bearer " + token();
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return $http.send({
    url: apiURL() + path,
    method: method,
    headers: headers,
    body: body === undefined ? "" : JSON.stringify(body),
    timeout: timeout || 30,
  });
}

function ok(res) {
  return res.statusCode >= 200 && res.statusCode < 300;
}

function failure(what, res) {
  const said = res.json && res.json.message ? ": " + res.json.message : "";
  return new Error(`${what} failed with ${res.statusCode}${said}`);
}

function repoPath() {
  return "/repos/" + repo().split("/").map(encodeURIComponent).join("/");
}

/** The repo's numeric id, which the screenshot upload asks for. */
function repositoryId(app) {
  const key = "bugs:repo-id:" + repo();
  const cached = app.store().get(key);
  if (cached) return cached;
  const res = github("GET", repoPath());
  if (!ok(res) || !res.json || !res.json.id) throw failure("Looking up the repo", res);
  const id = String(res.json.id);
  app.store().set(key, id);
  return id;
}

/**
 * Whether a comment is the bot's own, so it isn't shown as a reply: GitHub bot accounts, and
 * the account named in GITHUB_BOT_LOGIN. Not simply the token's account: with my own token,
 * that would hide my replies.
 */
function fromBot(user) {
  if (!user) return false;
  if (user.type === "Bot") return true;
  const bot = env("GITHUB_BOT_LOGIN").toLowerCase();
  return !!bot && text(user.login).toLowerCase() === bot;
}

const LABEL_COLORS = { bug: "d73a4a", enhancement: "a2eeef", "from the app": "4f5bd5" };

/** GitHub down or asking to slow down: worth trying again, not a refusal. */
function laterStatus(res) {
  return res.statusCode >= 500 || res.statusCode === 429 ||
    (res.statusCode === 403 && /rate limit/i.test(text(res.json && res.json.message)));
}

/**
 * A label on the repo, made if it isn't there yet. False when GitHub won't have it: the report
 * then goes out without that label. Throws when it's worth trying again later.
 */
function ensureLabel(app, name) {
  const key = "bugs:label:" + repo() + ":" + name;
  if (app.store().get(key)) return true;
  const path = repoPath() + "/labels/" + encodeURIComponent(name);
  let res = github("GET", path);
  if (res.statusCode === 404) {
    const color = LABEL_COLORS[name] || (name.indexOf("with ") === 0 ? "c5def5" : "ededed");
    res = github("POST", repoPath() + "/labels", { name: name, color: color });
    // 422: made at the same moment by another report, or a name GitHub won't take.
    if (res.statusCode === 422) res = github("GET", path);
  }
  if (laterStatus(res)) throw failure(`Making the label "${name}"`, res);
  if (!ok(res)) {
    app.logger().warn("A label was left off", "label", name, "status", res.statusCode);
    return false;
  }
  app.store().set(key, true);
  return true;
}

/** GitHub's labels are at most 50 characters. */
function labelName(patch) {
  return line(patch).substring(0, 50).trim();
}

/**
 * The issue's labels: bug or enhancement, "from the app", the app, the patch, and "with Piko",
 * "with HushGram", "with Morphe Patches" and so on.
 */
function labelsOf(record) {
  const labels = [KINDS[kindOf(record)].label, "from the app", APPS[appOf(record)]];
  const patch = labelName(record.getString("patch"));
  // A patch named like a kind's label would turn the report into the other kind.
  const taken = labels.concat(Object.keys(KINDS).map((k) => KINDS[k].label));
  if (patch && taken.indexOf(patch) < 0) labels.push(patch);
  const details = jsonOf(record, "details", {});
  for (const other of details.others || []) {
    if (OTHER_SETS.indexOf(other.name) >= 0) labels.push("with " + other.name);
  }
  return labels;
}

/** The type of an image from its first bytes, or "" when it's none of the ones taken. */
function imageType(bytes) {
  const b = (i) => (i < bytes.length ? bytes[i] : -1);
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return "image/png";
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return "image/jpeg";
  if (b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 &&
    b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50) return "image/webp";
  return "";
}

const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/**
 * Uploads one screenshot the way the GitHub CLI's `gh issue create --attach` does: the bytes
 * as they are, POSTed to uploads.github.com/user-attachments/assets with the file's name, type
 * and the repo's id; GitHub answers with the asset's address for the issue's markdown.
 */
function uploadShot(app, bytes, n) {
  const type = imageType(bytes);
  if (!type) throw new Error(`Screenshot ${n} isn't a PNG, JPEG or WebP image`);
  const name = `screenshot-${n}.${EXTENSIONS[type]}`;
  const url = uploadsURL() + "/user-attachments/assets?name=" + encodeURIComponent(name) +
    "&content_type=" + encodeURIComponent(type) + "&repository_id=" + repositoryId(app);
  const res = $http.send({
    url: url,
    method: "POST",
    body: bytes,
    headers: {
      Authorization: "token " + token(),
      Accept: "application/vnd.github+json",
      "Content-Type": "application/octet-stream",
      "User-Agent": UA,
    },
    timeout: 120,
  });
  if (!ok(res) || !res.json || !res.json.url) throw failure(`Uploading screenshot ${n}`, res);
  return String(res.json.url);
}

// -------------------------------------------------------------------
// The issue

function settingsTable(rows, withClash) {
  if (!rows.length) return "No changed settings.";
  const out = ["| Setting | Value |", "| --- | --- |"];
  for (const row of rows) {
    const clash = withClash && (row[2] === true || row[2] === "clash");
    out.push(`| ${cell(row[0])} | ${cell(row[1])}${clash ? " (known clash)" : ""} |`);
  }
  return out.join("\n");
}

/**
 * The issue's markdown, as the app's Review sheet shows it before sending. [shots] is the
 * Screenshots section's text: the uploaded images, a line saying they couldn't be attached,
 * or "" when there are none.
 */
function issueBody(record, shots) {
  const details = jsonOf(record, "details", {});
  const parts = [];
  const suggestion = kindOf(record) === "suggestion";
  parts.push((suggestion ? "### What should it do?" : "### What happened") + "\n\n" + quiet(record.getString("what")));
  if (record.getString("steps")) {
    parts.push((suggestion ? "### Why?" : "### Steps") + "\n\n" + quiet(record.getString("steps")));
  }
  if (shots) parts.push("### Screenshots\n\n" + shots);

  const phone = details.phone;
  if (phone) {
    const rows = [];
    // A version alone gets the name of the app that sent it.
    if (phone.app) rows.push(/^\d/.test(phone.app) ? `${APPS[appOf(record)]} ${phone.app}` : phone.app);
    if (phone.patches) rows.push("Patches " + phone.patches);
    const device = [phone.model, phone.android].filter((s) => !!s).join(", ");
    if (device) rows.push(device);
    // GitHub shows each line of an issue on its own line.
    if (rows.length) parts.push("### Phone\n\n" + rows.map(quiet).join("\n"));
  }

  const patch = quiet(record.getString("patch"));
  if (details.settings) {
    parts.push(`<details>\n<summary><b>${patch} settings</b></summary>\n\n` +
      settingsTable(details.settings, false) + "\n\n</details>");
  }

  if (details.patches) {
    parts.push("### Other patches\n\n" + (details.patches.length ? details.patches.map(quiet).join(", ") : "None"));
  }

  const others = (details.others || []).map((o) => Object.assign({}, o, { name: quiet(o.name) }));
  if (others.length) {
    const sent = others.filter((o) => o.sent);
    const unsent = others.filter((o) => !o.sent);
    if (!sent.length) {
      parts.push("### Other patch sets\n\n" + andList(unsent.map((o) => o.name)) +
        (unsent.length === 1 ? " is" : " are") + " installed (settings not sent)");
    } else {
      const summary = others.map((o) => {
        if (!o.sent) return `${o.name}, settings not sent`;
        const clashes = o.settings.filter((r) => r[2] === true || r[2] === "clash").length;
        return `${o.name}, ${plural(o.settings.length, "changed setting", "changed settings")}` +
          (clashes ? `, ${plural(clashes, "known clash", "known clashes")}` : "");
      }).join("; ");
      const tables = sent.map((o) => `**${o.name}**\n\n` + settingsTable(o.settings, true));
      if (unsent.length) {
        tables.push(andList(unsent.map((o) => o.name)) + (unsent.length === 1 ? " is" : " are") +
          " installed too (settings not sent).");
      }
      parts.push(`<details>\n<summary><b>Other patch sets</b>: ${summary}</summary>\n\n` +
        tables.join("\n\n") + "\n\n</details>");
    }
  }

  const stopped = details.stopped || [];
  if (stopped.length) {
    // In a code block: the error and the frames as the app read them, nothing in them a link or a mention.
    const blocks = stopped.map((s) => `**${quiet(s.feature)}** (${quiet(s.patch)})${s.last ? ", last session" : ""}` +
      "\n\n```\n" + [s.error].concat(s.frames.map((f) => "  at " + f)).join("\n").replace(/`/g, "'") + "\n```");
    parts.push(`<details>\n<summary><b>What stopped working</b>: ${stopped.map((s) => quiet(s.feature)).join(", ")}` +
      "</summary>\n\n" + blocks.join("\n\n") + "\n\n</details>");
  }

  const login = record.getString("mention_login");
  // Other apps are named here, so the issue is known as theirs even without its label. What
  // people write can't end an issue this way: it comes before.
  const of = appOf(record);
  const from = "Reported in the " + (of === "instagram" ? "app" : APPS[of] + " app");
  parts.push("---\n\n" + (login ? `${from} by @${login}` : from));
  return parts.join("\n\n") + "\n";
}

/** How a crash report starts when it becomes a comment on the issue that has the same crash. */
const SAME_CRASH = "**The same crash on another phone**\n\n";

/** Width of a screenshot in the issue: four phone screenshots side by side fit GitHub's column. */
const SHOT_WIDTH = 180;

/** The screenshots as a row of small pictures, each opening full size: "" when there are none. */
function shotGrid(urls) {
  if (!urls.length) return "";
  const cells = urls.map((url, i) =>
    `<td><a href="${url}"><img src="${url}" alt="Screenshot ${i + 1}" width="${SHOT_WIDTH}"></a></td>`);
  return "<table><tr>\n" + cells.join("\n") + "\n</tr></table>";
}

/**
 * Sends an approved report to GitHub: its screenshots, then the issue. Returns whether it went
 * out. Without a token, or if GitHub fails, it stays approved and the cron tries again.
 */
function publish(app, id) {
  if (!token()) return false;
  const store = app.store();
  const key = "bugs:publishing:" + id;
  const mark = $security.randomString(16);
  // One at a time per report: the create route, the dashboard and the cron could all try.
  if (store.getOrSet(key, () => mark) !== mark) return false;
  try {
    let record;
    try {
      record = app.findRecordById("bug_reports", id);
    } catch (_) {
      return false;
    }
    if (record.getString("state") !== "approved" || record.getInt("issue") > 0) return false;

    const same = require(`${__hooks}/same.js`).sameCrash(app, record);
    const labels = same ? [] : labelsOf(record).filter((label) => ensureLabel(app, label));

    const names = record.getStringSlice("shots");
    const images = [];
    let failed = 0;
    if (names.length) {
      const fsys = app.newFilesystem();
      try {
        for (let i = 0; i < names.length; i++) {
          try {
            const reader = fsys.getReader(record.baseFilesPath() + "/" + names[i]);
            let bytes;
            try {
              bytes = toBytes(reader, MAX_SHOT_BYTES + 1);
            } finally {
              reader.close();
            }
            images.push(uploadShot(app, bytes, i + 1));
          } catch (err) {
            failed++;
            app.logger().warn("A screenshot couldn't be attached", "report", id, "error", String(err));
          }
        }
      } finally {
        fsys.close();
      }
    }
    let shots = shotGrid(images);
    if (failed) {
      shots += (shots ? "\n\n" : "") + (images.length
        ? (failed === 1 ? "1 screenshot couldn't be attached." : `${failed} screenshots couldn't be attached.`)
        : "Screenshots couldn't be attached.");
    }

    // Deleted while its screenshots went out: nothing of it goes public.
    if (!stillThere(app, id)) return false;
    let issue, comment = 0;
    if (same) {
      const res = github("POST", repoPath() + "/issues/" + same.issue + "/comments", { body: SAME_CRASH + issueBody(record, shots) });
      if (!ok(res) || !res.json || !res.json.id) throw failure("Adding to the issue", res);
      issue = same.issue;
      comment = res.json.id;
      record.set("url", same.url);
    } else {
      const res = github("POST", repoPath() + "/issues", {
        title: KINDS[kindOf(record)].prefix + record.getString("title"),
        body: issueBody(record, shots),
        labels: labels,
      });
      if (!ok(res) || !res.json || !res.json.number) throw failure("Making the issue", res);
      noteIssue(app, res.json);
      issue = res.json.number;
      record.set("url", String(res.json.html_url || `https://github.com/${repo()}/issues/${issue}`));
    }

    record.set("issue", issue);
    record.set("comment", comment);
    record.set("state", "open");
    record.set("published", new DateTime());
    record.set("error", "");
    // The issue has them now: the server's copies go.
    record.set("shots", []);
    try {
      app.save(record);
    } finally {
      // Deleted while GitHub made the issue: the issue goes the same way.
      if (!stillThere(app, id)) {
        removeLater(app, issue, comment);
        blankIssue(app, issue, comment);
      }
    }
    return stillThere(app, id);
  } catch (err) {
    // Written straight to the table: saving the record would run the hooks, and publish again.
    app.db().newQuery("UPDATE bug_reports SET error = {:e} WHERE id = {:id}")
      .bind({ e: String(err && err.message ? err.message : err).substring(0, 500), id: id }).execute();
    app.logger().error("A bug report couldn't go to GitHub", "report", id, "error", String(err));
    return false;
  } finally {
    store.remove(key);
  }
}

function stillThere(app, id) {
  return app.countRecords("bug_reports", $dbx.hashExp({ id: id })) > 0;
}

/**
 * Puts an issue, or a report's comment on one, on the list of the ones to blank. It stays there
 * until GitHub says it's done.
 */
function removeLater(app, number, comment) {
  const which = { issue: number, comment: comment || 0 };
  if (!(number > 0) || app.countRecords("issue_removals", $dbx.hashExp(which))) return;
  const row = new Record(app.findCollectionByNameOrId("issue_removals"));
  row.set("issue", which.issue);
  row.set("comment", which.comment);
  row.set("tries", 0);
  app.save(row);
}

/**
 * Replaces a deleted report's issue, title and text, with a line saying so, and closes it, or only
 * its comment when that's what it became. An issue other people's crash reports went to stays open
 * for them. Returns whether GitHub took it; if not, it stays on the list for the cron.
 */
function blankIssue(app, number, comment) {
  if (!token()) return false;
  const which = { issue: number, comment: comment || 0 };
  let error = "";
  try {
    let res;
    if (which.comment) {
      res = github("PATCH", repoPath() + "/issues/comments/" + which.comment, { body: REMOVED }, 8);
    } else {
      const shared = app.countRecords("bug_reports", $dbx.exp("issue = {:n} AND comment > 0", { n: number })) > 0;
      res = github("PATCH", repoPath() + "/issues/" + number, shared ? { body: REMOVED + " The same crash on other phones is below." }
        : { title: REMOVED_TITLE, body: REMOVED, state: "closed", state_reason: "not_planned" }, 8);
    }
    // 404 and 410: the issue itself was deleted.
    if (ok(res) || res.statusCode === 404 || res.statusCode === 410) {
      app.db().newQuery("DELETE FROM issue_removals WHERE issue = {:issue} AND comment = {:comment}").bind(which).execute();
      if (which.comment) return true;
      if (ok(res) && res.json) noteIssue(app, res.json);
      else forgetOpen(app);
      return true;
    }
    error = "GitHub answered " + res.statusCode;
  } catch (err) {
    error = String(err && err.message ? err.message : err);
  }
  app.db().newQuery("UPDATE issue_removals SET tries = tries + 1, error = {:e}, updated = {:now} WHERE issue = {:issue} AND comment = {:comment}")
    .bind(Object.assign({ e: error.substring(0, 300), now: dbTime(Date.now()) }, which)).execute();
  app.logger().error("A deleted report's issue couldn't be blanked yet", "issue", number, "error", error);
  return false;
}

// -------------------------------------------------------------------
// What the app gets

function replyJSON(r) {
  return { author: text(r.author), owner: !!r.owner, body: text(r.body), created: text(r.created) };
}

/** A report as the app reads it. Never the install's hash or the user. */
function reportJSON(record) {
  const state = record.getString("state");
  const fixedIn = record.getString("fixed_in");
  let shown = state;
  if (state === "approved") shown = "checking";
  else if (state === "closed") shown = fixedIn && record.getString("close_reason") !== "not_planned" ? "fixed" : "closed";
  return {
    id: record.id,
    app: appOf(record),
    kind: kindOf(record),
    title: record.getString("title"),
    patch: record.getString("patch"),
    created: iso(record.getDateTime("created")),
    updated: iso(record.getDateTime("updated")),
    state: shown,
    issue: record.getInt("issue"),
    url: record.getString("url"),
    published: iso(record.getDateTime("published")),
    closed: iso(record.getDateTime("closed")),
    fixedIn: fixedIn,
    replies: jsonOf(record, "replies", []).map(replyJSON),
  };
}

// -------------------------------------------------------------------
// Taking a report

function bad(message) {
  return new BadRequestError(message);
}

const MALFORMED = "Something in the report didn't come through right. Update the app and try again.";

/** A list of rows of short strings, as sent for settings: at most 80, each value short. */
function rows(v, width) {
  if (v === null || v === undefined) return null;
  if (!Array.isArray(v)) throw bad(MALFORMED);
  if (v.length > 80) throw bad("There are too many settings to send: 80 at most.");
  return v.map((row) => {
    if (!Array.isArray(row) || row.length < 2) throw bad(MALFORMED);
    const out = [];
    for (let i = 0; i < Math.min(row.length, width); i++) {
      if (i === 2) {
        out.push(row[2] === true || row[2] === "clash" ? "clash" : "");
        continue;
      }
      const s = line(row[i]);
      if (s.length > 120) throw bad("A setting is too long to send: 120 characters at most.");
      out.push(s);
    }
    return out;
  });
}

/** The words in a line: runs of letters or digits, so "-" or "!!" don't count. */
function words(s) {
  return text(s).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

const UNKNOWN_APP = "This server doesn't know that app. Update the app and try again.";
const UNKNOWN_KIND = "This server doesn't know that kind of report. Update the app and try again.";

/** One of [known]'s keys, or [missing] when nothing was sent. */
function oneOf(v, known, missing, message) {
  if (v === undefined || v === null || v === "") return missing;
  if (typeof v !== "string" || !Object.prototype.hasOwnProperty.call(known, v)) throw bad(message);
  return v;
}

/** How each kind's limits are worded. */
const WORDING = {
  bug: {
    title: "Say what goes wrong and where, in at least 3 words, like “Tab bar covers the keyboard”.",
    short: "Say what happened in at least 10 characters.",
    long: "Keep “What happened” to 4,000 characters.",
    steps: "Keep the steps to 4,000 characters.",
  },
  suggestion: {
    title: "Say what you'd like, in at least 3 words, like “Hide the Reels tab”.",
    short: "Say what it should do in at least 10 characters.",
    long: "Keep “What should it do?” to 4,000 characters.",
    steps: "Keep “Why?” to 4,000 characters.",
  },
};

/** What the app sent, checked, with the limits worded for people. */
function readDraft(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) throw bad(MALFORMED);
  const app = oneOf(d.app, APPS, "instagram", UNKNOWN_APP);
  const kind = oneOf(d.kind, KINDS, "bug", UNKNOWN_KIND);
  const say = WORDING[kind];
  // A suggestion carries no phone model, settings, patch lists or crashes: whatever came along
  // is dropped before it's looked at.
  if (kind === "suggestion") {
    const phone = d.phone && typeof d.phone === "object" ? { app: d.phone.app, patches: d.phone.patches } : d.phone;
    d = { patch: d.patch, title: d.title, what: d.what, steps: d.steps, mention: d.mention, phone: phone };
  }
  const patch = line(d.patch);
  // An idea needn't be about a patch there is.
  if (!patch && kind === "bug") throw bad("Pick the patch the bug is in.");
  if (patch.length > 60) throw bad("That patch name is too long: 60 characters at most.");
  const title = plainTitle(d.title, kind);
  if (title.length > 120) throw bad("Keep the title to 120 characters.");
  if (words(title) < TITLE_MIN_WORDS || title.length < TITLE_MIN_CHARS) throw bad(say.title);
  const what = lines(d.what);
  if (what.length < 10) throw bad(say.short);
  if (what.length > 4000) throw bad(say.long);
  const steps = lines(d.steps);
  if (steps.length > 4000) throw bad(say.steps);

  let phone = null;
  if (d.phone !== null && d.phone !== undefined) {
    if (typeof d.phone !== "object") throw bad(MALFORMED);
    phone = {};
    for (const k of ["app", "patches", "model", "android"]) {
      const s = line(d.phone[k]);
      if (s.length > 120) throw bad("The phone details are too long to send: 120 characters each at most.");
      phone[k] = s;
    }
  }
  const settings = rows(d.settings, 2);
  let patches = null;
  if (d.patches !== null && d.patches !== undefined) {
    if (!Array.isArray(d.patches)) throw bad(MALFORMED);
    if (d.patches.length > 80) throw bad("There are too many patches to send: 80 at most.");
    patches = d.patches.map((p) => {
      const s = line(p);
      if (s.length > 120) throw bad("A patch name is too long to send: 120 characters at most.");
      return s;
    }).filter((s) => !!s);
  }
  const others = [];
  if (d.others !== null && d.others !== undefined) {
    if (!Array.isArray(d.others)) throw bad(MALFORMED);
    if (d.others.length > 80) throw bad("There are too many patch sets to send: 80 at most.");
    for (const o of d.others) {
      if (!o || typeof o !== "object") throw bad(MALFORMED);
      const name = line(o.name);
      if (!name) continue;
      if (name.length > 40) throw bad("A patch set's name is too long: 40 characters at most.");
      const sent = o.sent === true;
      others.push({ name: name, sent: sent, settings: sent ? rows(o.settings || [], 3) : [] });
    }
  }
  let stopped = null;
  if (d.stopped !== null && d.stopped !== undefined) {
    if (!Array.isArray(d.stopped)) throw bad(MALFORMED);
    if (d.stopped.length > 12) throw bad("Too many features that stopped working to send: 12 at most.");
    stopped = [];
    for (const s of d.stopped) {
      if (!s || typeof s !== "object") throw bad(MALFORMED);
      if (s.frames !== undefined && s.frames !== null && !Array.isArray(s.frames)) throw bad(MALFORMED);
      const feature = line(s.feature);
      if (!feature) continue;
      const patch = line(s.patch), error = line(s.error);
      const frames = (s.frames || []).slice(0, 8).map(line).filter((f) => !!f);
      if (feature.length > 120 || patch.length > 120 || error.length > 200 || frames.some((f) => f.length > 200)) {
        throw bad("What stopped working is too long to send. Update the app and try again.");
      }
      stopped.push({ feature, patch, error, frames, last: s.last === true });
    }
  }
  return {
    app, kind, patch, title, what, steps,
    details: { phone, settings, patches, others, stopped },
    mention: d.mention === true,
  };
}

/** The report's JSON: the "data" part (a field, or a file), or a plain JSON body. */
function readData(e) {
  const body = e.requestInfo().body || {};
  let raw = body.data;
  if (Array.isArray(raw)) raw = raw[0];
  if (raw === undefined || raw === null || raw === "") {
    let files = [];
    try {
      files = e.findUploadedFiles("data");
    } catch (_) {
      // Not a file either.
    }
    if (files.length) {
      const reader = files[0].reader.open();
      try {
        raw = toString(reader, 2 * 1024 * 1024);
      } finally {
        reader.close();
      }
    }
  }
  if (raw === undefined || raw === null || raw === "") {
    // Sent as JSON, without screenshots. Copied into plain JS values (lists included).
    if (body.install !== undefined) return JSON.parse(JSON.stringify(body));
    throw bad(MALFORMED);
  }
  if (typeof raw === "object") return JSON.parse(JSON.stringify(raw));
  try {
    return JSON.parse(String(raw));
  } catch (_) {
    throw bad(MALFORMED);
  }
}

/** The screenshots sent, checked: at most 4 PNG, JPEG or WebP images of 10 MB at most. */
function readShots(e) {
  let files = [];
  try {
    files = e.findUploadedFiles("shot");
  } catch (_) {
    // None.
  }
  if (files.length > MAX_SHOTS) throw bad("Add 4 screenshots at most.");
  for (const f of files) {
    if (f.size > MAX_SHOT_BYTES) throw bad("Each screenshot can be 10 MB at most.");
    const reader = f.reader.open();
    let head;
    try {
      head = toBytes(reader, 16);
    } finally {
      reader.close();
    }
    if (!imageType(head)) throw bad("Screenshots must be PNG, JPEG or WebP images.");
  }
  return files;
}

/** The signed-in account, if the request has one (a superuser doesn't count). */
function userOf(e) {
  const auth = e.auth;
  return auth && auth.collection().name === "users" ? auth : null;
}

/** The GitHub login of an account signed in with GitHub, or "" (Google, or GitHub can't say). */
function githubLogin(app, user) {
  let auths = [];
  try {
    auths = app.findAllExternalAuthsByRecord(user);
  } catch (_) {
    return "";
  }
  for (let i = 0; i < auths.length; i++) {
    const a = auths[i];
    if (!a || a.provider() !== "github") continue;
    try {
      const res = github("GET", "/user/" + encodeURIComponent(a.providerId()));
      const login = ok(res) && res.json ? text(res.json.login) : "";
      if (/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) return login;
    } catch (_) {
      // Sent without the mention.
    }
  }
  return "";
}

/**
 * Counts one more against what [who] can send a day: [most], or a refusal that says [message].
 * Deleted ones still count: the server remembers when they sent (in memory only), as well as what
 * [inTable] counts.
 */
function takeTurn(app, who, most, message, inTable) {
  const now = Date.now();
  const there = inTable();
  let allowed = false;
  app.store().setFunc("bugs:sent:" + who, (old) => {
    let times = [];
    try {
      times = JSON.parse(old || "[]").filter((t) => t > now - DAY);
    } catch (_) {
      // Start again.
    }
    if (Math.max(times.length, there) < most) {
      times.push(now);
      allowed = true;
    }
    return JSON.stringify(times);
  });
  if (!allowed) throw new TooManyRequestsError(message);
}

/** A report counts against the install's RATE_PER_DAY. */
function takeReportsTurn(app, hash) {
  takeTurn(app, hash, RATE_PER_DAY, `You've sent ${RATE_PER_DAY} reports today. Try again tomorrow.`, () =>
    app.countRecords("bug_reports",
      $dbx.exp("install = {:i} AND created >= {:since}", { i: hash, since: dbTime(Date.now() - DAY) })));
}

/** Undoes the last takeTurn. */
function giveBack(app, hash) {
  app.store().setFunc("bugs:sent:" + hash, (old) => JSON.stringify(JSON.parse(old || "[]").slice(0, -1)));
}

/** Reports waiting for my OK have an end too, so nobody can fill the disk with them. */
function room(app, shots) {
  const full = (more, most) => app.countRecords("bug_reports", $dbx.exp("state = 'checking'" + more)) >= most;
  if (full("", MAX_WAITING)) throw new TooManyRequestsError("A lot of reports are waiting right now. Try again tomorrow.");
  if (shots && full(" AND shots != '[]' AND shots != ''", MAX_WAITING_WITH_SHOTS)) {
    throw new TooManyRequestsError("A lot of screenshots are waiting right now. Send it without them, or try again tomorrow.");
  }
}

/** POST /api/community/bugs */
function create(e) {
  const community = require(`${__hooks}/community.js`);
  const data = readData(e);
  const install = text(data.install || e.request.url.query().get("install"));
  community.checkInstall(install);
  const draft = readDraft(data);
  // Before it counts as one of today's, and before the screenshots are worked on.
  const old = draft.kind === "bug" && draft.details.phone
    ? require(`${__hooks}/releases.js`).outdated(e.app, draft.details.phone.patches) : "";
  if (old) throw bad(old);
  const sent = readShots(e);
  const hash = require(`${__hooks}/installs.js`).hash(install, "bug_reports");
  room(e.app, sent.length);
  takeReportsTurn(e.app, hash);
  let shots = [];
  try {
    shots = require(`${__hooks}/pictures.js`).redraw(e.app, sent);
  } catch (err) {
    // Nothing was sent, so it doesn't count.
    giveBack(e.app, hash);
    throw err;
  }

  const user = userOf(e);
  const record = new Record(e.app.findCollectionByNameOrId("bug_reports"));
  require(`${__hooks}/installs.js`).put(record, install, "bug_reports");
  if (user) record.set("user", user.id);
  record.set("app", draft.app);
  record.set("kind", draft.kind);
  record.set("patch", draft.patch);
  record.set("title", draft.title);
  record.set("what", draft.what);
  record.set("steps", draft.steps);
  record.set("details", draft.details);
  record.set("mention_login", draft.mention && user ? githubLogin(e.app, user) : "");
  record.set("state", reviewOn() ? "checking" : "approved");
  record.set("issue", 0);
  record.set("replies", []);
  if (shots.length) record.set("shots", shots);
  try {
    e.app.save(record);
  } catch (err) {
    if (/shots/.test(String(err))) throw bad("Screenshots must be PNG, JPEG or WebP images, 10 MB each at most.");
    throw err;
  }
  if (!reviewOn()) publish(e.app, record.id);
  return e.json(200, reportJSON(e.app.findRecordById("bug_reports", record.id)));
}

/** The install's id: the X-Install header, or the ?install= query older apps send. */
function installOf(e) {
  return text(e.request.header.get("X-Install") || e.request.url.query().get("install"));
}

/** Who's asking: the install's hash and the signed-in account, at least one of them. */
function asker(e) {
  const community = require(`${__hooks}/community.js`);
  const install = installOf(e);
  const user = userOf(e);
  let hash = "";
  if (install || !user) {
    community.checkInstall(install);
    hash = require(`${__hooks}/installs.js`).hash(install, "bug_reports");
  }
  return { hash: hash, user: user };
}

/** One of the asker's reports, or a 404. */
function ownReport(e) {
  const who = asker(e);
  let record = null;
  try {
    record = e.app.findRecordById("bug_reports", e.request.pathValue("id"));
  } catch (_) {
    // Missing.
  }
  const mine = record && ((who.hash && record.getString("install") === who.hash) ||
    (who.user && record.getString("user") === who.user.id));
  if (!mine) throw new NotFoundError("That report isn't here: it was deleted, or sent from another phone.");
  return record;
}

/** What a list's ?kind= can be. */
const LIST_KINDS = Object.assign({ all: true }, KINDS);

/** The ?app= and ?kind= a list asks for: Instagram's bugs when left out, as older apps do. */
function wanted(e) {
  const query = e.request.url.query();
  return {
    app: oneOf(query.get("app"), APPS, "instagram", UNKNOWN_APP),
    kind: oneOf(query.get("kind"), LIST_KINDS, "bug", UNKNOWN_KIND),
  };
}

/** GET /api/community/bugs?app=A&kind=K (X-Install) */
function list(e) {
  const who = asker(e);
  const want = wanted(e);
  const filters = [];
  const params = { app: want.app };
  if (want.kind !== "all") params.kind = want.kind;
  if (who.hash) {
    filters.push("install = {:i}");
    params.i = who.hash;
  }
  if (who.user) {
    filters.push("user = {:u}");
    params.u = who.user.id;
  }
  const records = e.app.findRecordsByFilter("bug_reports",
    `(${filters.join(" || ")}) && app = {:app}` + (params.kind ? " && kind = {:kind}" : ""), "-created", 100, 0, params);
  // installHeader: the app can leave the id out of the URL from now on.
  // same: the issues this phone was added to with "I have this too".
  const same = who.hash ? require(`${__hooks}/same.js`).listFor(e.app,
    require(`${__hooks}/installs.js`).hash(installOf(e), "same_here"), want.app) : [];
  return e.json(200, { items: records.map(reportJSON), same: same, installHeader: true });
}

/** GET /api/community/bugs/{id} (X-Install) */
function view(e) {
  return e.json(200, reportJSON(ownReport(e)));
}

/**
 * DELETE /api/community/bugs/{id} (X-Install): the record goes at once, the issue is blanked. When
 * GitHub doesn't take that right away, the answer says so, and it's tried again until it does.
 */
function remove(e) {
  const record = ownReport(e);
  let issue = 0, comment = 0;
  e.app.runInTransaction((tx) => {
    // Read again: it may have gone to GitHub since.
    const now = tx.findRecordById("bug_reports", record.id);
    issue = now.getInt("issue");
    comment = now.getInt("comment");
    removeLater(tx, issue, comment);
    tx.delete(now);
  });
  if (!issue || blankIssue(e.app, issue, comment)) return e.noContent(204);
  return e.json(200, {
    deleted: true,
    waiting: 1,
    message: "It's deleted here. GitHub hasn't taken its text down yet: that's tried again every 5 minutes.",
  });
}

// -------------------------------------------------------------------
// The open issues
//
// One look at GitHub every 10 minutes per kind serves every app and patch, whatever is asked.

/** Forgets the open issues looked up, so the next look sees a change at once. */
function forgetOpen(app) {
  for (const kind of Object.keys(KINDS)) app.store().remove(openKey(kind));
}

function openKey(kind) {
  return "bugs:open:" + repo() + ":" + kind;
}

/**
 * The apps an issue is about: its app labels; without one, the last line of an issue sent from
 * the app, or the issue form's App answer; and Instagram when it says neither.
 */
function appsOf(issue, names) {
  const lower = names.map((n) => n.toLowerCase());
  const labelled = Object.keys(APPS).filter((a) => lower.indexOf(APPS[a].toLowerCase()) >= 0);
  if (labelled.length) return labelled;
  const sent = text(issue.body).match(/\nReported in the ([^\n\r]+?) app(?: by @[A-Za-z0-9-]+)?\s*$/);
  const sender = sent ? Object.keys(APPS).filter((a) => APPS[a] === sent[1]) : [];
  if (sender.length) return sender;
  const form = text(issue.body).match(/^### App\s*\n\s*([^\n\r]+)/m);
  const named = form ? form[1].trim().toLowerCase() : "";
  const found = Object.keys(APPS).filter((a) => APPS[a].toLowerCase() === named);
  return found.length ? found : ["instagram"];
}

/** An issue as the look keeps it: every label, the title as GitHub has it. */
function seen(issue, names) {
  return {
    number: issue.number,
    title: line(issue.title),
    names: names,
    apps: appsOf(issue, names),
    comments: issue.comments || 0,
    created: githubTime(issue.created_at),
    updated: githubTime(issue.updated_at),
    url: text(issue.html_url),
  };
}

/**
 * An issue as the app gets it: its labels but the kind's, "from the app" and the apps'. With
 * both kinds asked for, it says its app and kind too.
 */
function listed(entry, want) {
  const all = want.kind === "all";
  const kind = all ? entry.kind : want.kind;
  const own = all ? kindLabels().concat("from the app") : [KINDS[kind].label, "from the app"];
  const appLabels = Object.keys(APPS).map((a) => APPS[a].toLowerCase());
  // A release has a change for it already: "fixedIn" the first one, "fixedStable" the stable one.
  const fixed = entry.fix ? { fixedIn: entry.fix.first, fixedStable: entry.fix.stable } : {};
  return Object.assign(all ? { app: want.app, kind: kind } : {}, fixed, {
    number: entry.number,
    title: plainTitle(entry.title, kind).substring(0, 200),
    labels: entry.names.filter((n) => own.indexOf(n) < 0 && appLabels.indexOf(n.toLowerCase()) < 0),
    fromApp: entry.names.indexOf("from the app") >= 0,
    comments: entry.comments,
    created: entry.created,
    updated: entry.updated,
    url: entry.url,
  });
}

function kindLabels() {
  return Object.keys(KINDS).map((k) => KINDS[k].label);
}

function labelNames(issue) {
  return (issue.labels || []).map((l) => text(typeof l === "string" ? l : l && l.name));
}

/** How long a change GitHub told us about is laid over the issues GitHub lists. */
const NOTE_KEEP = 5 * 60 * 1000;

/** The issues looked up with the changes noted laid over them, newest first. */
function withNotes(issues, notes, kind) {
  for (const n of Object.keys(notes)) {
    issues = issues.filter((i) => i.number !== Number(n));
    const entry = notes[n].entry;
    if (entry && entry.names.indexOf(KINDS[kind].label) >= 0) issues.push(entry);
  }
  return issues.sort((a, b) => b.number - a.number);
}

function recentNotes(app) {
  let notes = {};
  try {
    notes = JSON.parse(app.store().get("bugs:notes:" + repo()) || "{}") || {};
  } catch (_) {
    // None kept.
  }
  const now = Date.now();
  for (const n of Object.keys(notes)) if (!(now - notes[n].at < NOTE_KEEP)) delete notes[n];
  return notes;
}

function cachedLook(app, kind) {
  try {
    return JSON.parse(app.store().get(openKey(kind)) || "null");
  } catch (_) {
    // Looked up again.
    return null;
  }
}

/**
 * Takes in what GitHub just said about an issue (made here, or from the webhook). GitHub's issue
 * list can lag a few seconds behind a new issue, and a look in that gap kept the issue out of
 * the app for 10 minutes, so the change is laid over the list looked up, and over every look
 * for the next 5 minutes.
 */
function noteIssue(app, issue) {
  if (!issue || !(issue.number > 0)) return forgetOpen(app);
  const closed = issue.pull_request || text(issue.state) !== "open";
  // Labels not given: it can't be told what it is, so GitHub is asked again.
  if (!closed && !Array.isArray(issue.labels)) return forgetOpen(app);
  const names = labelNames(issue);
  const notes = recentNotes(app);
  // Webhooks can come out of order: an older word on the issue doesn't replace a newer one.
  const updated = Date.parse(text(issue.updated_at)) || Date.now();
  const before = notes[issue.number];
  if (before && before.updated > updated) return;
  notes[issue.number] = { at: Date.now(), updated: updated, entry: closed ? null : seen(issue, names) };
  app.store().set("bugs:notes:" + repo(), JSON.stringify(notes));
  for (const kind of Object.keys(KINDS)) {
    const cached = cachedLook(app, kind);
    if (!cached) continue;
    cached.issues = withNotes(cached.issues, notes, kind);
    app.store().set(openKey(kind), JSON.stringify(cached));
  }
}

/** The open issues of a kind, of every app: null when GitHub has never answered. */
function openIssues(app, kind) {
  const cached = cachedLook(app, kind);
  if (cached && Date.now() - cached.at < KNOWN_CACHE) return cached;
  // GitHub just didn't answer: not asked again for every request that comes meanwhile.
  const failed = "bugs:open-failed:" + repo() + ":" + kind;
  if (Date.now() - (app.store().get(failed) || 0) < 60 * 1000) return cached;
  try {
    const at = Date.now();
    const issues = [];
    // At most 500 open issues: past that, the count stops there.
    for (let page = 1; page <= 5; page++) {
      const res = github("GET", repoPath() + `/issues?state=open&labels=${KINDS[kind].label}&per_page=100&page=${page}`);
      if (!ok(res) || !res.json) throw failure("Counting the issues", res);
      for (let i = 0; i < res.json.length; i++) {
        const issue = res.json[i];
        if (!issue.pull_request) issues.push(seen(issue, labelNames(issue)));
      }
      if (res.json.length < 100) break;
    }
    const look = { at: at, issues: withNotes(issues, recentNotes(app), kind) };
    app.store().set(openKey(kind), JSON.stringify(look));
    return look;
  } catch (err) {
    app.store().set(failed, Date.now());
    app.logger().warn("Known issues couldn't be counted", "error", String(err));
    return cached;
  }
}

/**
 * The open issues asked for: the app's, of the kind or both, with the patch's label if given,
 * newest first. Null when GitHub didn't answer.
 */
function openFor(app, want, patch) {
  const found = {};
  // Bugs first: an issue with both labels counts once, as a bug.
  for (const kind of want.kind === "all" ? Object.keys(KINDS) : [want.kind]) {
    const look = openIssues(app, kind);
    if (!look) return null;
    for (const i of look.issues) if (!found[i.number]) found[i.number] = Object.assign({ kind: kind }, i);
  }
  return Object.keys(found).map((n) => found[n])
    .filter((i) => i.apps.indexOf(want.app) >= 0)
    .filter((i) => !patch || kindLabels().indexOf(patch) >= 0 || i.names.indexOf(patch) >= 0)
    .sort((a, b) => b.number - a.number);
}

/**
 * The issues closed lately as done that a release names, of a kind: what somebody on an older version
 * would report again. Empty when GitHub doesn't answer: the open ones matter more.
 */
function fixedIssues(app, kind, fixes) {
  const key = "bugs:fixed:" + repo() + ":" + kind;
  let cached = null;
  try {
    cached = JSON.parse(app.store().get(key) || "null");
  } catch (_) {
    // Looked up again.
  }
  if (!cached || Date.now() - cached.at >= KNOWN_CACHE) {
    try {
      const res = github("GET", repoPath() +
        `/issues?state=closed&labels=${KINDS[kind].label}&sort=updated&direction=desc&per_page=100`, undefined, 8);
      if (!ok(res) || !res.json) throw failure("Listing the fixed issues", res);
      const issues = [];
      for (let i = 0; i < res.json.length; i++) {
        const issue = res.json[i];
        if (issue.pull_request || text(issue.state_reason) === "not_planned") continue;
        issues.push(Object.assign(seen(issue, labelNames(issue)), { closed: githubTime(issue.closed_at) }));
      }
      cached = { at: Date.now(), issues: issues };
    } catch (err) {
      app.logger().warn("Fixed issues couldn't be listed", "error", String(err));
      // Not asked again for a while either.
      cached = { at: Date.now(), issues: cached ? cached.issues : [] };
    }
    app.store().set(key, JSON.stringify(cached));
  }
  const since = new Date(Date.now() - FIXED_DAYS * DAY).toISOString();
  return cached.issues.filter((i) => fixes[i.number] && i.closed >= since);
}

/** The app's issues fixed lately, newest first. */
function fixedFor(app, want, fixes) {
  const found = {};
  for (const kind of want.kind === "all" ? Object.keys(KINDS) : [want.kind]) {
    for (const i of fixedIssues(app, kind, fixes)) if (!found[i.number]) found[i.number] = Object.assign({ kind: kind }, i);
  }
  return Object.keys(found).map((n) => found[n]).filter((i) => i.apps.indexOf(want.app) >= 0)
    .sort((a, b) => b.number - a.number).slice(0, FIXED_LISTED);
}

/**
 * The same on GitHub. Instagram's issues from before have no app label, so its search doesn't
 * ask for one.
 */
function knownURL(want, patch) {
  // A comma is "either" in GitHub's search.
  const kinds = want.kind === "all" ? kindLabels().join(",") : KINDS[want.kind].label;
  const labels = (want.app === "instagram" ? [] : [APPS[want.app]])
    .concat(patch && kindLabels().indexOf(patch) < 0 ? [patch] : []);
  const q = `is:issue is:open label:${kinds}` +
    labels.map((l) => " label:" + (/[\s,]/.test(l) ? `"${l.replace(/"/g, "")}"` : l)).join("");
  return `https://github.com/${repo()}/issues?q=` + encodeURIComponent(q);
}

/** What this server takes: kinds of report, apps reports come from, apps with themes. */
function takes() {
  return {
    kinds: Object.keys(KINDS),
    apps: Object.keys(APPS),
    themes: Object.keys(require(`${__hooks}/buildcode.js`).FORMATS),
  };
}

const NO_ANSWER = { status: 502, message: "GitHub didn't answer. Try again in a bit.", data: {} };

/** GET /api/community/bugs/known?patch=P&app=A&kind=K: the open issues, counted. */
function known(e) {
  const want = wanted(e);
  const patch = labelName(e.request.url.query().get("patch"));
  const issues = openFor(e.app, want, patch);
  if (!issues) return e.json(502, NO_ANSWER);
  return e.json(200, { open: issues.length, url: knownURL(want, patch) });
}

/**
 * GET /api/community/bugs/open?patch=P&app=A&kind=K: the open issues themselves, newest first,
 * from the same look at GitHub as the count, and the ones fixed lately. Public on GitHub already.
 * "kinds", "apps" and "themes" tell the app what this server takes, "same" that it takes "I have
 * this too": an older one sends none of them.
 */
function openList(e) {
  const want = wanted(e);
  const patch = labelName(e.request.url.query().get("patch"));
  const issues = openFor(e.app, want, patch);
  if (!issues) return e.json(502, NO_ANSWER);
  const fixes = require(`${__hooks}/releases.js`).fixes(e.app);
  const withFix = (i) => listed(fixes[i.number] ? Object.assign({ fix: fixes[i.number] }, i) : i, want);
  return e.json(200, Object.assign({
    total: issues.length,
    items: issues.slice(0, OPEN_LISTED).map(withFix),
    fixed: fixedFor(e.app, want, fixes).filter((i) => !issues.some((o) => o.number === i.number)).map(withFix),
    same: true,
    url: knownURL(want, patch),
  }, takes()));
}

// -------------------------------------------------------------------
// GitHub's webhook

function reportsWithIssue(app, number) {
  if (!(number > 0)) return [];
  return app.findRecordsByFilter("bug_reports", "issue = {:n}", "", 0, 0, { n: number });
}

/** The time GitHub sent, as the apps read it. */
function githubTime(s) {
  const t = Date.parse(text(s));
  return isNaN(t) ? new Date().toISOString().replace(/\.\d+Z$/, "Z") : new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
}

function onIssue(app, p) {
  const issue = p.issue || {};
  let changed = 0;
  for (const record of reportsWithIssue(app, issue.number)) {
    if (p.action === "closed") {
      record.set("state", "closed");
      record.set("closed", new DateTime());
      record.set("close_reason", line(issue.state_reason || "completed").substring(0, 20));
    } else if (p.action === "reopened") {
      record.set("state", "open");
      record.set("closed", "");
      record.set("close_reason", "");
    } else if (p.action === "edited") {
      const title = plainTitle(issue.title, kindOf(record)).substring(0, 120);
      if (title.length < 1 || title === record.getString("title")) continue;
      record.set("title", title);
    } else if (p.action === "deleted") {
      record.set("state", "closed");
      record.set("closed", new DateTime());
      record.set("close_reason", "deleted");
      record.set("issue", 0);
      record.set("url", "");
    } else {
      continue;
    }
    app.save(record);
    changed++;
  }
  return changed;
}

function onComment(app, p) {
  const c = p.comment || {};
  const author = text(c.user && c.user.login);
  if (fromBot(c.user)) return 0;
  let changed = 0;
  for (const record of reportsWithIssue(app, p.issue && p.issue.number)) {
    let replies = jsonOf(record, "replies", []).filter((r) => r.id !== c.id);
    if (p.action === "created" || p.action === "edited") {
      replies.push({
        id: c.id,
        author: author,
        owner: c.author_association === "OWNER",
        body: text(c.body).substring(0, 8000),
        created: githubTime(c.created_at),
      });
      replies.sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : 0));
      if (replies.length > MAX_REPLIES) replies = replies.slice(replies.length - MAX_REPLIES);
    } else if (p.action !== "deleted") {
      continue;
    }
    record.set("replies", replies);
    app.save(record);
    changed++;
  }
  return changed;
}

/** What the issue form's "Patches version" says, or "". */
function formVersion(body) {
  const m = text(body).match(/^### Patches version\s*\n\s*([^\n\r]+)/m);
  const v = m ? m[1].match(/\d+\.\d+\.\d+(?:-dev\.\d+)?/i) : null;
  return v ? "v" + v[0] : "";
}

/**
 * A bug from GitHub's own form about patches that are older than the newest stable release gets one
 * comment with how to update. Nothing else happens to it: it stays open.
 */
function tellOutdated(app, issue) {
  if (!token() || fromBot(issue.user) || issue.pull_request) return;
  const names = labelNames(issue);
  if (names.indexOf("from the app") >= 0 || names.indexOf(KINDS.bug.label) < 0) return;
  const releases = require(`${__hooks}/releases.js`);
  const version = formVersion(issue.body);
  const stable = version ? releases.newestStable(app) : "";
  if (!stable || !releases.older(version, stable)) return;
  // GitHub can send the same event again.
  const key = "bugs:told:" + issue.number;
  const mark = $security.randomString(16);
  if (app.store().getOrSet(key, () => mark) !== mark) return;
  try {
    const res = github("POST", repoPath() + "/issues/" + issue.number + "/comments", {
      body: `This was reported with patches ${version}, and ${stable} is the newest version, so it may be fixed already.\n\n` +
        `${releases.HOW}\n\nDoes it still happen after that? Say so here, with the new version. ` +
        "If not, you can close this.\n",
    }, 8);
    if (!ok(res)) throw failure("Commenting", res);
  } catch (err) {
    app.logger().warn("An outdated report couldn't be told so", "issue", issue.number, "error", String(err));
  }
}

/** A published release: every "#N" in its notes marks issue N as fixed in that release. */
function onRelease(app, p) {
  if (p.action !== "published" || !p.release) return 0;
  const tag = line(p.release.tag_name).substring(0, 60);
  if (!tag) return 0;
  let changed = 0;
  for (const n of require(`${__hooks}/releases.js`).named(p.release.body)) {
    for (const record of reportsWithIssue(app, n)) {
      record.set("fixed_in", tag);
      app.save(record);
      changed++;
    }
  }
  return changed;
}

/** POST /api/community/github/webhook: signed with GITHUB_WEBHOOK_SECRET (X-Hub-Signature-256). */
function webhook(e) {
  const secret = env("GITHUB_WEBHOOK_SECRET");
  // Off: as if the route weren't there.
  if (!secret) throw new NotFoundError("Not found.");
  const raw = toString(e.request.body);
  const given = text(e.request.header.get("X-Hub-Signature-256"));
  const expected = "sha256=" + $security.hs256(raw, secret);
  if (!given || !$security.equal(given, expected)) throw new UnauthorizedError("That signature isn't right.");
  let p;
  try {
    p = JSON.parse(raw);
  } catch (_) {
    throw new BadRequestError("That isn't JSON.");
  }
  const from = p.repository && p.repository.full_name ? String(p.repository.full_name) : "";
  if (from.toLowerCase() !== repo().toLowerCase()) return e.json(200, { changed: 0 });
  const event = text(e.request.header.get("X-GitHub-Event"));
  let changed = 0;
  // Any issue opened, closed, relabelled or commented on: the open issues list takes it in.
  if (event === "issues" || event === "issue_comment") {
    if (event === "issues" && (p.action === "deleted" || p.action === "closed")) {
      noteIssue(e.app, Object.assign({}, p.issue, { state: "closed" }));
    } else {
      noteIssue(e.app, p.issue);
    }
  }
  if (event === "issues") {
    changed = onIssue(e.app, p);
    require(`${__hooks}/same.js`).onIssue(e.app, p);
    if (p.action === "opened") tellOutdated(e.app, p.issue || {});
  } else if (event === "issue_comment") {
    changed = onComment(e.app, p);
  } else if (event === "release") {
    if (p.release) require(`${__hooks}/releases.js`).changed(e.app, p.action, p.release);
    changed = onRelease(e.app, p);
  }
  return e.json(200, { changed: changed });
}

// -------------------------------------------------------------------
// Hooks and crons

/** Before a report is saved (the dashboard included): a rejected one is closed, and drops its screenshots. */
function prepareUpdate(record) {
  const state = record.getString("state");
  if (state === "rejected") {
    if (record.getDateTime("closed").isZero()) record.set("closed", new DateTime());
    if (record.getStringSlice("shots").length) record.set("shots", []);
  } else if ((state === "checking" || state === "approved") && record.getInt("issue") === 0) {
    record.set("closed", "");
  }
}

/** After a report is saved: approved and not on GitHub yet means it goes now. */
function afterUpdate(app, record) {
  if (record.getString("state") === "approved" && record.getInt("issue") === 0) publish(app, record.id);
}

/** Every few minutes: deleted reports' issues still to blank, and approved reports GitHub didn't take. */
function retry(app) {
  if (!token()) return;
  for (const row of app.findRecordsByFilter("issue_removals", "id != ''", "tries,created", 20, 0)) {
    blankIssue(app, row.getInt("issue"), row.getInt("comment"));
  }
  require(`${__hooks}/same.js`).retry(app);
  const waiting = app.findRecordsByFilter("bug_reports", "state = 'approved' && issue = 0", "created", 10, 0);
  for (const record of waiting) publish(app, record.id);
}

/** Daily: reports whose issue closed (or that I turned down) 30 days ago or more leave the server. */
function cleanup(app) {
  const cut = dbTime(Date.now() - KEEP_DAYS * DAY);
  const old = app.findRecordsByFilter("bug_reports", "closed != '' && closed < {:cut}", "closed", 500, 0, { cut: cut });
  for (const record of old) app.delete(record);
  require(`${__hooks}/same.js`).cleanup(app);
  // And the remembered send times (takeTurn) older than a day.
  const store = app.store();
  const keys = store.keys();
  for (let i = 0; i < keys.length; i++) {
    if (String(keys[i]).indexOf("bugs:sent:") !== 0) continue;
    try {
      const recent = JSON.parse(store.get(keys[i]) || "[]").filter((t) => t > Date.now() - DAY);
      if (!recent.length) store.remove(keys[i]);
    } catch (_) {
      store.remove(keys[i]);
    }
  }
}

/** An account's published reports, before the account (and with it the reports) goes. */
function issuesOf(app, userId) {
  return app.findRecordsByFilter("bug_reports", "user = {:u} && issue > 0", "", 0, 0, { u: userId })
    .map((r) => ({ issue: r.getInt("issue"), comment: r.getInt("comment") }));
}

/** Blanks as many as fit in a few seconds, so the app isn't kept waiting; the cron does the rest. */
function blankIssues(app, all) {
  const until = Date.now() + 5000;
  for (const i of all) if (Date.now() < until) blankIssue(app, i.issue, i.comment);
}

module.exports = {
  KINDS, APPS, UNKNOWN_APP, NO_ANSWER, kindOf, appOf, takes,
  github, ok, repo, repoPath, knownURL, token, oneOf, wanted, openFor, plainTitle, takeTurn, dbTime, installOf, jsonOf,
  create, list, view, remove, known, openList, webhook, prepareUpdate, afterUpdate, retry, cleanup, issuesOf, removeLater,
  blankIssues, userOf, issueBody, labelsOf, reportJSON, publish, iso, imageType,
};

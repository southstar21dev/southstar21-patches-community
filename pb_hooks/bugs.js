// SPDX-License-Identifier: AGPL-3.0-or-later
// Bug reports from the app: taken here, checked by me first (unless BUG_REVIEW=off), then sent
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
// DELETE /api/community/bugs/{id}             delete it; its issue is blanked and closed
//
// The last three take the install's id in the X-Install header, so it stays out of the request
// logs (they keep the URL). Apps from before ask with ?install=X, which still works.
// GET    /api/community/bugs/known?patch=P    the open issues for a patch, counted
// GET    /api/community/bugs/open?patch=P     the open issues themselves, newest first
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
const DAY = 24 * 3600 * 1000;
/** Days a report stays on the server after its issue is closed. */
const KEEP_DAYS = 30;
const KNOWN_CACHE = 10 * 60 * 1000;
const MAX_REPLIES = 300;
const UA = "southstar21-patches-community";
const REMOVED = "Removed by the reporter.";
const OTHER_SETS = ["Piko", "HushGram"];
// Issue titles on GitHub start "bug: ", as the issue form's do. The app never shows it: titles
// lose it on the way back, and a "bug:" typed at the start isn't doubled. "Bug" in the
// sentence itself ("Bug when I open Reels") stays, only "bug" with a colon goes.
const ISSUE_PREFIX = "bug: ";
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

/** A title without the "bug:" GitHub's titles start with, however often it was typed. */
function plainTitle(v) {
  return line(v).replace(/^(bug\s*:\s*)+/i, "");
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
 * What someone wrote, made safe to post: an @name becomes code, so GitHub doesn't notify that
 * person, and HTML can't open or close the folded sections.
 */
function quiet(v) {
  return text(v)
    .replace(/</g, "&lt;")
    .replace(/(^|[^\w`])@([A-Za-z0-9][A-Za-z0-9-]*)/g, "$1`@$2`");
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
function github(method, path, body) {
  const headers = {
    Accept: "application/vnd.github+json",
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
    timeout: 30,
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

const LABEL_COLORS = { bug: "d73a4a", "from the app": "4f5bd5" };

/** A label on the repo, made if it isn't there yet. */
function ensureLabel(app, name) {
  const key = "bugs:label:" + repo() + ":" + name;
  if (app.store().get(key)) return;
  const res = github("GET", repoPath() + "/labels/" + encodeURIComponent(name));
  if (res.statusCode === 404) {
    const color = LABEL_COLORS[name] || (name.indexOf("with ") === 0 ? "c5def5" : "ededed");
    const made = github("POST", repoPath() + "/labels", { name: name, color: color });
    // 422: made at the same moment by another report.
    if (!ok(made) && made.statusCode !== 422) throw failure(`Making the label "${name}"`, made);
  } else if (!ok(res)) {
    throw failure(`Looking up the label "${name}"`, res);
  }
  app.store().set(key, true);
}

/** GitHub's labels are at most 50 characters. */
function labelName(patch) {
  return line(patch).substring(0, 50).trim();
}

/** The issue's labels: bug, "from the app", the patch, and "with Piko" and so on. */
function labelsOf(record) {
  const labels = ["bug", "from the app"];
  const patch = labelName(record.getString("patch"));
  if (patch && labels.indexOf(patch) < 0) labels.push(patch);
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
  parts.push("### What happened\n\n" + quiet(record.getString("what")));
  if (record.getString("steps")) parts.push("### Steps\n\n" + quiet(record.getString("steps")));
  if (shots) parts.push("### Screenshots\n\n" + shots);

  const phone = details.phone;
  if (phone) {
    const rows = [];
    if (phone.app) rows.push(phone.app);
    if (phone.patches) rows.push("Patches " + phone.patches);
    const device = [phone.model, phone.android].filter((s) => !!s).join(", ");
    if (device) rows.push(device);
    // GitHub shows each line of an issue on its own line.
    if (rows.length) parts.push("### Phone\n\n" + rows.join("\n"));
  }

  const patch = quiet(record.getString("patch"));
  if (details.settings) {
    parts.push(`<details>\n<summary><b>${patch} settings</b></summary>\n\n` +
      settingsTable(details.settings, false) + "\n\n</details>");
  }

  if (details.patches) {
    parts.push("### Other patches\n\n" + (details.patches.length ? details.patches.map(quiet).join(", ") : "None"));
  }

  const others = details.others || [];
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
  parts.push("---\n\n" + (login ? "Reported in the app by @" + login : "Reported in the app"));
  return parts.join("\n\n") + "\n";
}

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

    const labels = labelsOf(record);
    for (const label of labels) ensureLabel(app, label);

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

    const res = github("POST", repoPath() + "/issues", {
      title: ISSUE_PREFIX + record.getString("title"),
      body: issueBody(record, shots),
      labels: labels,
    });
    if (!ok(res) || !res.json || !res.json.number) throw failure("Making the issue", res);
    noteIssue(app, res.json);

    record.set("issue", res.json.number);
    record.set("url", String(res.json.html_url || `https://github.com/${repo()}/issues/${res.json.number}`));
    record.set("state", "open");
    record.set("published", new DateTime());
    record.set("error", "");
    // The issue has them now: the server's copies go.
    record.set("shots", []);
    app.save(record);
    return true;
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

/** Replaces a deleted report's issue with a line saying so, and closes it. */
function blankIssue(app, number) {
  if (!token() || !(number > 0)) return;
  try {
    const res = github("PATCH", repoPath() + "/issues/" + number,
      { body: REMOVED, state: "closed", state_reason: "not_planned" });
    if (!ok(res)) app.logger().error("A deleted report's issue couldn't be blanked", "issue", number, "status", res.statusCode);
    if (ok(res) && res.json) noteIssue(app, res.json);
    else forgetOpen(app);
  } catch (err) {
    app.logger().error("A deleted report's issue couldn't be blanked", "issue", number, "error", String(err));
  }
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

/** What the app sent, checked, with the limits worded for people. */
function readDraft(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) throw bad(MALFORMED);
  const patch = line(d.patch);
  if (!patch) throw bad("Pick the patch the bug is in.");
  if (patch.length > 60) throw bad("That patch name is too long: 60 characters at most.");
  const title = plainTitle(d.title);
  if (title.length > 120) throw bad("Keep the title to 120 characters.");
  if (words(title) < TITLE_MIN_WORDS || title.length < TITLE_MIN_CHARS) {
    throw bad("Say what goes wrong and where, in at least 3 words, like “Tab bar covers the keyboard”.");
  }
  const what = lines(d.what);
  if (what.length < 10) throw bad("Say what happened in at least 10 characters.");
  if (what.length > 4000) throw bad("Keep “What happened” to 4,000 characters.");
  const steps = lines(d.steps);
  if (steps.length > 4000) throw bad("Keep the steps to 4,000 characters.");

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
    patch, title, what, steps,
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
 * Counts this report against the install's reports a day (RATE_PER_DAY). Deleted reports still count: the server
 * remembers when the install sent (in memory only), as well as what's in the table.
 */
function takeTurn(app, hash) {
  const now = Date.now();
  const inTable = app.countRecords("bug_reports",
    $dbx.exp("install = {:i} AND created >= {:since}", { i: hash, since: dbTime(now - DAY) }));
  let allowed = false;
  app.store().setFunc("bugs:sent:" + hash, (old) => {
    let times = [];
    try {
      times = JSON.parse(old || "[]").filter((t) => t > now - DAY);
    } catch (_) {
      // Start again.
    }
    if (Math.max(times.length, inTable) < RATE_PER_DAY) {
      times.push(now);
      allowed = true;
    }
    return JSON.stringify(times);
  });
  if (!allowed) throw new TooManyRequestsError(`You've sent ${RATE_PER_DAY} reports today. Try again tomorrow.`);
}

/** POST /api/community/bugs */
function create(e) {
  const community = require(`${__hooks}/community.js`);
  const data = readData(e);
  const install = text(data.install || e.request.url.query().get("install"));
  community.checkInstall(install);
  const draft = readDraft(data);
  const shots = readShots(e);
  const hash = community.installHash(install);
  takeTurn(e.app, hash);

  const user = userOf(e);
  const record = new Record(e.app.findCollectionByNameOrId("bug_reports"));
  record.set("install", hash);
  if (user) record.set("user", user.id);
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
    hash = community.installHash(install);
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

/** GET /api/community/bugs (X-Install) */
function list(e) {
  const who = asker(e);
  const filters = [];
  const params = {};
  if (who.hash) {
    filters.push("install = {:i}");
    params.i = who.hash;
  }
  if (who.user) {
    filters.push("user = {:u}");
    params.u = who.user.id;
  }
  const records = e.app.findRecordsByFilter("bug_reports", filters.join(" || "), "-created", 100, 0, params);
  // installHeader: the app can leave the id out of the URL from now on.
  return e.json(200, { items: records.map(reportJSON), installHeader: true });
}

/** GET /api/community/bugs/{id} (X-Install) */
function view(e) {
  return e.json(200, reportJSON(ownReport(e)));
}

/** DELETE /api/community/bugs/{id} (X-Install): the record goes at once, the issue is blanked. */
function remove(e) {
  const record = ownReport(e);
  const issue = record.getInt("issue");
  e.app.delete(record);
  blankIssue(e.app, issue);
  return e.noContent(204);
}

/**
 * The open bug issues counted by label: {"all": 12, "labels": {"Navigation bar": 2, ...}}.
 * One look at GitHub every 10 minutes serves every patch, whatever the app asks for.
 */
/** Forgets the open issues looked up, so the next look sees a change at once. */
function forgetOpen(app) {
  app.store().remove("bugs:open:" + repo());
}

/** An issue as the open list keeps it. */
function listed(issue, names) {
  return {
    number: issue.number,
    title: plainTitle(issue.title).substring(0, 200),
    labels: names.filter((n) => n !== "bug" && n !== "from the app"),
    fromApp: names.indexOf("from the app") >= 0,
    comments: issue.comments || 0,
    created: githubTime(issue.created_at),
    updated: githubTime(issue.updated_at),
    url: text(issue.html_url),
  };
}

function labelNames(issue) {
  return (issue.labels || []).map((l) => text(typeof l === "string" ? l : l && l.name));
}

/** How long a change GitHub told us about is laid over the issues GitHub lists. */
const NOTE_KEEP = 5 * 60 * 1000;

/** The open list with the changes noted laid over it, counted again. Null if it can't be. */
function withNotes(counts, notes) {
  if (!counts || !counts.issues || counts.issues.length !== counts.all) return null;
  let issues = counts.issues;
  for (const n of Object.keys(notes)) {
    issues = issues.filter((i) => i.number !== Number(n));
    if (notes[n].entry) issues.push(notes[n].entry);
  }
  if (issues.length > OPEN_LISTED) return null;
  issues.sort((a, b) => b.number - a.number);
  const out = { at: counts.at, all: issues.length, labels: {}, issues: issues };
  for (const i of issues) {
    for (const name of ["bug"].concat(i.fromApp ? ["from the app"] : [], i.labels)) {
      out.labels[name] = (out.labels[name] || 0) + 1;
    }
  }
  return out;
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

/**
 * Takes in what GitHub just said about an issue (made here, or from the webhook). GitHub's issue
 * list can lag a few seconds behind a new issue, and a look in that gap kept the issue out of
 * the app for 10 minutes, so the change is laid over the list looked up, and over every look
 * for the next 5 minutes.
 */
function noteIssue(app, issue) {
  if (!issue || !(issue.number > 0)) return forgetOpen(app);
  const closed = issue.pull_request || text(issue.state) !== "open";
  // Labels not given: it can't be told whether it's a bug, so GitHub is asked again.
  if (!closed && !Array.isArray(issue.labels)) return forgetOpen(app);
  const names = labelNames(issue);
  const notes = recentNotes(app);
  // Webhooks can come out of order: an older word on the issue doesn't replace a newer one.
  const updated = Date.parse(text(issue.updated_at)) || Date.now();
  const before = notes[issue.number];
  if (before && before.updated > updated) return;
  notes[issue.number] = {
    at: Date.now(),
    updated: updated,
    entry: !closed && names.indexOf("bug") >= 0 ? listed(issue, names) : null,
  };
  app.store().set("bugs:notes:" + repo(), JSON.stringify(notes));
  const key = "bugs:open:" + repo();
  let cached = null;
  try {
    cached = JSON.parse(app.store().get(key) || "null");
  } catch (_) {
    // Looked up again.
  }
  const counts = withNotes(cached, notes);
  if (counts) app.store().set(key, JSON.stringify(counts));
  else forgetOpen(app);
}

function openBugs(app) {
  const key = "bugs:open:" + repo();
  let cached = null;
  try {
    cached = JSON.parse(app.store().get(key) || "null");
  } catch (_) {
    // Counted again.
  }
  if (cached && Date.now() - cached.at < KNOWN_CACHE) return cached;
  try {
    const counts = { at: Date.now(), all: 0, labels: {}, issues: [] };
    // At most 500 open bugs: past that, the count says 500.
    for (let page = 1; page <= 5; page++) {
      const res = github("GET", repoPath() + `/issues?state=open&labels=bug&per_page=100&page=${page}`);
      if (!ok(res) || !res.json) throw failure("Counting the issues", res);
      for (let i = 0; i < res.json.length; i++) {
        const issue = res.json[i];
        if (issue.pull_request) continue;
        counts.all++;
        const names = labelNames(issue);
        for (const name of names) counts.labels[name] = (counts.labels[name] || 0) + 1;
        if (counts.issues.length < OPEN_LISTED) counts.issues.push(listed(issue, names));
      }
      if (res.json.length < 100) break;
    }
    const noted = withNotes(counts, recentNotes(app)) || counts;
    app.store().set(key, JSON.stringify(noted));
    return noted;
  } catch (err) {
    app.logger().warn("Known issues couldn't be counted", "error", String(err));
    return cached;
  }
}

/** The open bugs on GitHub, with the patch's label if given. */
function knownURL(patch) {
  const labels = ["bug"].concat(patch && patch !== "bug" ? [patch] : []);
  const q = "is:issue is:open " + labels.map((l) => "label:" + (/[\s,]/.test(l) ? `"${l.replace(/"/g, "")}"` : l)).join(" ");
  return `https://github.com/${repo()}/issues?q=` + encodeURIComponent(q);
}

/** GET /api/community/bugs/known?patch=P: the open bug issues (with the patch's label), counted. */
function known(e) {
  const patch = labelName(e.request.url.query().get("patch"));
  const labels = ["bug"].concat(patch && patch !== "bug" ? [patch] : []);
  const url = knownURL(patch);
  const counts = openBugs(e.app);
  if (!counts) return e.json(502, { status: 502, message: "GitHub didn't answer. Try again in a bit.", data: {} });
  return e.json(200, { open: labels.length > 1 ? counts.labels[patch] || 0 : counts.all, url: url });
}

/**
 * GET /api/community/bugs/open?patch=P: the open bug issues themselves (with the patch's label),
 * newest first, from the same look at GitHub as the count. Public on GitHub already.
 */
function openList(e) {
  const patch = labelName(e.request.url.query().get("patch"));
  const counts = openBugs(e.app);
  if (!counts) return e.json(502, { status: 502, message: "GitHub didn't answer. Try again in a bit.", data: {} });
  const issues = (counts.issues || []).filter((i) => !patch || patch === "bug" || i.labels.indexOf(patch) >= 0);
  return e.json(200, {
    total: patch && patch !== "bug" ? counts.labels[patch] || 0 : counts.all,
    items: issues,
    url: knownURL(patch),
  });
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
      const title = plainTitle(issue.title).substring(0, 120);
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

/** A published release: every "#N" in its notes marks issue N as fixed in that release. */
function onRelease(app, p) {
  if (p.action !== "published" || !p.release) return 0;
  const tag = line(p.release.tag_name).substring(0, 60);
  if (!tag) return 0;
  const seen = {};
  const re = /(^|[^\w&/#])#(\d+)\b/g;
  let m;
  let changed = 0;
  while ((m = re.exec(text(p.release.body))) !== null) {
    const n = parseInt(m[2], 10);
    if (seen[n]) continue;
    seen[n] = true;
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
  if (event === "issues") changed = onIssue(e.app, p);
  else if (event === "issue_comment") changed = onComment(e.app, p);
  else if (event === "release") changed = onRelease(e.app, p);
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

/** Every few minutes: approved reports GitHub didn't take the first time. */
function retry(app) {
  if (!token()) return;
  const waiting = app.findRecordsByFilter("bug_reports", "state = 'approved' && issue = 0", "created", 10, 0);
  for (const record of waiting) publish(app, record.id);
}

/** Daily: reports whose issue closed (or that I turned down) 30 days ago or more leave the server. */
function cleanup(app) {
  const cut = dbTime(Date.now() - KEEP_DAYS * DAY);
  const old = app.findRecordsByFilter("bug_reports", "closed != '' && closed < {:cut}", "closed", 500, 0, { cut: cut });
  for (const record of old) app.delete(record);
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
    .map((r) => r.getInt("issue"));
}

function blankIssues(app, numbers) {
  for (const n of numbers) blankIssue(app, n);
}

module.exports = {
  ISSUE_PREFIX,
  create, list, view, remove, known, openList, webhook, prepareUpdate, afterUpdate, retry, cleanup, issuesOf,
  blankIssues, issueBody, labelsOf, reportJSON, publish, iso, imageType,
};

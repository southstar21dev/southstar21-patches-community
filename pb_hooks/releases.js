// SPDX-License-Identifier: AGPL-3.0-or-later
// The patches' releases on GitHub: which one is newest, what each changed for an app, and which
// issues it names. Everything here is public on GitHub already; it is looked up at most every 10
// minutes, and GitHub's webhook makes the next look a new one.
//
// GET /api/community/status?app=A   the newest stable and pre-release, the app versions the stable
//                                   one is made for, what the last releases changed in that app, and
//                                   my health messages for it. The app name is all a request says:
//                                   whether someone is up to date is worked out on their phone.

const LOOK_KEEP = 10 * 60 * 1000;
/** After GitHub didn't answer, this long without asking again: a request never waits twice. */
const FAILED_KEEP = 60 * 1000;
/** Seconds GitHub gets: someone is waiting for the answer. */
const PATIENCE = 8;
/** Stable releases an app is told about, next to the pre-releases after the newest of them. */
const TOLD = 8;
const MAX_NOTE = 240;
const SECTIONS = [[/bug fix/i, "fix"], [/new feature/i, "feature"], [/app support/i, "support"], [/improvement/i, "better"]];
/** The apps by package, as the list of patches names them. */
const PACKAGES = {
  "com.instagram.android": "instagram",
  "com.google.android.apps.youtube.music": "youtubemusic",
  "com.reddit.frontpage": "reddit",
  "com.twitter.android": "x",
  "com.google.android.youtube": "youtube",
  "com.pinterest": "pinterest",
  "com.android.chrome": "chrome",
};

function text(v) {
  return v === undefined || v === null ? "" : String(v);
}

/** "v1.10.0-dev.2" as numbers that compare; null for anything else. A release comes after its pre-releases. */
function parse(version) {
  const m = text(version).trim().match(/^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-[a-z]+\.(\d{1,6}))?$/i);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? Infinity : Number(m[4])] : null;
}

/** Below, at or above 0 as [a] is older than, the same as or newer than [b]; null when one isn't a version. */
function compare(a, b) {
  const x = parse(a), y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

function older(a, b) {
  const c = compare(a, b);
  return c !== null && c < 0;
}

/** The issues a text names: "#244", but not "other/repo#244" or a link's "issues/244#...". */
function named(body) {
  const out = [];
  const re = /(^|[^\w&/#])#(\d{1,7})\b/g;
  let m;
  while ((m = re.exec(text(body))) !== null) {
    const n = parseInt(m[2], 10);
    if (out.indexOf(n) < 0) out.push(n);
  }
  return out;
}

/** The apps by name, longest first: "YouTube Music - Player" isn't YouTube's. */
function appNames() {
  const names = require(`${__hooks}/bugs.js`).APPS;
  return Object.keys(names).map((id) => [id, names[id]]).sort((a, b) => b[1].length - a[1].length);
}

/**
 * A release's notes, line by line: {app, part, kind, text, issues}. Lines start with a scope that
 * names the app ("Instagram - Liquid Glass"); one that names none is about all of them (app "").
 */
function notes(body) {
  const names = appNames();
  const out = [];
  let kind = "fix";
  for (const raw of text(body).split(/\r?\n/)) {
    const head = raw.match(/^#{2,4}\s+(.*)$/);
    if (head) {
      const found = SECTIONS.find((s) => s[0].test(head[1]));
      if (found) kind = found[1];
      continue;
    }
    const line = raw.match(/^[*-]\s+(.*)$/);
    if (!line) continue;
    let words = line[1];
    let app = "", part = "";
    const scope = words.match(/^\*\*(.+?):\*\*\s*(.*)$/);
    if (scope) {
      words = scope[2];
      const of = names.find((n) => scope[1] === n[1] || scope[1].indexOf(n[1] + " - ") === 0);
      if (of) app = of[0];
      part = of ? scope[1].substring(of[1].length + 3) : scope[1];
    }
    const issues = named(words);
    words = words
      // ", refs #1, refs #2" and the commit, at the end.
      .replace(/,?\s*\b(refs|closes|fixes)\s+\[?#\d+.*$/i, "")
      .replace(/\s*\(\[[0-9a-f]{7,40}\]\([^)]*\)\)/g, "")
      .replace(/\s*\(\[#\d+\]\([^)]*\)\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\*\*|`/g, "")
      .replace(/\s+/g, " ").trim();
    if (!words) continue;
    if (words.length > MAX_NOTE) words = words.substring(0, MAX_NOTE - 1).trim() + "…";
    out.push({ app: app, part: part, kind: kind, text: words, issues: issues });
  }
  return out;
}

/** A release as the look keeps it, or null for a draft or a tag that isn't a version. */
function kept(release) {
  const tag = text(release && release.tag_name).trim();
  const numbers = parse(tag);
  if (!numbers || release.draft) return null;
  return {
    version: tag,
    pre: !!release.prerelease || numbers[3] !== Infinity,
    date: text(release.published_at || release.created_at).replace(/\.\d+Z$/, "Z"),
    url: text(release.html_url),
    notes: notes(release.body),
    issues: named(release.body),
  };
}

function storeKey(what) {
  return "releases:" + what;
}

function keptLook(app) {
  try {
    return JSON.parse(app.store().get(storeKey("look")) || "null");
  } catch (_) {
    return null;
  }
}

function sorted(list) {
  return list.sort((a, b) => compare(b.version, a.version));
}

/** The app versions the patches of [tag] are made for, by app: read from the list in the repo. */
function supported(tag) {
  const bugs = require(`${__hooks}/bugs.js`);
  const res = bugs.github("GET", bugs.repoPath() + "/contents/patches-list.json?ref=" + encodeURIComponent(tag),
    undefined, PATIENCE, "application/vnd.github.raw+json");
  if (!bugs.ok(res) || !res.json) throw new Error("GitHub answered " + res.statusCode);
  const out = {};
  const list = JSON.parse(JSON.stringify(res.json)).patches || [];
  for (const patch of list) {
    for (const p of patch.compatiblePackages || []) {
      const app = PACKAGES[p.packageName];
      if (!app) continue;
      const versions = out[app] = out[app] || [];
      for (const t of p.targets || []) if (t.version && versions.indexOf(t.version) < 0) versions.push(t.version);
    }
  }
  return out;
}

/**
 * The releases, newest first, with the newest stable and pre-release: {at, releases, stable, newest,
 * supported}. What was looked up before when GitHub doesn't answer, null when it never has.
 */
function look(app) {
  const before = keptLook(app);
  const now = Date.now();
  if (before && now - before.at < LOOK_KEEP) return before;
  if (now - (app.store().get(storeKey("failed")) || 0) < FAILED_KEEP) return before;
  try {
    const bugs = require(`${__hooks}/bugs.js`);
    const res = bugs.github("GET", bugs.repoPath() + "/releases?per_page=100", undefined, PATIENCE);
    if (!bugs.ok(res) || !res.json) throw new Error("GitHub answered " + res.statusCode);
    const list = JSON.parse(JSON.stringify(res.json)).map(kept).filter((r) => !!r);
    // One GitHub just told us about, which its own list doesn't have yet.
    const told = JSON.parse(app.store().get(storeKey("told")) || "null");
    if (told && now - told.at < LOOK_KEEP && !list.some((r) => r.version === told.release.version)) list.push(told.release);
    sorted(list);
    const stable = list.find((r) => !r.pre);
    const made = { at: now, releases: list, stable: stable ? stable.version : "", newest: list.length ? list[0].version : "" };
    // Null while it isn't known, which isn't the same as an app not being in it.
    made.supported = before && before.stable === made.stable ? before.supported : null;
    if (stable && !made.supported) {
      try {
        made.supported = supported(stable.version);
      } catch (err) {
        app.logger().warn("The supported app versions couldn't be read", "error", String(err));
      }
    }
    app.store().set(storeKey("look"), JSON.stringify(made));
    return made;
  } catch (err) {
    app.store().set(storeKey("failed"), now);
    app.logger().warn("The releases couldn't be looked up", "error", String(err));
    return before;
  }
}

/** GitHub said something about a release: the next look is a new one, with a published one in it. */
function changed(app, action, release) {
  const store = app.store();
  store.remove(storeKey("failed"));
  const before = keptLook(app);
  if (before) {
    before.at = 0;
    store.set(storeKey("look"), JSON.stringify(before));
  }
  const entry = action === "published" ? kept(JSON.parse(JSON.stringify(release))) : null;
  if (entry) store.set(storeKey("told"), JSON.stringify({ at: Date.now(), release: entry }));
  else store.remove(storeKey("told"));
}

/** The newest stable release, or "" when it isn't known: then nothing is refused for its version. */
function newestStable(app) {
  const now = look(app);
  return now ? now.stable : "";
}

/**
 * The release each issue was fixed in: {"244": {first, stable}}. The newest mention counts, since a
 * bug that came back is named again: "first" is the first release of that round, "stable" the stable
 * one it came to everybody with, "" while it hasn't.
 */
function fixes(app) {
  const now = look(app);
  const out = {};
  if (!now) return out;
  // Oldest first. A stable release repeats what its pre-releases said.
  for (const r of now.releases.slice().reverse()) {
    for (const n of r.issues) {
      const was = out[n];
      if (!r.pre) out[n] = { first: was && !was.stable ? was.first : r.version, stable: r.version };
      else if (!was || was.stable) out[n] = { first: r.version, stable: "" };
    }
  }
  return out;
}

/** How to get the newest patches, as every message here says it. */
const HOW = "Open Morphe Manager, let it get the newest patches, patch the app again and install it over the old one. Your settings stay.";

/** Why a report from [version] isn't taken, or "" when it is (an unknown version is, too). */
function outdated(app, version) {
  if (!parse(version)) return "";
  const stable = newestStable(app);
  if (!stable || !older(version, stable)) return "";
  const v = (s) => "v" + s.replace(/^v/i, "");
  return `You have patches ${v(text(version).trim())} and ${v(stable)} is out, so this may be fixed already. ` +
    `${HOW} Still there after that? Send this report again.`;
}

/** GET /api/community/status?app=A */
function status(e) {
  const asked = text(e.request.url.query().get("app")) || "instagram";
  if (!appNames().some((n) => n[0] === asked)) {
    throw new BadRequestError("This server doesn't know that app. Update the app and try again.");
  }
  const now = look(e.app);
  // A stable release repeats what its pre-releases said, so theirs are left out once it's there.
  let stables = 0;
  const told = (now ? now.releases : []).filter((r) => r.pre ? stables === 0 : ++stables <= TOLD);
  e.response.header().set("Cache-Control", "public, max-age=300");
  return e.json(200, {
    app: asked,
    stable: now ? now.stable : "",
    newest: now ? now.newest : "",
    supported: (now && now.supported && now.supported[asked]) || [],
    releases: told.map((r) => ({
      version: r.version,
      pre: r.pre,
      date: r.date,
      notes: r.notes.filter((n) => !n.app || n.app === asked)
        .map((n) => ({ part: n.part, kind: n.kind, text: n.text, issues: n.issues })),
    })),
    health: require(`${__hooks}/health.js`).forApp(e.app, asked),
  });
}

module.exports = { parse, compare, older, named, notes, look, changed, newestStable, fixes, outdated, status, appNames, HOW };

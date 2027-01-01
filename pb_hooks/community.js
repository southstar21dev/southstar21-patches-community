// SPDX-License-Identifier: AGPL-3.0-or-later
// What the hooks in community.pb.js do. PocketBase runs every hook on its own, so each one
// requires this file rather than sharing variables.

const buildcode = require(`${__hooks}/buildcode.js`);

/** Most themes one account can have waiting for review at once. */
const MAX_PENDING = 5;
const AVATARS = 12;

/** The apps with themes, as their names are written for people. */
const APPS = {
  instagram: "Instagram",
  youtubemusic: "YouTube Music",
  reddit: "Reddit",
  x: "X",
  youtube: "YouTube",
  pinterest: "Pinterest",
};
/** A Theme of the Month each: Instagram's, the four with its settings, and YouTube Music's. */
const MONTH_GROUPS = [["instagram"], ["reddit", "x", "youtube", "pinterest"], ["youtubemusic"]];

/**
 * The apps whose themes the request can show (?apps=reddit,x). Released Instagram versions say
 * nothing and can only read Instagram's codes, so that's what nothing means. The themes
 * collection's rules say the same (pb_migrations).
 */
function appsAsked(e) {
  const asked = e.request.url.query().get("apps");
  if (!asked) return ["instagram"];
  return asked.split(",").filter((a) => Object.prototype.hasOwnProperty.call(APPS, a));
}

/** `column IN (...)` for those apps, its values put into `params`. Never true for no apps. */
function inApps(column, apps, params) {
  if (!apps.length) return "0";
  apps.forEach((a, i) => (params["app" + i] = a));
  return `${column} IN (${apps.map((_, i) => `{:app${i}}`).join(", ")})`;
}

/** A name that fits on a line: no line breaks or runs of spaces, at most 40 characters. */
function cleanName(name) {
  const s = String(name || "").replace(/\s+/g, " ").trim();
  return s.length > 40 ? s.substring(0, 40).trim() : s;
}

/** Handles that would pass for me, for the apps or for someone in charge. */
const RESERVED = ["admin", "administrator", "moderator", "mod", "support", "help", "official", "team", "system",
  "instagram", "youtube", "youtubemusic", "reddit", "pinterest", "google", "github", "morphe", "community"];

function reserved(handle) {
  const plain = String(handle || "").toLowerCase().replace(/[._]/g, "").replace(/0/g, "o").replace(/1/g, "l");
  return plain.indexOf("southstar") >= 0 || RESERVED.indexOf(plain) >= 0;
}

/** A new handle someone picks. The apps say "That name is taken" to it. */
function checkHandle(e) {
  const handle = e.record.getString("handle");
  if (e.hasSuperuserAuth() || handle === e.record.original().getString("handle") || !reserved(handle)) return;
  throw new BadRequestError("Failed to update record.", { handle: new ValidationError("validation_not_unique", "That name is taken.") });
}

/** A new account: a handle and an avatar until its owner picks their own. */
function prepareUser(record) {
  if (reserved(record.getString("handle"))) record.set("handle", "");
  if (!record.getString("handle")) {
    record.set("handle", "glass" + $security.randomStringWithAlphabet(6, "abcdefghijkmnpqrstuvwxyz23456789"));
  }
  if (!record.get("avatar")) record.set("avatar", Math.floor(Math.random() * AVATARS));
}

/**
 * A theme someone shares: its code checked and written the one way, its name cleaned, and the
 * rest (creator, review, counts) set here, whatever the request sent.
 */
function prepareTheme(e) {
  const record = e.record;
  let build;
  try {
    build = buildcode.parse(record.getString("code"));
  } catch (err) {
    throw new BadRequestError(err.message);
  }
  const code = buildcode.encode(build.values, build.app);
  const look = buildcode.look(build);
  record.set("code", code);
  // Whose it is follows from the code, never from what the request says.
  record.set("app", build.app);
  record.set("look", look);
  const name = cleanName(record.getString("name"));
  if (!name) throw new BadRequestError("Give your theme a name.");
  record.set("name", name);
  if (e.hasSuperuserAuth()) return;

  record.set("creator", e.auth.id);
  record.set("status", "pending");
  record.set("note", "");
  record.set("month", "");
  for (const key of ["adds", "opens", "rating_sum", "rating_count"]) record.set(key, 0);

  const pending = e.app.countRecords("themes", $dbx.hashExp({ creator: e.auth.id, status: "pending" }));
  if (pending >= MAX_PENDING) {
    throw new BadRequestError(`You have ${MAX_PENDING} themes waiting for review. Share more once they're checked.`);
  }
  let same = null;
  try {
    same = e.app.findFirstRecordByFilter("themes", "code = {:c} || look = {:l}", { c: code, l: look });
  } catch (_) {
    // Not shared yet.
  }
  if (same) throw new BadRequestError("This build is already in Community.");
}

/** A code changed in the dashboard takes its app and look with it. */
function prepareThemeUpdate(record) {
  if (record.original().getString("code") === record.getString("code")) return;
  try {
    const build = buildcode.parse(record.getString("code"));
    record.set("app", build.app);
    record.set("look", buildcode.look(build));
  } catch (_) {
    // Not a code: the dashboard's own checks say so.
  }
}

/** A theme's rating totals, counted again after a rating changes. */
function recountRatings(app, themeId) {
  app.db().newQuery(
    "UPDATE themes SET " +
    "rating_count = (SELECT COUNT(*) FROM ratings WHERE theme = {:t}), " +
    "rating_sum = (SELECT COALESCE(SUM(stars), 0) FROM ratings WHERE theme = {:t}) " +
    "WHERE id = {:t}",
  ).bind({ t: themeId }).execute();
}

/** An approved theme by id, or a 404. */
function approvedTheme(app, id) {
  let theme = null;
  try {
    theme = app.findRecordById("themes", id);
  } catch (_) {
    // Missing.
  }
  if (!theme || theme.getString("status") !== "approved") {
    throw new NotFoundError("That theme isn't in Community.");
  }
  return theme;
}

/**
 * POST /api/community/themes/{id}/add with {"install": "<the install's random id>"}: counts the
 * add once per install. Only a hash of the id is kept, with no account and no address.
 */
function addTheme(e) {
  const id = e.request.pathValue("id");
  const install = String(e.requestInfo().body.install || "");
  checkInstall(install);
  approvedTheme(e.app, id);
  const installs = require(`${__hooks}/installs.js`);
  const hash = installs.hash(install, "adds");
  let seen = null;
  try {
    seen = e.app.findFirstRecordByFilter("adds", "theme = {:t} && install = {:i}", { t: id, i: hash });
  } catch (_) {
    // A first add from this install.
  }
  let added = false;
  if (!seen) {
    const record = new Record(e.app.findCollectionByNameOrId("adds"));
    record.set("theme", id);
    installs.put(record, install, "adds");
    try {
      e.app.save(record);
      added = true;
    } catch (_) {
      // Added at the same moment by a second request from the install.
    }
    if (added) {
      e.app.db().newQuery("UPDATE themes SET adds = adds + 1 WHERE id = {:t}").bind({ t: id }).execute();
    }
  }
  return e.json(200, { added: added, adds: e.app.findRecordById("themes", id).getInt("adds") });
}

function checkInstall(install) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(install)) throw new BadRequestError("Missing or malformed install id.");
}

/** When a period starts, as PocketBase writes dates: the week (7 days) or the month (UTC). */
function periodStart(period, now) {
  const pad = (n) => (n < 10 ? "0" : "") + n;
  const day = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} 00:00:00.000Z`;
  if (period === "week") return day(new Date(now.getTime() - 7 * 24 * 3600 * 1000));
  if (period === "month") return day(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)));
  return "";
}

/**
 * GET /api/community/top?period=week|month|all&limit=50&apps=A,B: approved themes of those apps
 * ranked by the adds in the period (all: every add), with their creators, for Trending and the
 * leaderboards. With ?apps= it also says "kinds", "apps" and "themes".
 */
function top(e) {
  const query = e.request.url.query();
  const period = ["week", "month", "all"].indexOf(query.get("period")) >= 0 ? query.get("period") : "month";
  let limit = parseInt(query.get("limit") || "50", 10);
  if (!(limit > 0)) limit = 50;
  limit = Math.min(limit, 100);
  const since = periodStart(period, new Date());
  const params = { since: since, limit: limit };
  const wanted = inApps("t.app", appsAsked(e), params);
  const rows = arrayOf(new DynamicModel({
    id: "", app: "", name: "", code: "", creator: "", handle: "", avatar: 0, adds: 0, period_adds: 0,
    rating_sum: 0, rating_count: 0, month: "", created: "",
  }));
  e.app.db().newQuery(
    "SELECT t.id AS id, t.app AS app, t.name AS name, t.code AS code, t.creator AS creator, u.handle AS handle, " +
    "u.avatar AS avatar, t.adds AS adds, t.rating_sum AS rating_sum, t.rating_count AS rating_count, " +
    "t.month AS month, t.created AS created, " +
    (since
      ? "(SELECT COUNT(*) FROM adds a WHERE a.theme = t.id AND a.created >= {:since}) AS period_adds "
      : "t.adds AS period_adds ") +
    "FROM themes t JOIN users u ON u.id = t.creator WHERE t.status = 'approved' AND " + wanted + " " +
    "ORDER BY period_adds DESC, t.adds DESC, t.created ASC LIMIT {:limit}",
  ).bind(params).all(rows);
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = JSON.parse(JSON.stringify(rows[i]));
    r.rank = i + 1;
    out.push(r);
  }
  const answer = { period: period, items: out };
  // A request naming its apps is told what the server takes, as the open issues answer does,
  // here too so it doesn't hang on GitHub.
  if (query.get("apps")) Object.assign(answer, require(`${__hooks}/bugs.js`).takes());
  return e.json(200, answer);
}

/** POST /api/community/themes/{id}/report with {"install", "reason"}: once per install and theme. */
function report(e) {
  const id = e.request.pathValue("id");
  const body = e.requestInfo().body;
  const install = String(body.install || "");
  checkInstall(install);
  approvedTheme(e.app, id);
  const reason = String(body.reason || "").replace(/\s+/g, " ").trim().substring(0, 300);
  const installs = require(`${__hooks}/installs.js`);
  const hash = installs.hash(install, "reports");
  let seen = null;
  try {
    seen = e.app.findFirstRecordByFilter("reports", "theme = {:t} && install = {:i}", { t: id, i: hash });
  } catch (_) {
    // A first report from this install.
  }
  if (!seen) {
    const record = new Record(e.app.findCollectionByNameOrId("reports"));
    record.set("theme", id);
    installs.put(record, install, "reports");
    record.set("reason", reason);
    try {
      e.app.save(record);
    } catch (_) {
      // Sent twice at once.
    }
  }
  return e.json(200, { reported: true });
}

/**
 * On the 1st: last month's most added theme becomes Theme of the Month, one for each group of
 * apps, unless I picked one by hand already.
 */
function pickThemeOfTheMonth(app) {
  for (const group of MONTH_GROUPS) pickForGroup(app, group);
}

function pickForGroup(app, group) {
  const now = new Date();
  const pad = (n) => (n < 10 ? "0" : "") + n;
  const month = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}`;
  const picked = { month: month };
  const theirs = inApps("app", group, picked);
  const already = arrayOf(new DynamicModel({ id: "" }));
  app.db().newQuery("SELECT id FROM themes WHERE month = {:month} AND " + theirs + " LIMIT 1").bind(picked).all(already);
  if (already.length) return;
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const from = `${last.getUTCFullYear()}-${pad(last.getUTCMonth() + 1)}-01 00:00:00.000Z`;
  const to = `${month}-01 00:00:00.000Z`;
  const rows = arrayOf(new DynamicModel({ id: "", n: 0 }));
  const params = { from: from, to: to };
  const wanted = inApps("t.app", group, params);
  app.db().newQuery(
    "SELECT t.id AS id, (SELECT COUNT(*) FROM adds a WHERE a.theme = t.id AND a.created >= {:from} " +
    "AND a.created < {:to}) AS n FROM themes t WHERE t.status = 'approved' AND t.month = '' " +
    "AND " + wanted + " ORDER BY n DESC, t.adds DESC LIMIT 1",
  ).bind(params).all(rows);
  if (rows.length === 0 || rows[0].n === 0) return;
  app.db().newQuery("UPDATE themes SET month = {:m} WHERE id = {:id}").bind({ m: month, id: rows[0].id }).execute();
}

/**
 * GET /api/community/creators?apps=A,B: the 50 creators whose approved themes were added most.
 * With ?apps= the counts are over every app; without it, Instagram's themes only, as before.
 */
function creators(e) {
  const counted = e.request.url.query().get("apps") ? "" : "AND t.app = 'instagram' ";
  const rows = arrayOf(new DynamicModel({ id: "", handle: "", avatar: 0, adds: 0, themes: 0 }));
  e.app.db().newQuery(
    "SELECT u.id AS id, u.handle AS handle, u.avatar AS avatar, " +
    "SUM(t.adds) AS adds, COUNT(t.id) AS themes " +
    "FROM themes t JOIN users u ON u.id = t.creator " +
    "WHERE t.status = 'approved' " + counted + "GROUP BY u.id ORDER BY adds DESC, themes DESC LIMIT 50",
  ).all(rows);
  return e.json(200, rows);
}

const TINTS = [null, 0x0a84ff, 0xbf5af2, 0xff375f, 0xff9f0a, 0x30d158, 0x40c8e0, 0xffffff];

function rgb(color) {
  return { r: (color >> 16) & 0xff, g: (color >> 8) & 0xff, b: color & 0xff };
}

function round(x, places) {
  const k = Math.pow(10, places);
  return Math.round(x * k) / k;
}

/**
 * The bar as CSS numbers, from a build's values: a sketch of the glass in dark mode at
 * `width` pixels for a 390 dp wide phone. The app shows the real thing.
 */
function preview(build, width) {
  // YouTube Music's glass has no rim, glare or tint settings, and calls the blur "blur".
  const values = Object.assign({ rim: 100, glare: 30, tint: 0 }, build);
  if (values.blur !== undefined) values.blur_radius = values.blur;
  const s = width / 390;
  let tint = null;
  if (values.tint === 8) tint = values.tint_custom !== undefined ? values.tint_custom : 0x5e5ce6;
  else if (values.tint > 0 && values.tint < TINTS.length) tint = TINTS[values.tint];
  // iOS Instagram's near black, with the tint mixed in as the app does in dark mode.
  const base = { r: 12, g: 14, b: 17 };
  const mix = tint === null ? base : (() => {
    const t = rgb(tint);
    return {
      r: Math.round(base.r + (t.r - base.r) * 0.32),
      g: Math.round(base.g + (t.g - base.g) * 0.32),
      b: Math.round(base.b + (t.b - base.b) * 0.32),
    };
  })();
  const height = values.height * s;
  return {
    left: round(values.side_margin * s, 1),
    bottom: round(values.bottom_gap * s + 14, 1),
    height: round(height, 1),
    radius: round((values.roundness / 100) * (height / 2), 1),
    r: mix.r,
    g: mix.g,
    b: mix.b,
    alpha: round(values.opacity / 100, 2),
    blur: round(values.blur_radius * s, 1),
    saturate: Math.round(values.vibrancy),
    rim: round(0.22 * (values.rim / 100), 3),
    glare: round(0.3 * (values.glare / 100), 3),
    shadow: round(0.6 * (values.shadow / 100), 3),
    inset: round(values.tab_inset * s, 1),
    pill: round(Math.min(0.36, 0.12 * (values.selection_shade / 100)), 3),
    pillInset: round(values.selection_inset * s, 1),
  };
}

/** The page for a theme or a link that isn't there. */
function missing(e) {
  e.response.header().set("Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  return e.html(404, $template.loadFiles(`${__hooks}/views/missing.html`).render({}));
}

const BOTS = /bot|crawl|spider|preview|facebookexternalhit|whatsapp|telegram|slack|discord|twitter|embed/i;

/** GET /t/{id}: the page a shared link opens, with the theme and a way into the app. */
function themePage(e) {
  const id = e.request.pathValue("id");
  let theme;
  try {
    theme = approvedTheme(e.app, id);
  } catch (_) {
    return missing(e);
  }
  // Link previews in chats fetch the page too: those aren't opens.
  if (!BOTS.test(e.request.header.get("User-Agent"))) {
    e.app.db().newQuery("UPDATE themes SET opens = opens + 1 WHERE id = {:t}").bind({ t: id }).execute();
  }
  return themeHTML(e, theme, false);
}

/** The page with a policy that runs only its own script. */
function themeHTML(e, theme, review) {
  const nonce = $security.randomString(24);
  e.response.header().set("Content-Security-Policy",
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
  return e.html(200, renderTheme(e.app, theme, review, nonce));
}

/** A theme's page: its public one, or the one it has while waiting for review ([review]). */
function renderTheme(app, theme, review, nonce) {
  let creator = null;
  try {
    creator = app.findRecordById("users", theme.getString("creator"));
  } catch (_) {
    // Gone with its account: the theme would be gone too.
  }
  const id = theme.id;
  const code = theme.getString("code");
  const of = theme.getString("app") || "instagram";
  const base = (app.settings().meta.appURL || "").replace(/\/+$/, "");
  return $template.loadFiles(`${__hooks}/views/theme.html`).render({
    name: theme.getString("name"),
    handle: creator ? creator.getString("handle") : "",
    // The avatar's color, until the page draws the app's avatars.
    hue: (creator ? creator.getInt("avatar") : 0) * 30,
    code: code,
    nonce: nonce,
    adds: review ? "Waiting for review" : theme.getInt("adds") === 1 ? "1 add" : theme.getInt("adds") + " adds",
    url: base + "/t/" + id,
    review: review,
    bar: preview(buildcode.decode(code), 340),
    // For the page's script: the link into the app is built there, as html/template
    // refuses intent:// in an href.
    // Instagram's link is as released. The others have a scheme each that only our patch in that
    // app registers, and no package: a copy of the app can have another name.
    app: {
      id: id,
      code: code,
      page: base + "/t/" + id,
      scheme: of === "instagram" ? "southstar21" : "southstar21-" + of,
      package: of === "instagram" ? "com.instagram.android" : "",
    },
    appName: APPS[of],
    patch: of === "instagram" ? "Community themes" : "Community",
  });
}

module.exports = {
  APPS, missing, prepareUser, prepareTheme, prepareThemeUpdate, recountRatings, addTheme, creators, themePage, themeHTML, preview, top, report,
  pickThemeOfTheMonth, checkInstall, checkHandle,
};

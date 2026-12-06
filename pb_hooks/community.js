// SPDX-License-Identifier: AGPL-3.0-or-later
// What the hooks in community.pb.js do. PocketBase runs every hook on its own, so each one
// requires this file rather than sharing variables.

const buildcode = require(`${__hooks}/buildcode.js`);

/** Most themes one account can have waiting for review at once. */
const MAX_PENDING = 5;
const AVATARS = 12;

/** A name that fits on a line: no line breaks or runs of spaces, at most 40 characters. */
function cleanName(name) {
  const s = String(name || "").replace(/\s+/g, " ").trim();
  return s.length > 40 ? s.substring(0, 40).trim() : s;
}

/** A new account: a handle and an avatar until its owner picks their own. */
function prepareUser(record) {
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
  let code;
  try {
    code = buildcode.canonical(record.getString("code"));
  } catch (err) {
    throw new BadRequestError(err.message);
  }
  record.set("code", code);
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
    same = e.app.findFirstRecordByData("themes", "code", code);
  } catch (_) {
    // Not shared yet.
  }
  if (same) throw new BadRequestError("This build is already in Community.");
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
  const hash = installHash(install);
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
    record.set("install", hash);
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

/** The install's id as kept: a hash, so the id itself is never stored. */
function installHash(install) {
  return $security.sha256("southstar21-install:" + install);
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
 * GET /api/community/top?period=week|month|all&limit=50: approved themes ranked by the adds in
 * the period (all: every add), with their creators, for Trending and the leaderboards.
 */
function top(e) {
  const query = e.request.url.query();
  const period = ["week", "month", "all"].indexOf(query.get("period")) >= 0 ? query.get("period") : "month";
  let limit = parseInt(query.get("limit") || "50", 10);
  if (!(limit > 0)) limit = 50;
  limit = Math.min(limit, 100);
  const since = periodStart(period, new Date());
  const rows = arrayOf(new DynamicModel({
    id: "", name: "", code: "", creator: "", handle: "", avatar: 0, adds: 0, period_adds: 0,
    rating_sum: 0, rating_count: 0, month: "", created: "",
  }));
  e.app.db().newQuery(
    "SELECT t.id AS id, t.name AS name, t.code AS code, t.creator AS creator, u.handle AS handle, " +
    "u.avatar AS avatar, t.adds AS adds, t.rating_sum AS rating_sum, t.rating_count AS rating_count, " +
    "t.month AS month, t.created AS created, " +
    (since
      ? "(SELECT COUNT(*) FROM adds a WHERE a.theme = t.id AND a.created >= {:since}) AS period_adds "
      : "t.adds AS period_adds ") +
    "FROM themes t JOIN users u ON u.id = t.creator WHERE t.status = 'approved' " +
    "ORDER BY period_adds DESC, t.adds DESC, t.created ASC LIMIT {:limit}",
  ).bind({ since: since, limit: limit }).all(rows);
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = JSON.parse(JSON.stringify(rows[i]));
    r.rank = i + 1;
    out.push(r);
  }
  return e.json(200, { period: period, items: out });
}

/** POST /api/community/themes/{id}/report with {"install", "reason"}: once per install and theme. */
function report(e) {
  const id = e.request.pathValue("id");
  const body = e.requestInfo().body;
  const install = String(body.install || "");
  checkInstall(install);
  approvedTheme(e.app, id);
  const reason = String(body.reason || "").replace(/\s+/g, " ").trim().substring(0, 300);
  const hash = installHash(install);
  let seen = null;
  try {
    seen = e.app.findFirstRecordByFilter("reports", "theme = {:t} && install = {:i}", { t: id, i: hash });
  } catch (_) {
    // A first report from this install.
  }
  if (!seen) {
    const record = new Record(e.app.findCollectionByNameOrId("reports"));
    record.set("theme", id);
    record.set("install", hash);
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
 * On the 1st: last month's most added theme becomes Theme of the Month, unless I picked one
 * by hand already.
 */
function pickThemeOfTheMonth(app) {
  const now = new Date();
  const pad = (n) => (n < 10 ? "0" : "") + n;
  const month = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}`;
  try {
    app.findFirstRecordByData("themes", "month", month);
    return;
  } catch (_) {
    // None yet.
  }
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const from = `${last.getUTCFullYear()}-${pad(last.getUTCMonth() + 1)}-01 00:00:00.000Z`;
  const to = `${month}-01 00:00:00.000Z`;
  const rows = arrayOf(new DynamicModel({ id: "", n: 0 }));
  app.db().newQuery(
    "SELECT t.id AS id, (SELECT COUNT(*) FROM adds a WHERE a.theme = t.id AND a.created >= {:from} " +
    "AND a.created < {:to}) AS n FROM themes t WHERE t.status = 'approved' AND t.month = '' " +
    "ORDER BY n DESC, t.adds DESC LIMIT 1",
  ).bind({ from: from, to: to }).all(rows);
  if (rows.length === 0 || rows[0].n === 0) return;
  app.db().newQuery("UPDATE themes SET month = {:m} WHERE id = {:id}").bind({ m: month, id: rows[0].id }).execute();
}

/** GET /api/community/creators: the 50 creators whose approved themes were added most. */
function creators(e) {
  const rows = arrayOf(new DynamicModel({ id: "", handle: "", avatar: 0, adds: 0, themes: 0 }));
  e.app.db().newQuery(
    "SELECT u.id AS id, u.handle AS handle, u.avatar AS avatar, " +
    "SUM(t.adds) AS adds, COUNT(t.id) AS themes " +
    "FROM themes t JOIN users u ON u.id = t.creator " +
    "WHERE t.status = 'approved' GROUP BY u.id ORDER BY adds DESC, themes DESC LIMIT 50",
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
function preview(values, width) {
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

const BOTS = /bot|crawl|spider|preview|facebookexternalhit|whatsapp|telegram|slack|discord|twitter|embed/i;

/** GET /t/{id}: the page a shared link opens, with the theme and a way into the app. */
function themePage(e) {
  const id = e.request.pathValue("id");
  let theme;
  try {
    theme = approvedTheme(e.app, id);
  } catch (_) {
    const html = $template.loadFiles(`${__hooks}/views/missing.html`).render({});
    return e.html(404, html);
  }
  // Link previews in chats fetch the page too: those aren't opens.
  if (!BOTS.test(e.request.header.get("User-Agent"))) {
    e.app.db().newQuery("UPDATE themes SET opens = opens + 1 WHERE id = {:t}").bind({ t: id }).execute();
  }
  return e.html(200, renderTheme(e.app, theme, false));
}

/** A theme's page: its public one, or the one it has while waiting for review ([review]). */
function renderTheme(app, theme, review) {
  let creator = null;
  try {
    creator = app.findRecordById("users", theme.getString("creator"));
  } catch (_) {
    // Gone with its account: the theme would be gone too.
  }
  const id = theme.id;
  const code = theme.getString("code");
  const base = (app.settings().meta.appURL || "").replace(/\/+$/, "");
  return $template.loadFiles(`${__hooks}/views/theme.html`).render({
    name: theme.getString("name"),
    handle: creator ? creator.getString("handle") : "",
    // The avatar's color, until the page draws the app's avatars.
    hue: (creator ? creator.getInt("avatar") : 0) * 30,
    code: code,
    adds: review ? "Waiting for review" : theme.getInt("adds") === 1 ? "1 add" : theme.getInt("adds") + " adds",
    url: base + "/t/" + id,
    review: review,
    bar: preview(buildcode.decode(code), 340),
    // For the page's script: the link into the app is built there, as html/template
    // refuses intent:// in an href.
    app: { id: id, code: code, page: base + "/t/" + id },
  });
}

module.exports = {
  prepareUser, prepareTheme, recountRatings, addTheme, creators, themePage, renderTheme, preview, top, report,
  pickThemeOfTheMonth, installHash, checkInstall,
};

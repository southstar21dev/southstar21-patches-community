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
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(install)) throw new BadRequestError("Missing or malformed install id.");
  approvedTheme(e.app, id);
  const hash = $security.sha256("southstar21-install:" + install);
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
  let creator = null;
  try {
    creator = e.app.findRecordById("users", theme.getString("creator"));
  } catch (_) {
    // Gone with its account: the theme would be gone too.
  }
  const code = theme.getString("code");
  const base = (e.app.settings().meta.appURL || "").replace(/\/+$/, "");
  const html = $template.loadFiles(`${__hooks}/views/theme.html`).render({
    name: theme.getString("name"),
    handle: creator ? creator.getString("handle") : "",
    // The avatar's color, until the page draws the app's avatars.
    hue: (creator ? creator.getInt("avatar") : 0) * 30,
    code: code,
    adds: theme.getInt("adds") === 1 ? "1 add" : theme.getInt("adds") + " adds",
    url: base + "/t/" + id,
    bar: preview(buildcode.decode(code), 340),
    // For the page's script: the link into the app is built there, as html/template
    // refuses intent:// in an href.
    app: { id: id, code: code, page: base + "/t/" + id },
  });
  return e.html(200, html);
}

module.exports = { prepareUser, prepareTheme, recountRatings, addTheme, creators, themePage, preview };

// SPDX-License-Identifier: AGPL-3.0-or-later
// Health status: my notes on a patch or one of its parts, shown in the app's Health page and
// next to the patch. Only messages: nothing in the app is switched off by one. The collection is
// in pb_migrations/1765400000_health_status.js.
//
// GET    /api/community/health                 Instagram's messages switched on, for anyone. The app
//                                              sends nothing with it and picks the ones for its
//                                              Instagram build itself (min_build, max_build).
//                                              Every app's come with its status: see releases.js.
//
// From my tracker app, with the review key (X-Review-Key, see review.js):
//
// GET    /api/community/review/health          every message, on or off, and the parts to pick
//                                              from, grouped by patch
// POST   /api/community/review/health          a new message: {"patch", "part", "level",
//                                              "message", "min_build", "max_build", "active",
//                                              "app"}: Instagram when it names none
// POST   /api/community/review/health/{id}     changes to one: only the fields sent change
// DELETE /api/community/review/health/{id}     deletes one

const LEVELS = ["info", "known_issue", "fixing", "fixed"];
const MAX_PATCH = 60;
const MAX_PART = 80;
const MAX_MESSAGE = 300;

/**
 * The parts the app's Health registry knows, by the patch's title in the menu: the names its
 * Health.feature(...) calls use. Keep it in step with the app; a message can still name a part
 * that isn't here, and it's listed with the rest.
 */
const FEATURES = [
  { patch: "Navigation bar", parts: ["Floating bar", "Fill under sheets", "Refraction", "Glass selection"] },
  { patch: "Liquid Glass", parts: ["Header glass", "Reels glass", "Frosted screen edges", "Glass chats"] },
  { patch: "Navigation buttons", parts: ["Hiding tabs", "Activity"] },
  { patch: "Hide ads", parts: ["Sponsored posts", "Ad units in the feed", "Group chat button"] },
  { patch: "Disable Reels", parts: ["Home feed", "Explore", "Stop scrolling", "Block Reels player"] },
  { patch: "Conscious gate", parts: ["Gate", "Time count"] },
  { patch: "View profile picture", parts: ["Profile picture button", "Opening the picture"] },
  { patch: "Mascot", parts: ["Mascot"] },
  {
    patch: "Look",
    parts: ["Font", "Text size", "Spacing", "Home header", "Large stories", "Rounded posts and cards",
      "Rounded profile pictures", "Button shapes", "Glow on posts", "Glow on Reels", "Glow following videos",
      "Glow in chats", "Repost icon"],
  },
];

function text(v) {
  return v === undefined || v === null ? "" : String(v);
}

/** One line: no line breaks or runs of spaces. */
function line(v) {
  return text(v).replace(/\s+/g, " ").trim();
}

/** A time as the apps read it: 2026-12-04T10:00:00Z. */
function iso(dt) {
  if (!dt || dt.isZero()) return "";
  return dt.string().replace(" ", "T").replace(/\.\d+Z$/, "Z");
}

/** A message as both the app and the tracker read it. */
function item(r) {
  return {
    id: r.id,
    app: r.getString("app") || "instagram",
    patch: r.getString("patch"),
    part: r.getString("part"),
    level: r.getString("level"),
    message: r.getString("message"),
    min_build: r.getInt("min_build"),
    max_build: r.getInt("max_build"),
    active: r.getBool("active"),
    updated: iso(r.getDateTime("updated")),
  };
}

function all(app, filter) {
  return app.findRecordsByFilter("health_status", filter || "id != ''", "patch,part,-updated", 500, 0);
}

/** An app's messages that are switched on, by patch and part. */
function forApp(app, of) {
  return all(app, "active = true").map(item).filter((i) => i.app === of).map((i) => {
    delete i.active;
    delete i.app;
    return i;
  });
}

/** GET /api/community/health: what Instagram's menu asked for before the others had any. */
function list(e) {
  const items = forApp(e.app, "instagram");
  // Short enough that a message switched off is gone from phones soon.
  e.response.header().set("Cache-Control", "public, max-age=300");
  return e.json(200, { items: items });
}

/** The parts to pick from: the registry's, then any a message names that it doesn't. */
function features(items) {
  const out = FEATURES.map((f) => ({ patch: f.patch, parts: f.parts.slice() }));
  for (const i of items) {
    let group = out.find((f) => f.patch === i.patch);
    if (!group) {
      group = { patch: i.patch, parts: [] };
      out.push(group);
    }
    if (i.part && group.parts.indexOf(i.part) < 0) group.parts.push(i.part);
  }
  return out;
}

/** GET /api/community/review/health: every message and the parts to pick from. */
function reviewList(e) {
  require(`${__hooks}/review.js`).requireKey(e);
  const items = all(e.app).map(item);
  return e.json(200, { title: "Health", levels: LEVELS, features: features(items), items: items });
}

/** A build limit from the request: a whole number from 0 up, 0 for none. */
function build(v, name) {
  if (v === null || v === "" || v === undefined) return 0;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 9007199254740991) {
    throw new BadRequestError(`The ${name} is an Instagram version code: a whole number, 0 for no limit.`);
  }
  return n;
}

/** Sets on {@code record} the fields {@code body} sends, checked. */
function apply(record, body) {
  if ("app" in body) record.set("app", text(body.app));
  if ("patch" in body) record.set("patch", line(body.patch));
  if ("part" in body) record.set("part", line(body.part));
  if ("level" in body) record.set("level", text(body.level));
  if ("message" in body) record.set("message", line(body.message));
  if ("min_build" in body) record.set("min_build", build(body.min_build, "first build"));
  if ("max_build" in body) record.set("max_build", build(body.max_build, "last build"));
  if ("active" in body) record.set("active", body.active === true);

  const patch = record.getString("patch");
  const part = record.getString("part");
  const message = record.getString("message");
  const apps = require(`${__hooks}/releases.js`).appNames().map((n) => n[0]);
  if (apps.indexOf(record.getString("app")) < 0) throw new BadRequestError("Pick an app: " + apps.sort().join(", ") + ".");
  if (!patch) throw new BadRequestError("Name the patch.");
  if (patch.length > MAX_PATCH) throw new BadRequestError(`The patch's name is longer than ${MAX_PATCH} characters.`);
  if (part.length > MAX_PART) throw new BadRequestError(`The part's name is longer than ${MAX_PART} characters.`);
  if (LEVELS.indexOf(record.getString("level")) < 0) throw new BadRequestError("Pick a level: " + LEVELS.join(", ") + ".");
  if (!message) throw new BadRequestError("Write the message.");
  if (message.length > MAX_MESSAGE) throw new BadRequestError(`The message is longer than ${MAX_MESSAGE} characters.`);
  const min = record.getInt("min_build");
  const max = record.getInt("max_build");
  if (min > 0 && max > 0 && min > max) throw new BadRequestError("The first build is above the last.");
}

function found(e) {
  try {
    return e.app.findRecordById("health_status", e.request.pathValue("id"));
  } catch (_) {
    throw new NotFoundError("This message is gone.");
  }
}

/** POST /api/community/review/health: a new message, off unless it says "active": true. */
function create(e) {
  require(`${__hooks}/review.js`).requireKey(e);
  const body = e.requestInfo().body || {};
  const record = new Record(e.app.findCollectionByNameOrId("health_status"));
  if (!("level" in body)) body.level = "info";
  if (!("app" in body)) body.app = "instagram";
  apply(record, body);
  e.app.save(record);
  return e.json(200, item(e.app.findRecordById("health_status", record.id)));
}

/** POST /api/community/review/health/{id}: changes only the fields sent. */
function update(e) {
  require(`${__hooks}/review.js`).requireKey(e);
  const record = found(e);
  apply(record, e.requestInfo().body || {});
  e.app.save(record);
  return e.json(200, item(e.app.findRecordById("health_status", record.id)));
}

/** DELETE /api/community/review/health/{id}. */
function remove(e) {
  require(`${__hooks}/review.js`).requireKey(e);
  e.app.delete(found(e));
  return e.noContent(204);
}

module.exports = { LEVELS, FEATURES, forApp, list, reviewList, create, update, remove };

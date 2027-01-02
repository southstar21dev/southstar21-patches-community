// SPDX-License-Identifier: AGPL-3.0-or-later
// Themes from every app: what released Instagram versions get (every request they make, against
// data with the other apps' themes in it), and what a request naming its apps gets.
//
//   node --test tests/*.test.js        (PB_BIN=path/to/pocketbase, default .bin/pocketbase)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");

const ROOT = path.join(__dirname, "..");
const BIN = process.env.PB_BIN || path.join(ROOT, ".bin", "pocketbase");
const REVIEW_KEY = "test-review-key-0123456789abcdefghij";
const NAMES = { instagram: "Instagram", youtubemusic: "YouTube Music", reddit: "Reddit", x: "X", youtube: "YouTube",
  pinterest: "Pinterest" };
const APPS = Object.keys(NAMES);
const OTHERS = APPS.slice(1);
const ALL = APPS.join(",");
/** Another app's code, anywhere in an answer. */
const FOREIGN = /SS21-[RXYPM]G1-/;

/** Codes the patches' Java wrote, by app; the first of each is the stock look. */
const CODES = {};
for (const line of fs.readFileSync(path.join(__dirname, "look-codes.tsv"), "utf8").trim().split("\n")) {
  const [app, code] = line.split("\t");
  (CODES[app] = CODES[app] || []).push(code);
}

const dirs = [];
const servers = [];
let s;
/** Ada's theme of each app, by app, and Rex's one from Reddit; all approved. */
const themes = {};
let ada;
let rex;

async function call(server, method, route, { token, body, headers } = {}) {
  const res = await fetch(server.url + route, {
    method,
    headers: Object.assign({ "Content-Type": "application/json" }, token ? { Authorization: token } : {}, headers || {}),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {
    // HTML.
  }
  return { status: res.status, json, text };
}

async function serve(args) {
  const port = 23000 + Math.floor(Math.random() * 2000);
  const url = `http://127.0.0.1:${port}`;
  const env = Object.assign({}, process.env, { DASHBOARD: "on", APP_URL: url, RATE_LIMITS: "off", REVIEW_KEY, GITHUB_TOKEN: "" });
  const child = spawn(BIN, ["serve", `--http=127.0.0.1:${port}`, "--automigrate=false", "--hooksWatch=false", ...args],
    { env, stdio: "ignore" });
  servers.push(child);
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url + "/api/health")).ok) break;
    } catch (_) {
      // Not up yet.
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const server = { url, child };
  const auth = await call(server, "POST", "/api/collections/_superusers/auth-with-password", {
    body: { identity: "admin@example.com", password: "admin-password-1" },
  });
  server.admin = auth.json.token;
  return server;
}

/** The commands need the address too, as the server does. */
const ENV = Object.assign({}, process.env, { APP_URL: "http://127.0.0.1:1" });

/** An empty data folder, migrated with [migrations]. */
function setUp(migrations) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "community-themes-"));
  dirs.push(dir);
  const args = [`--dir=${path.join(dir, "pb_data")}`, `--hooksDir=${path.join(ROOT, "pb_hooks")}`,
    `--migrationsDir=${migrations || path.join(ROOT, "pb_migrations")}`];
  execFileSync(BIN, ["migrate", "up", ...args], { env: ENV, stdio: "ignore" });
  execFileSync(BIN, ["superuser", "upsert", "admin@example.com", "admin-password-1", ...args], { env: ENV, stdio: "ignore" });
  return { dir, args };
}

async function account(server, email) {
  const made = await call(server, "POST", "/api/collections/users/records", {
    token: server.admin,
    body: { email, password: "unused-password-1", passwordConfirm: "unused-password-1" },
  });
  assert.strictEqual(made.status, 200, made.text);
  const as = await call(server, "POST", `/api/collections/users/impersonate/${made.json.id}`,
    { token: server.admin, body: {} });
  return { id: made.json.id, token: as.json.token, handle: made.json.handle };
}

const share = (server, user, name, code, more) => call(server, "POST", "/api/collections/themes/records",
  { token: user.token, body: Object.assign({ name, code }, more) });
const change = (server, id, body) =>
  call(server, "PATCH", `/api/collections/themes/records/${id}`, { token: server.admin, body });
const drop = (server, user, id) => call(server, "DELETE", `/api/collections/themes/records/${id}`, { token: user.token });
const add = (server, id, install) => call(server, "POST", `/api/community/themes/${id}/add`, { body: { install } });
/** A list request as Api.java writes it, with [apps] for one that names them. */
function records(server, query, filter, apps, token) {
  const parts = [query, filter === null ? "" : "filter=" + encodeURIComponent(filter),
    apps === undefined ? "" : "apps=" + apps].filter((p) => !!p);
  return call(server, "GET", "/api/collections/themes/records?" + parts.join("&"), { token });
}
const appsOf = (res) => res.json.items.map((t) => t.app).sort();

test.before(async () => {
  s = await serve(setUp().args);
  ada = await account(s, "ada@example.com");
  rex = await account(s, "rex@example.com");
  for (const app of APPS) {
    const made = await share(s, ada, `Theme ${app}`, CODES[app][1]);
    assert.strictEqual(made.status, 200, made.text);
    themes[app] = made.json;
    await change(s, made.json.id, { status: "approved", month: "2026-11" });
  }
  themes.rex = (await share(s, rex, "Theme of Rex", CODES.reddit[2])).json;
  await change(s, themes.rex.id, { status: "approved" });
  // The other apps' themes are the most added and the newest.
  for (const [n, app] of APPS.entries()) {
    for (let i = 0; i <= n; i++) await add(s, themes[app].id, `install-${app}-${i}-000000`);
  }
});

test.after(() => {
  for (const p of servers) p.kill();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test("the app follows from the code, whatever the request says", async () => {
  for (const app of APPS) {
    assert.strictEqual(themes[app].app, app);
    assert.strictEqual(themes[app].code, CODES[app][1]);
    assert.strictEqual("look" in themes[app], false);
  }
  const lied = await share(s, rex, "Lied", CODES.pinterest[3], { app: "instagram", look: "x" });
  assert.strictEqual(lied.json.app, "pinterest", lied.text);
  await drop(s, rex, lied.json.id);
});

test("released Instagram: the gallery, search and sorting hold only Instagram's themes", async () => {
  for (const sort of ["-created", "-adds"]) {
    const list = await records(s, `perPage=20&page=1&sort=${sort}&expand=creator`, 'status="approved"');
    assert.strictEqual(list.status, 200, list.text);
    assert.deepStrictEqual([list.json.totalItems, list.json.totalPages], [1, 1]);
    assert.deepStrictEqual(list.json.items.map((t) => t.id), [themes.instagram.id]);
    // As before, and "app".
    assert.deepStrictEqual(Object.keys(list.json.items[0]).sort(), ["adds", "app", "code", "collectionId",
      "collectionName", "created", "creator", "expand", "id", "month", "name", "note", "opens", "rating_count",
      "rating_sum", "status", "updated"]);
  }
  const named = await records(s, "perPage=20&page=1&sort=-adds&expand=creator", 'status="approved" && name~"Theme"');
  assert.deepStrictEqual(appsOf(named), ["instagram"]);
  for (const app of OTHERS) {
    for (const filter of [`status="approved" && code="${themes[app].code}"`, `status="approved" && name~"Theme ${app}"`]) {
      const found = await records(s, "perPage=20&page=1&sort=-adds&expand=creator", filter);
      assert.deepStrictEqual(found.json.items, [], filter);
    }
  }
});

test("released Instagram: a creator's themes, theme of the month, one theme", async () => {
  const mine = await records(s, "perPage=50&sort=-adds&expand=creator", `status="approved" && creator="${ada.id}"`);
  assert.deepStrictEqual(mine.json.items.map((t) => t.id), [themes.instagram.id]);
  const theirs = await records(s, "perPage=50&sort=-adds&expand=creator", `status="approved" && creator="${rex.id}"`);
  assert.deepStrictEqual(theirs.json.items, []);
  const month = await records(s, "perPage=1&sort=-month&expand=creator", 'status="approved" && month!=""');
  assert.deepStrictEqual(month.json.items.map((t) => t.id), [themes.instagram.id]);
  for (const token of [undefined, ada.token, rex.token]) {
    const one = (id) => call(s, "GET", `/api/collections/themes/records/${id}?expand=creator`, { token });
    assert.strictEqual((await one(themes.instagram.id)).status, 200);
    for (const app of OTHERS) assert.strictEqual((await one(themes[app].id)).status, 404, app);
    assert.strictEqual((await one(themes.rex.id)).status, 404);
  }
});

test("released Instagram: top, its fallback, creators, a creator", async () => {
  for (const period of ["week", "month", "all"]) {
    const top = await call(s, "GET", `/api/community/top?limit=50&period=${period}`);
    assert.deepStrictEqual(top.json.items.map((t) => [t.id, t.rank]), [[themes.instagram.id, 1]], period);
    assert.deepStrictEqual(Object.keys(top.json).sort(), ["items", "period"]);
  }
  const fallback = await records(s, "perPage=50&sort=-adds&expand=creator", 'status="approved"');
  assert.deepStrictEqual(appsOf(fallback), ["instagram"]);
  const creators = await call(s, "GET", "/api/community/creators");
  assert.deepStrictEqual(creators.json, [{ id: ada.id, handle: ada.handle, avatar: creators.json[0].avatar,
    adds: 1, themes: 1 }], "counted as before, and no one who only shared from another app");
  const one = await call(s, "GET", `/api/collections/users/records/${rex.id}`);
  assert.strictEqual(one.status, 200);
  assert.ok(!one.text.includes("Theme"));
});

test("released Instagram: my themes, with others waiting, and ratings", async () => {
  const waiting = (await share(s, rex, "Waiting from Reddit", CODES.reddit[4])).json;
  const own = (await share(s, rex, "Waiting from Instagram", CODES.instagram[2])).json;
  const mine = await records(s, "perPage=100&sort=-created", `creator="${rex.id}"`, undefined, rex.token);
  assert.deepStrictEqual(mine.json.items.map((t) => t.id), [own.id]);
  assert.doesNotMatch(mine.text, FOREIGN);
  for (const t of [waiting, own]) await drop(s, rex, t.id);

  // Rated in a new app, read by an old one of the same account.
  const rating = await call(s, "POST", "/api/collections/ratings/records?apps=x&expand=theme",
    { token: rex.token, body: { theme: themes.x.id, user: rex.id, stars: 5 } });
  assert.strictEqual(rating.status, 200, rating.text);
  const old = await call(s, "GET", "/api/collections/ratings/records?perPage=1&filter=" +
    encodeURIComponent(`theme="${themes.x.id}" && user="${rex.id}"`), { token: rex.token });
  assert.strictEqual(old.json.items[0].stars, 5);
  assert.doesNotMatch(old.text, FOREIGN);
});

test("asking the collections directly gives no other app's theme either", async () => {
  const rated = await call(s, "GET", "/api/collections/ratings/records?expand=theme", { token: rex.token });
  assert.doesNotMatch(rated.text, FOREIGN);
  for (const token of [undefined, ada.token]) {
    for (const [query, filter] of [["", null], ["sort=app", null], ["sort=-adds&perPage=500", null],
      ["", 'app="reddit"'], ["", 'app!="instagram"'], ["", 'code~"SS21-"'], ["", 'status="approved" || status="pending"'],
      ["fields=items.code,items.name", null], ["skipTotal=1", null], ["", '(app="x")']]) {
      const res = await records(s, query, filter, undefined, token);
      assert.strictEqual(res.status, 200, query + filter);
      assert.doesNotMatch(res.text, FOREIGN, query + filter);
      assert.ok(res.json.items.length <= 1, query + filter);
    }
    for (const apps of ["", "tiktok", "REDDIT", "redd", "youtubemusi", "%25", "reddit%25", "_"]) {
      const res = await records(s, "", null, apps, token);
      assert.strictEqual(res.status, 200, apps);
      assert.doesNotMatch(res.text, FOREIGN, apps);
    }
    const user = await call(s, "GET", `/api/collections/users/records/${ada.id}?expand=themes_via_creator`, { token });
    assert.doesNotMatch(user.text, FOREIGN);
  }
  // The hidden look can't be searched.
  assert.notStrictEqual((await records(s, "", 'look~"SS21-"')).status, 200);
});

test("apps= gives exactly the apps named", async () => {
  const list = async (apps) => appsOf(await records(s, "perPage=50", null, apps));
  for (const app of APPS) {
    const want = app === "reddit" ? ["reddit", "reddit"] : [app];
    assert.deepStrictEqual(await list(app), want, app);
    const one = await call(s, "GET", `/api/collections/themes/records/${themes[app].id}?apps=${app}&expand=creator`);
    assert.strictEqual(one.status, 200, app);
    assert.deepStrictEqual(appsOf(await call(s, "GET", `/api/community/top?period=all&apps=${app}`)), want, app);
  }
  const every = ["instagram", "pinterest", "reddit", "reddit", "x", "youtube", "youtubemusic"];
  assert.deepStrictEqual(await list(ALL), every);
  assert.deepStrictEqual(await list(encodeURIComponent(ALL)), every);
  assert.deepStrictEqual(await list("x,youtube"), ["x", "youtube"]);
  assert.deepStrictEqual(await list("youtubemusic,x"), ["x", "youtubemusic"]);
  assert.deepStrictEqual(await list("reddit,tiktok,pinterest"), ["pinterest", "reddit", "reddit"]);
  assert.deepStrictEqual(await list("tiktok"), []);
  assert.deepStrictEqual((await call(s, "GET", "/api/community/top?period=all&apps=tiktok")).json.items, []);
  assert.deepStrictEqual(await list(""), ["instagram"]);
  const top = await call(s, "GET", `/api/community/top?period=all&apps=${ALL}`);
  assert.deepStrictEqual(top.json.items.map((t) => t.app), ["pinterest", "youtube", "x", "reddit", "youtubemusic",
    "instagram", "reddit"]);

  const mine = await records(s, "perPage=100&sort=-created", `creator="${rex.id}"`, "reddit", rex.token);
  assert.deepStrictEqual(mine.json.items.map((t) => t.id), [themes.rex.id]);
  assert.deepStrictEqual((await records(s, "perPage=100", `creator="${rex.id}"`, undefined, rex.token)).json.items, []);
  // Waiting ones stay their creator's.
  const waiting = (await share(s, rex, "Still waiting", CODES.x[5])).json;
  assert.strictEqual((await records(s, "", null, "x", rex.token)).json.items.length, 2);
  assert.strictEqual((await records(s, "", null, "x", ada.token)).json.items.length, 1);
  await drop(s, rex, waiting.id);
});

test("a creator's counts are over every app for a request naming its apps", async () => {
  const res = await call(s, "GET", "/api/community/creators?apps=reddit");
  const by = Object.fromEntries(res.json.map((c) => [c.id, [c.themes, c.adds]]));
  assert.deepStrictEqual(by, { [ada.id]: [6, 21], [rex.id]: [1, 0] });
});

test("the marker, on an answer that needs no GitHub", async () => {
  const top = (await call(s, "GET", "/api/community/top?apps=reddit")).json;
  assert.deepStrictEqual(Object.keys(top).sort(), ["apps", "items", "kinds", "period", "themes"]);
  assert.deepStrictEqual(top.kinds, ["bug", "suggestion"]);
  // Reports come from Chrome too, which has no themes.
  assert.deepStrictEqual(top.apps, [...APPS, "chrome"]);
  assert.deepStrictEqual([...top.themes].sort(), [...APPS].sort());
});

test("the same glass from two apps is one theme", async () => {
  const stock = await share(s, rex, "Stock", CODES.instagram[0]);
  assert.strictEqual(stock.status, 200, stock.text);
  for (const app of ["instagram", "reddit", "x", "youtube", "pinterest"]) {
    const copy = await share(s, ada, "Copy", CODES[app][0]);
    assert.strictEqual(copy.json.message, "This build is already in Community.", app);
  }
  // YouTube Music's glass is its own.
  const music = await share(s, rex, "Stock music", CODES.youtubemusic[0]);
  assert.strictEqual(music.status, 200, music.text);
  for (const t of [stock, music]) await drop(s, rex, t.json.id);
});

test("Expressive codes aren't shared", async () => {
  for (const code of CODES.expressive) {
    const res = await share(s, rex, "Expressive", code);
    assert.match(res.json.message, /isn't a build code/, code);
  }
});

test("the link page names the app and opens it", async () => {
  for (const app of APPS) {
    const page = await call(s, "GET", `/t/${themes[app].id}`);
    assert.strictEqual(page.status, 200, app);
    assert.ok(!page.text.includes("ZgotmplZ"));
    assert.ok(page.text.includes(`a glass bar for ${NAMES[app]}</title>`), app);
    assert.ok(page.text.includes(`>Open in ${NAMES[app]}</a>`), app);
    const theme = JSON.parse(page.text.match(/const theme = (\{.*?\});/)[1]);
    assert.strictEqual(theme.scheme, app === "instagram" ? "southstar21" : "southstar21-" + app);
    assert.strictEqual(theme.package, app === "instagram" ? "com.instagram.android" : "");
  }
});

test("the review queue says whose each theme is", async () => {
  const t = (await share(s, rex, "For review", CODES.youtubemusic[6])).json;
  const q = await call(s, "GET", "/api/community/review/queue", { headers: { "X-Review-Key": REVIEW_KEY } });
  const item = q.json.items.find((i) => i.id === t.id);
  assert.deepStrictEqual([item.kind, item.app], ["theme", "youtubemusic"]);
  assert.ok(item.bar && item.bar.height > 0 && item.bar.blur >= 0 && item.bar.rim > 0, JSON.stringify(item.bar));
  assert.strictEqual((await call(s, "GET", item.preview.replace(s.url, ""))).status, 200);
  await drop(s, rex, t.id);
});

test("Theme of the Month: one for Instagram, one for the four with its settings, one for YouTube Music", async () => {
  const run = setUp();
  const month = await serve(run.args);
  const user = await account(month, "month@example.com");
  const made = {};
  for (const [n, app] of APPS.entries()) {
    const t = (await share(month, user, app, CODES[app][7])).json;
    await change(month, t.id, { status: "approved" });
    made[app] = t.id;
    for (let i = 0; i <= n; i++) await add(month, t.id, `month-${app}-${i}-000000`);
  }
  // The adds were last month's.
  const now = new Date();
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15)).toISOString().replace("T", " ");
  const db = new DatabaseSync(path.join(run.dir, "pb_data", "data.db"));
  db.prepare("UPDATE adds SET created = ?").run(last);
  db.close();
  const cron = await call(month, "POST", "/api/crons/theme-of-the-month", { token: month.admin });
  assert.strictEqual(cron.status, 204, cron.text);
  let got = [];
  for (let i = 0; i < 50 && got.length < 3; i++) {
    await new Promise((r) => setTimeout(r, 50));
    got = appsOf(await records(month, "perPage=50", 'month!=""', ALL));
  }
  // The most added of each group: Pinterest was added most of the four.
  assert.deepStrictEqual(got, ["instagram", "pinterest", "youtubemusic"]);
  const old = await records(month, "perPage=1&sort=-month", 'status="approved" && month!=""');
  assert.deepStrictEqual(old.json.items.map((t) => t.id), [made.instagram]);
});

test("the migration: themes already there are Instagram's, and it goes back", async () => {
  const added = "1798502400_theme_apps.js";
  const migrations = fs.mkdtempSync(path.join(os.tmpdir(), "community-migrations-"));
  dirs.push(migrations);
  fs.cpSync(path.join(ROOT, "pb_migrations"), migrations, { recursive: true });
  fs.rmSync(path.join(migrations, added));
  const { args } = setUp(migrations);
  const up = () => fs.copyFileSync(path.join(ROOT, "pb_migrations", added), path.join(migrations, added));
  const stop = async (server) => {
    const gone = new Promise((r) => server.child.once("exit", r));
    server.child.kill();
    await gone;
  };
  const get = async (server, id) =>
    (await call(server, "GET", `/api/collections/themes/records/${id}`, { token: server.admin })).json;

  let server = await serve(args);
  const user = await account(server, "before@example.com");
  const before = (await share(server, user, "From before", CODES.instagram[1])).json;
  await change(server, before.id, { status: "approved" });
  const was = await get(server, before.id);
  await stop(server);

  up();
  execFileSync(BIN, ["migrate", "up", ...args], { env: ENV, stdio: "ignore" });
  server = await serve(args);
  const after = await get(server, before.id);
  assert.deepStrictEqual([after.app, after.code, after.status, after.updated], ["instagram", was.code, "approved", was.updated]);
  // Its look was filled in: the same glass from another app is a copy.
  const { parse, encode } = require("../pb_hooks/buildcode.js");
  const copy = await share(server, user, "Copy", encode(parse(CODES.instagram[1]).values, "x"));
  assert.strictEqual(copy.json.message, "This build is already in Community.", copy.text);
  const theirs = (await share(server, user, "From Reddit", CODES.reddit[1])).json;
  await change(server, theirs.id, { status: "approved", month: "2026-12" });
  await stop(server);

  execFileSync(BIN, ["migrate", "down", "1", ...args], { env: ENV, input: "y\n", stdio: ["pipe", "ignore", "ignore"] });
  // Serving applies what's pending, so without the file while looking.
  fs.rmSync(path.join(migrations, added));
  server = await serve(args);
  const back = await get(server, theirs.id);
  assert.deepStrictEqual([back.status, back.month, "app" in back], ["rejected", "", false]);
  assert.strictEqual((await get(server, before.id)).status, "approved");
  const list = await call(server, "GET", "/api/collections/themes/records");
  assert.deepStrictEqual(list.json.items.map((t) => t.id), [before.id]);
  await stop(server);
  up();
  execFileSync(BIN, ["migrate", "up", ...args], { env: ENV, stdio: "ignore" });
});

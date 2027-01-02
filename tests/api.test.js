// SPDX-License-Identifier: AGPL-3.0-or-later
// The server end to end: starts PocketBase on an empty data folder with this repo's hooks and
// migrations, then uses the API as the app, a stranger and the admin would.
//
//   node --test tests/        (PB_BIN=path/to/pocketbase, default .bin/pocketbase)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const BIN = process.env.PB_BIN || path.join(ROOT, ".bin", "pocketbase");
const PORT = 18090 + Math.floor(Math.random() * 500);
const URL = `http://127.0.0.1:${PORT}`;
const CODE = "SS21-G1-Q900-1PMQ-0NM5-Q8Q";
const REVIEW_KEY = "test-review-key-0123456789abcdefghij";

let server;
let dir;
let admin;

async function api(method, route, { token, body, headers } = {}) {
  const res = await fetch(URL + route, {
    method,
    headers: Object.assign(
      { "Content-Type": "application/json" },
      token ? { Authorization: token } : {},
      headers || {},
    ),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {
    // HTML.
  }
  return { status: res.status, json, text, headers: res.headers };
}

/** A signed-in account, as Google or GitHub sign-in would make one. */
async function account(email) {
  const made = await api("POST", "/api/collections/users/records", {
    token: admin,
    body: { email, password: "unused-password-1", passwordConfirm: "unused-password-1" },
  });
  assert.strictEqual(made.status, 200, made.text);
  const as = await api("POST", `/api/collections/users/impersonate/${made.json.id}`, { token: admin, body: {} });
  assert.strictEqual(as.status, 200, as.text);
  return { id: made.json.id, token: as.json.token, record: made.json };
}

function shareTheme(user, name, code) {
  return api("POST", "/api/collections/themes/records", { token: user.token, body: { name, code } });
}

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "community-test-"));
  const env = Object.assign({}, process.env, {
    DASHBOARD: "on",
    APP_URL: URL,
    GOOGLE_CLIENT_ID: "test-google",
    GOOGLE_CLIENT_SECRET: "test-google-secret",
    GITHUB_CLIENT_ID: "test-github",
    GITHUB_CLIENT_SECRET: "test-github-secret",
    // The tests make more accounts and themes a minute than anyone may.
    RATE_LIMITS: "off",
    REVIEW_KEY: REVIEW_KEY,
  });
  const args = [`--dir=${path.join(dir, "pb_data")}`, `--hooksDir=${path.join(ROOT, "pb_hooks")}`,
    `--migrationsDir=${path.join(ROOT, "pb_migrations")}`];
  execFileSync(BIN, ["migrate", "up", ...args], { env, stdio: "ignore" });
  execFileSync(BIN, ["superuser", "upsert", "admin@example.com", "admin-password-1", ...args], { env, stdio: "ignore" });
  server = spawn(BIN, ["serve", `--http=127.0.0.1:${PORT}`, "--automigrate=false", "--hooksWatch=false", ...args],
    { env, stdio: "ignore" });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(URL + "/api/health")).ok) break;
    } catch (_) {
      // Not up yet.
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const auth = await api("POST", "/api/collections/_superusers/auth-with-password", {
    body: { identity: "admin@example.com", password: "admin-password-1" },
  });
  admin = auth.json.token;
});

test.after(() => {
  if (server) server.kill();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test("settings come from the environment", async () => {
  const methods = await api("GET", "/api/collections/users/auth-methods");
  assert.deepStrictEqual(methods.json.oauth2.providers.map((p) => p.name).sort(), ["github", "google"]);
  assert.strictEqual(methods.json.password.enabled, false);
  const settings = await api("GET", "/api/settings", { token: admin });
  assert.strictEqual(settings.json.logs.maxDays, 3);
  assert.strictEqual(settings.json.logs.logIP, false);
  assert.deepStrictEqual(settings.json.rateLimits.rules.map((r) => r.label),
    ["*:auth", "*:create", "POST /api/community/bugs", "POST /api/community/github/webhook", "POST /api/community/", "/t/", "/status", "/status/",
      "/review/", "/api/"]);
  assert.strictEqual(settings.json.meta.appURL, URL);
  assert.strictEqual(settings.json.backups.cron, "");
});

test("accounts: made by signing in only, a handle and an avatar, nothing else public", async () => {
  const signup = await api("POST", "/api/collections/users/records", {
    body: { email: "x@example.com", password: "password-123", passwordConfirm: "password-123" },
  });
  assert.notStrictEqual(signup.status, 200);
  const a = await account("handle@example.com");
  assert.match(a.record.handle, /^glass[a-z0-9]{6}$/);
  assert.ok(a.record.avatar >= 0 && a.record.avatar < 12);
  const seen = await api("GET", `/api/collections/users/records/${a.id}`);
  assert.strictEqual(seen.status, 200);
  assert.strictEqual(seen.json.email, undefined);
  assert.strictEqual(seen.json.name, undefined);
  assert.strictEqual((await api("GET", "/api/collections/users/records")).status, 403);

  const rename = await api("PATCH", `/api/collections/users/records/${a.id}`, { token: a.token, body: { handle: "lumen", avatar: 4 } });
  assert.strictEqual(rename.status, 200, rename.text);
  assert.strictEqual(rename.json.handle, "lumen");
  const bad = await api("PATCH", `/api/collections/users/records/${a.id}`, { token: a.token, body: { handle: "Not OK!" } });
  assert.strictEqual(bad.status, 400);
  const email = await api("PATCH", `/api/collections/users/records/${a.id}`, { token: a.token, body: { email: "new@example.com" } });
  assert.notStrictEqual(email.status, 200);
  const b = await account("handle2@example.com");
  const taken = await api("PATCH", `/api/collections/users/records/${b.id}`, { token: b.token, body: { handle: "lumen" } });
  assert.strictEqual(taken.status, 400);
});

test("sharing: checked, written the one way, and waiting for review", async () => {
  const a = await account("share@example.com");
  const b = await account("other@example.com");
  const loose = "ss21-g1-" + CODE.slice(8).toLowerCase().replace(/-/g, "");
  const shared = await api("POST", "/api/collections/themes/records", {
    token: a.token,
    body: { name: "  Midnight\n  Oil ", code: loose, status: "approved", adds: 999, creator: b.id, month: "2026-12" },
  });
  assert.strictEqual(shared.status, 200, shared.text);
  const t = shared.json;
  assert.strictEqual(t.name, "Midnight Oil");
  assert.strictEqual(t.code, CODE);
  assert.strictEqual(t.status, "pending");
  assert.strictEqual(t.adds, 0);
  assert.strictEqual(t.creator, a.id);
  assert.strictEqual(t.month, "");

  assert.strictEqual((await api("GET", "/api/collections/themes/records")).json.totalItems, 0);
  assert.strictEqual((await api("GET", "/api/collections/themes/records", { token: a.token })).json.totalItems, 1);
  assert.strictEqual((await api("GET", `/api/collections/themes/records/${t.id}`, { token: b.token })).status, 404);
  assert.strictEqual((await shareTheme(b, "Copy", CODE)).json.message, "This build is already in Community.");
  assert.match((await shareTheme(b, "Typo", CODE.slice(0, -1) + "X")).json.message, /typo/);
  assert.strictEqual((await shareTheme(b, "  ", "SS21-G1-0000-1K4W")).json.message, "Give your theme a name.");
  assert.notStrictEqual((await api("POST", "/api/collections/themes/records", { body: { name: "Anon", code: CODE } })).status, 200);
  const edit = await api("PATCH", `/api/collections/themes/records/${t.id}`, { token: a.token, body: { status: "approved" } });
  assert.notStrictEqual(edit.status, 200);

  const approve = await api("PATCH", `/api/collections/themes/records/${t.id}`, { token: admin, body: { status: "approved" } });
  assert.strictEqual(approve.status, 200, approve.text);
  const list = await api("GET", "/api/collections/themes/records?sort=-adds&expand=creator");
  assert.strictEqual(list.json.totalItems, 1);
  assert.strictEqual(list.json.items[0].expand.creator.handle, a.record.handle);
  assert.strictEqual(list.json.items[0].expand.creator.email, undefined);
});

test("five themes at most wait for review", async () => {
  const a = await account("busy@example.com");
  // The stock look with one change each.
  const { encode } = require("../pb_hooks/buildcode.js");
  const codes = [0, 1, 2, 3, 4, 5].map((i) => encode({ blur_radius: 20 + i }));
  for (let i = 0; i < 5; i++) assert.strictEqual((await shareTheme(a, `Busy ${i}`, codes[i])).status, 200);
  const sixth = await shareTheme(a, "Busy 5", codes[5]);
  assert.strictEqual(sixth.status, 400);
  assert.match(sixth.json.message, /5 themes waiting/);
});

test("adds count once per install", async () => {
  const a = await account("adds@example.com");
  const { encode } = require("../pb_hooks/buildcode.js");
  const t = (await shareTheme(a, "Counted", encode({ rim: 150 }))).json;
  const add = (install) => api("POST", `/api/community/themes/${t.id}/add`, { body: { install } });
  assert.strictEqual((await add("install-aaaaaaaaaaaa")).status, 404);
  await api("PATCH", `/api/collections/themes/records/${t.id}`, { token: admin, body: { status: "approved" } });
  assert.deepStrictEqual((await add("install-aaaaaaaaaaaa")).json, { added: true, adds: 1 });
  assert.deepStrictEqual((await add("install-aaaaaaaaaaaa")).json, { added: false, adds: 1 });
  assert.deepStrictEqual((await add("install-bbbbbbbbbbbb")).json, { added: true, adds: 2 });
  assert.strictEqual((await add("short")).status, 400);
  assert.strictEqual((await api("GET", "/api/collections/adds/records", { token: a.token })).status, 403);
  const rows = await api("GET", "/api/collections/adds/records", { token: admin });
  assert.ok(rows.json.items.every((r) => /^[0-9a-f]{64}$/.test(r.install) && !r.install.includes("install")));

  const creators = await api("GET", "/api/community/creators");
  const me = creators.json.find((c) => c.id === a.id);
  assert.strictEqual(me.adds, 2);
  assert.strictEqual(me.themes, 1);
  assert.strictEqual(me.email, undefined);
});

test("ratings: one per account, not your own, totals on the theme", async () => {
  const a = await account("rated@example.com");
  const b = await account("rater@example.com");
  const { encode } = require("../pb_hooks/buildcode.js");
  const t = (await shareTheme(a, "Rated", encode({ glare: 80 }))).json;
  const rate = (user, stars, theme) => api("POST", "/api/collections/ratings/records", {
    token: user.token, body: { theme: theme || t.id, user: user.id, stars },
  });
  assert.notStrictEqual((await rate(b, 4)).status, 200);
  await api("PATCH", `/api/collections/themes/records/${t.id}`, { token: admin, body: { status: "approved" } });
  assert.notStrictEqual((await rate(a, 5)).status, 200);
  const r = await rate(b, 4);
  assert.strictEqual(r.status, 200, r.text);
  assert.notStrictEqual((await rate(b, 3)).status, 200);
  const totals = async () => (await api("GET", `/api/collections/themes/records/${t.id}`)).json;
  assert.deepStrictEqual([(await totals()).rating_sum, (await totals()).rating_count], [4, 1]);
  await api("PATCH", `/api/collections/ratings/records/${r.json.id}`, { token: b.token, body: { stars: 2 } });
  assert.strictEqual((await totals()).rating_sum, 2);
  assert.notStrictEqual((await api("PATCH", `/api/collections/ratings/records/${r.json.id}`, { token: b.token, body: { theme: "x" } })).status, 200);
  assert.strictEqual((await api("GET", "/api/collections/ratings/records", { token: a.token })).json.totalItems, 0);
  await api("DELETE", `/api/collections/ratings/records/${r.json.id}`, { token: b.token });
  assert.deepStrictEqual([(await totals()).rating_sum, (await totals()).rating_count], [0, 0]);
});

test("the link page shows an approved theme and counts opens, not link previews", async () => {
  const a = await account("page@example.com");
  const { encode } = require("../pb_hooks/buildcode.js");
  const t = (await shareTheme(a, "Page <b>test</b>", encode({ tint: 8, tint_custom: 0x123456, roundness: 40 }))).json;
  assert.strictEqual((await api("GET", `/t/${t.id}`)).status, 404);
  await api("PATCH", `/api/collections/themes/records/${t.id}`, { token: admin, body: { status: "approved" } });
  const page = await api("GET", `/t/${t.id}`, { headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 16)" } });
  assert.strictEqual(page.status, 200);
  assert.ok(page.text.includes("Page &lt;b&gt;test&lt;/b&gt;"));
  assert.ok(!page.text.includes("<b>test</b>"));
  assert.ok(page.text.includes(t.code));
  assert.ok(!page.text.includes("ZgotmplZ"), "a value the template refused");
  const nonce = /<script nonce="([A-Za-z0-9]{24})">/.exec(page.text)[1];
  assert.ok(page.headers.get("content-security-policy").includes(`script-src 'nonce-${nonce}'`), "only its own script runs");
  await api("GET", `/t/${t.id}`, { headers: { "User-Agent": "WhatsApp/2.24" } });
  assert.strictEqual((await api("GET", `/api/collections/themes/records/${t.id}`)).json.opens, 1);
  assert.strictEqual((await api("GET", "/t/nothinghere123")).status, 404);
});

test("Theme of the Month", async () => {
  const a = await account("month@example.com");
  const { encode } = require("../pb_hooks/buildcode.js");
  const t = (await shareTheme(a, "Featured", encode({ shadow: 90 }))).json;
  await api("PATCH", `/api/collections/themes/records/${t.id}`, { token: admin, body: { status: "approved", month: "2026-12" } });
  const featured = await api("GET", '/api/collections/themes/records?filter=(month!="")&sort=-month&perPage=1');
  assert.strictEqual(featured.json.items[0].id, t.id);
});

test("deleting an account takes its themes and ratings with it", async () => {
  const a = await account("leaving@example.com");
  const b = await account("staying@example.com");
  const { encode } = require("../pb_hooks/buildcode.js");
  const mine = (await shareTheme(a, "Leaving", encode({ height: 70 }))).json;
  const theirs = (await shareTheme(b, "Staying", encode({ height: 72 }))).json;
  await api("PATCH", `/api/collections/themes/records/${theirs.id}`, { token: admin, body: { status: "approved" } });
  await api("POST", "/api/collections/ratings/records", { token: a.token, body: { theme: theirs.id, user: a.id, stars: 5 } });
  assert.strictEqual((await api("GET", `/api/collections/themes/records/${theirs.id}`)).json.rating_count, 1);
  assert.strictEqual((await api("DELETE", `/api/collections/users/records/${b.id}`, { token: a.token })).status, 404);
  assert.strictEqual((await api("DELETE", `/api/collections/users/records/${a.id}`, { token: a.token })).status, 204);
  assert.strictEqual((await api("GET", `/api/collections/themes/records/${mine.id}`, { token: admin })).status, 404);
  assert.strictEqual((await api("GET", `/api/collections/themes/records/${theirs.id}`)).json.rating_count, 0);
});

test("rankings by period, and reports once per install", async () => {
  const a = await account("ranked@example.com");
  const { encode } = require("../pb_hooks/buildcode.js");
  const one = (await shareTheme(a, "Ranked one", encode({ edge_colors: 10 }))).json;
  const two = (await shareTheme(a, "Ranked two", encode({ edge_colors: 20 }))).json;
  for (const t of [one, two]) {
    await api("PATCH", `/api/collections/themes/records/${t.id}`, { token: admin, body: { status: "approved" } });
  }
  for (const install of ["rank-install-0001", "rank-install-0002"]) {
    await api("POST", `/api/community/themes/${two.id}/add`, { body: { install } });
  }
  await api("POST", `/api/community/themes/${one.id}/add`, { body: { install: "rank-install-0003" } });
  for (const period of ["week", "month", "all"]) {
    const top = await api("GET", `/api/community/top?period=${period}`);
    assert.strictEqual(top.status, 200, top.text);
    assert.strictEqual(top.json.period, period);
    const ids = top.json.items.map((t) => t.id);
    assert.ok(ids.indexOf(two.id) < ids.indexOf(one.id), period);
    const row = top.json.items.find((t) => t.id === two.id);
    assert.strictEqual(row.period_adds, 2);
    assert.strictEqual(row.handle, a.record.handle);
    assert.strictEqual(row.rank, ids.indexOf(two.id) + 1);
    assert.strictEqual(row.email, undefined);
  }
  assert.strictEqual((await api("GET", "/api/community/top?period=nonsense")).json.period, "month");

  const report = (install) => api("POST", `/api/community/themes/${one.id}/report`, { body: { install, reason: " Copied\nfrom someone " } });
  assert.deepStrictEqual((await report("report-install-01")).json, { reported: true });
  assert.deepStrictEqual((await report("report-install-01")).json, { reported: true });
  assert.strictEqual((await report("bad")).status, 400);
  const rows = await api("GET", `/api/collections/reports/records?filter=(theme="${one.id}")`, { token: admin });
  assert.strictEqual(rows.json.totalItems, 1);
  assert.strictEqual(rows.json.items[0].reason, "Copied from someone");
  assert.strictEqual((await api("GET", "/api/collections/reports/records", { token: a.token })).status, 403);
});

test("review: the queue and decisions need the key; the preview link is signed", async () => {
  const key = { "X-Review-Key": REVIEW_KEY };
  assert.strictEqual((await api("GET", "/api/community/review/queue")).status, 401);
  assert.strictEqual((await api("GET", "/api/community/review/queue", { headers: { "X-Review-Key": "wrong" } })).status, 401);
  assert.strictEqual((await api("GET", "/api/community/review/queue", { token: admin })).status, 401);

  const a = await account("reviewed@example.com");
  const { encode } = require("../pb_hooks/buildcode.js");
  const yes = (await shareTheme(a, "Say yes", encode({ edge_colors: 41 }))).json;
  const no = (await shareTheme(a, "Say no", encode({ edge_colors: 42 }))).json;
  const q = await api("GET", "/api/community/review/queue", { headers: key });
  assert.strictEqual(q.status, 200, q.text);
  assert.strictEqual(q.json.title, "Community");
  assert.ok(q.json.items.every((i) => i.id !== undefined && i.title && i.decide && i.preview));
  const item = q.json.items.find((i) => i.id === yes.id);
  assert.strictEqual(item.title, "Say yes");
  assert.strictEqual(item.subtitle, "by " + a.record.handle);
  assert.strictEqual(item.detail, yes.code);
  assert.match(item.created, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.strictEqual(item.decide, `${URL}/api/community/review/${yes.id}`);
  assert.match(item.preview, new RegExp(`^${URL}/review/${yes.id}\\?sig=[0-9a-f]{32}$`));
  assert.ok(item.bar && item.bar.height > 0 && item.bar.radius >= 0 && item.bar.alpha > 0, "the bar to draw");
  const ids = q.json.items.map((i) => i.id);
  assert.ok(ids.indexOf(yes.id) < ids.indexOf(no.id), "oldest first");

  const page = await api("GET", item.preview.replace(URL, ""));
  assert.strictEqual(page.status, 200);
  assert.ok(page.text.includes("Waiting for review"));
  assert.ok(page.text.includes('content="noindex"'));
  assert.ok(!page.text.includes("Open in Instagram"));
  assert.strictEqual((await api("GET", `/review/${yes.id}?sig=0000`)).status, 404);
  assert.strictEqual((await api("GET", `/review/${no.id}?sig=${item.preview.split("sig=")[1]}`)).status, 404, "a signature is for one theme");
  assert.strictEqual((await api("GET", `/t/${yes.id}`)).status, 404, "not public while it waits");

  const send = (id, body, headers) => api("POST", `/api/community/review/${id}`, { body, headers });
  assert.strictEqual((await send(yes.id, { decision: "approve" })).status, 401);
  assert.strictEqual((await send(yes.id, { decision: "approve" }, { "X-Review-Key": "wrong" })).status, 401);
  assert.strictEqual((await send(yes.id, { decision: "maybe" }, key)).status, 400);
  assert.strictEqual((await send(yes.id, { decision: "undo" }, key)).status, 409, "nothing to undo while it waits");
  assert.strictEqual((await send("nonexistent00000", { decision: "approve" }, key)).status, 404);

  const approved = await send(yes.id, { decision: "approve" }, key);
  assert.strictEqual(approved.status, 200, approved.text);
  assert.deepStrictEqual(approved.json, { decision: "approved", message: "“Say yes” is in the gallery now." });
  assert.strictEqual((await api("GET", `/api/collections/themes/records/${yes.id}`)).json.status, "approved");
  const again = await send(yes.id, { decision: "reject" }, key);
  assert.strictEqual(again.status, 409);
  assert.strictEqual(again.json.message, "It was approved already.");
  const moved = await fetch(item.preview, { redirect: "manual" });
  assert.strictEqual(moved.status, 302);
  assert.strictEqual(moved.headers.get("location"), `/t/${yes.id}`);

  const rejected = await send(no.id, { decision: "reject", note: " Too close\nto a starter " }, key);
  assert.strictEqual(rejected.status, 200, rejected.text);
  assert.strictEqual(rejected.json.decision, "rejected");
  const mine = await api("GET", `/api/collections/themes/records/${no.id}`, { token: a.token });
  assert.strictEqual(mine.json.status, "rejected");
  assert.strictEqual(mine.json.note, "Too close to a starter");
  const left = await api("GET", "/api/community/review/queue", { headers: key });
  assert.ok(!left.json.items.some((i) => i.id === yes.id || i.id === no.id), "decided themes leave the queue");
  const recentNo = left.json.recent.find((i) => i.id === no.id);
  assert.strictEqual(recentNo.decision, "rejected");
  assert.strictEqual(recentNo.note, "Too close to a starter");
  assert.match(recentNo.decided, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.strictEqual(left.json.recent[0].id, no.id, "newest decision first");
  assert.strictEqual(left.json.recent.find((i) => i.id === yes.id).decision, "approved");

  const undone = await send(yes.id, { decision: "undo" }, key);
  assert.strictEqual(undone.status, 200, undone.text);
  assert.deepStrictEqual(undone.json, { decision: "pending", message: "“Say yes” is waiting for review again." });
  assert.strictEqual((await api("GET", `/t/${yes.id}`)).status, 404, "out of the gallery again");
  const back = await api("GET", "/api/community/review/queue", { headers: key });
  assert.ok(back.json.items.some((i) => i.id === yes.id));
  assert.ok(!back.json.recent.some((i) => i.id === yes.id));
});

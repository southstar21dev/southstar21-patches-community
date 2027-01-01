// SPDX-License-Identifier: AGPL-3.0-or-later
// Who gets in and how much they may send, what the log keeps, how sign-ins end, and what is left of
// a picture: a server as it runs for real (limits on, dashboard closed), and one with a key only
// Cloudflare knows.
//
//   node --test tests/        (PB_BIN=path/to/pocketbase, default .bin/pocketbase)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const pictures = require("./pictures.js");

const ROOT = path.join(__dirname, "..");
const BIN = process.env.PB_BIN || path.join(ROOT, ".bin", "pocketbase");
const REVIEW_KEY = "test-review-key-0123456789abcdefghij";
const ORIGIN_KEY = "only-cloudflare-knows-this-0123456789";
const ADMIN = { identity: "admin@example.com", password: "admin-password-1" };
const started = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The real one, one with its limits off and the dashboard open, and one behind a key. */
let live, open, keyed;

async function start(extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "community-guard-"));
  const port = 24000 + Math.floor(Math.random() * 3000);
  const env = Object.assign({}, process.env, { APP_URL: `http://127.0.0.1:${port}`, REVIEW_KEY }, extra);
  const args = [`--dir=${path.join(dir, "pb_data")}`, `--hooksDir=${path.join(ROOT, "pb_hooks")}`,
    `--migrationsDir=${path.join(ROOT, "pb_migrations")}`];
  execFileSync(BIN, ["migrate", "up", ...args], { env, stdio: "ignore" });
  execFileSync(BIN, ["superuser", "upsert", ADMIN.identity, ADMIN.password, ...args], { env, stdio: "ignore" });
  const server = spawn(BIN, ["serve", `--http=127.0.0.1:${port}`, "--automigrate=false", "--hooksWatch=false", ...args],
    { env, stdio: "ignore" });
  const s = { url: env.APP_URL, dir, server };
  started.push(s);
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(s.url + "/api/health")).ok) break;
    } catch (_) {
      await sleep(100);
    }
  }
  return s;
}

async function call(s, method, route, { token, body, raw, headers, from } = {}) {
  const res = await fetch(s.url + route, {
    method,
    redirect: "manual",
    headers: Object.assign(raw instanceof FormData ? {} : { "Content-Type": "application/json" },
      token ? { Authorization: token } : {}, from ? { "CF-Connecting-IP": from } : {}, headers || {}),
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
    duplex: raw instanceof ReadableStream ? "half" : undefined,
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  let json = null;
  try {
    json = JSON.parse(bytes.toString());
  } catch (_) {
    // A page, a picture or nothing.
  }
  return { status: res.status, json, bytes, text: bytes.toString(), headers: res.headers };
}

const signIn = (s, body, from) => call(s, "POST", "/api/collections/_superusers/auth-with-password", { body, from });

async function account(s, email) {
  if (!s.admin) s.admin = (await signIn(s, ADMIN)).json.token;
  const made = await call(s, "POST", "/api/collections/users/records",
    { token: s.admin, body: { email, password: "unused-password-1", passwordConfirm: "unused-password-1" } });
  const as = await call(s, "POST", `/api/collections/users/impersonate/${made.json.id}`, { token: s.admin, body: { duration: 0 } });
  return { id: made.json.id, token: as.json.token };
}

let n = 0;
const install = () => `guard-install-${String(n++).padStart(6, "0")}`;

function report(shots = []) {
  const form = new FormData();
  form.append("data", new Blob([JSON.stringify({ install: install(), patch: "Navigation bar", title: "Tab bar covers the keyboard",
    what: "It covers the keyboard in every chat." })], { type: "application/json" }));
  for (const [name, bytes] of shots) form.append("shot", new Blob([bytes]), name);
  return form;
}

async function many(times, send) {
  const seen = {};
  for (let i = 0; i < times; i++) {
    const { status } = await send(i);
    seen[status] = (seen[status] || 0) + 1;
  }
  return seen;
}

test.before(async () => {
  live = await start({});
  open = await start({ RATE_LIMITS: "off", DASHBOARD: "on" });
  keyed = await start({ ORIGIN_KEY });
});

test.after(() => {
  for (const s of started) {
    s.server.kill();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("the dashboard is closed unless it's switched on", async () => {
  for (const p of ["/_/", "/_/#/login", "/_/images/logo.svg"]) assert.strictEqual((await call(live, "GET", p)).status, 404, p);
  assert.strictEqual((await signIn(live, ADMIN)).status, 404);
  assert.strictEqual((await call(live, "GET", "/api/collections/_superusers/auth-methods")).status, 404);
  assert.strictEqual((await call(live, "GET", "/api/collections/users/auth-methods")).status, 200, "the apps' sign-in stays");
  assert.strictEqual((await call(open, "GET", "/_/")).status, 200);
});

test("wrong dashboard passwords are counted for everyone together", async () => {
  const s = await start({ DASHBOARD: "on" });
  assert.strictEqual((await signIn(s, ADMIN, "10.9.9.9")).status, 200);
  const id = (await call(s, "GET", "/api/collections/_superusers", { token: (await signIn(s, ADMIN, "10.9.9.8")).json.token })).json.id;
  const seen = await many(30, (i) => call(s, "POST", `/api/collections/${i % 2 ? id : "_superusers"}/auth-with-password`,
    { body: { identity: ADMIN.identity, password: "guess-" + i }, from: "10.0.0." + i }));
  assert.deepStrictEqual(seen, { 400: 20, 429: 10 });
  assert.strictEqual((await signIn(s, ADMIN, "10.9.9.9")).status, 429);
});

test("with a key set, only what comes through Cloudflare gets in", async () => {
  assert.strictEqual((await call(keyed, "GET", "/api/health")).status, 200, "the container's own health check");
  for (const headers of [{}, { "X-Origin-Key": "wrong" }]) {
    assert.strictEqual((await call(keyed, "GET", "/api/community/health", { headers })).status, 403);
    assert.strictEqual((await call(keyed, "GET", "/api/oauth2-redirect?state=a&code=b", { headers })).status, 403);
  }
  assert.strictEqual((await call(keyed, "GET", "/api/community/health", { headers: { "X-Origin-Key": ORIGIN_KEY } })).status, 200);
});

test("one IPv6 line counts as one address, however many it uses", async () => {
  const send = (from) => call(live, "POST", "/api/community/bugs", { raw: report(), from });
  assert.deepStrictEqual(await many(15, (i) => send(`2001:db8:1:2:${i + 1}::${i + 1}`)), { 200: 10, 429: 5 });
  assert.strictEqual((await send("2001:db8:1:3::1")).status, 200, "the neighbours aren't held back");
  assert.deepStrictEqual(await many(12, (i) => send("192.0.2.7")), { 200: 10, 429: 2 });
});

test("the log keeps time, path and status, and nothing of who asked", async () => {
  const secret = "logged-install-0123456789";
  const headers = { "User-Agent": "Dalvik/2.1.0 (Linux; U; Android 17; SM-S948B)", Referer: "https://chat.example/room/42" };
  await call(live, "GET", `/api/community/bugs?install=${secret}`, { headers, from: "198.51.100.7" });
  await call(live, "GET", `/review/bug/abc?sig=${secret}`, { headers });
  // One the limits turn away.
  const seen = await many(70, () => call(live, "GET", `/t/nothing?from=${secret}`, { headers, from: "198.51.100.7" }));
  assert.ok(seen[429] > 0);
  await sleep(4000);
  const db = new DatabaseSync(path.join(live.dir, "pb_data", "auxiliary.db"), { readOnly: true });
  const rows = db.prepare("SELECT message, data FROM _logs").all().map((r) => r.message + " " + r.data);
  db.close();
  assert.ok(rows.some((r) => r.startsWith("GET /api/community/bugs ") && r.includes('"status":200')), rows.slice(0, 5).join("\n"));
  for (const word of [secret, "Dalvik", "chat.example", "198.51.100", "?"]) {
    assert.deepStrictEqual(rows.filter((r) => r.includes(word)).slice(0, 2), [], word);
  }
});

test("nobody sends more than a request needs", async () => {
  const big = JSON.stringify({ install: "x".repeat(100000) });
  const stream = () => new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } });
  for (const route of ["/api/community/themes/abc/add", "/api/collections/themes/records", "/api/collections/users/auth-with-oauth2", "/api/realtime"]) {
    assert.strictEqual((await call(open, "POST", route, { raw: big })).status, 413, route);
  }
  assert.strictEqual((await call(open, "POST", "/api/community/themes/abc/add", { raw: stream() })).status, 413, "without a length too");
  assert.strictEqual((await call(open, "POST", "/api/community/github/webhook", { raw: "x".repeat(2 << 20) })).status, 413);
});

test("pictures are drawn again: no place, no name, nothing hidden", async () => {
  const chunk = pictures.chunk("tEXt", Buffer.from("Comment\0" + pictures.NOTE));
  const sent = await call(open, "POST", "/api/community/bugs", { raw: report([
    ["Anna Smith IMG_2026.png", Buffer.concat([pictures.png(30, 40, { extra: [chunk] }), Buffer.from("<html><script>alert(1)</script>")])],
    ["b.jpg", pictures.jpeg], ["c.webp", pictures.webp], ["d.webp", pictures.losslessWebp]]) });
  assert.strictEqual(sent.status, 200, sent.text);
  await account(open, "pictures@example.com");
  const row = (await call(open, "GET", `/api/collections/bug_reports/records/${sent.json.id}`, { token: open.admin })).json;
  assert.ok(row.shots.every((name) => /^screenshot_\d_[a-z0-9]+\.(png|jpg)$/.test(name)), row.shots.join());
  const item = (await call(open, "GET", "/api/community/review/bugs/queue", { headers: { "X-Review-Key": REVIEW_KEY } })).json.items
    .find((i) => i.id === sent.json.id);
  const out = [];
  for (const url of item.shots) out.push((await call(open, "GET", url.replace(open.url, ""))).bytes);
  for (const b of out) assert.ok(!/52\.5200|Anna|script|Exif/.test(b.toString("latin1")));
  assert.deepStrictEqual([out[0].readUInt32BE(16), out[0].readUInt32BE(20)], [30, 40]);
  const sof = out[1].findIndex((x, i) => x === 0xff && (out[1][i + 1] === 0xc0 || out[1][i + 1] === 0xc2));
  assert.deepStrictEqual([out[1].readUInt16BE(sof + 7), out[1].readUInt16BE(sof + 5)], [16, 24], "a turned photo stands upright");
  const left = fs.readdirSync(path.join(open.dir, "pb_data", "storage")).filter((d) => d.startsWith("redraw_")
    && fs.readdirSync(path.join(open.dir, "pb_data", "storage", d)).length);
  assert.deepStrictEqual(left, [], "nothing left of the ones sent");
});

test("a small file that opens into a huge picture is turned away, and so is half a picture", async () => {
  const bomb = await call(open, "POST", "/api/community/bugs", { raw: report([["a.png", pictures.png(30000, 3000, { noise: false })]]) });
  assert.strictEqual(bomb.status, 400);
  assert.match(bomb.json.message, /too many pixels/);
  for (const bytes of [pictures.png(30, 40).subarray(0, 60), pictures.jpeg.subarray(0, 40), Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")]) {
    assert.strictEqual((await call(open, "POST", "/api/community/bugs", { raw: report([["a.png", bytes]]) })).status, 400);
  }
});

test("a report turned away for its pictures doesn't count as one of the day's", async () => {
  const id = install();
  const send = (bytes) => {
    const form = report([["a.png", bytes]]);
    form.set("data", new Blob([JSON.stringify({ install: id, patch: "Navigation bar", title: "Tab bar covers the keyboard",
      what: "It covers the keyboard in every chat." })], { type: "application/json" }));
    return call(open, "POST", "/api/community/bugs", { raw: form }).then((r) => r.status);
  };
  const broken = pictures.png(30, 40).subarray(0, 60);
  assert.deepStrictEqual([await send(broken), await send(broken), await send(broken)], [400, 400, 400]);
  assert.deepStrictEqual([await send(pictures.jpeg), await send(pictures.jpeg), await send(pictures.jpeg), await send(pictures.jpeg)], [200, 200, 200, 429]);
});

test("signing out ends that sign-in; everywhere ends them all", async () => {
  const a = await account(open, "out@example.com");
  const other = (await call(open, "POST", `/api/collections/users/impersonate/${a.id}`, { token: open.admin, body: { duration: 5000 } })).json.token;
  const third = (await call(open, "POST", `/api/collections/users/impersonate/${a.id}`, { token: open.admin, body: { duration: 9000 } })).json.token;
  const mine = (token) => call(open, "GET", `/api/collections/users/records/${a.id}`, { token }).then((r) => r.status);
  assert.strictEqual((await call(open, "POST", "/api/community/signout", { token: a.token })).status, 200);
  assert.strictEqual(await mine(a.token), 401);
  assert.strictEqual(await mine("Bearer " + a.token), 401);
  assert.strictEqual((await call(open, "DELETE", `/api/collections/users/records/${a.id}`, { token: a.token })).status, 401);
  assert.strictEqual(await mine(other), 200, "the other phone stays signed in");
  const rows = await call(open, "GET", "/api/collections/ended_sessions/records", { token: open.admin });
  assert.ok(!rows.text.includes(a.token) && /^[0-9a-f]{64}$/.test(rows.json.items[0].token), "only a hash is kept");
  assert.strictEqual((await call(open, "GET", "/api/collections/ended_sessions/records")).status, 403);
  assert.strictEqual((await call(open, "POST", "/api/community/signout", { token: other, body: { everywhere: true } })).status, 200);
  const user = await call(open, "GET", `/api/collections/users/records/${a.id}`, { token: third });
  assert.strictEqual(user.json.email, undefined, "a stranger now");
  assert.strictEqual((await call(open, "POST", "/api/community/signout")).status, 401);
});

test("every answer carries the headers that keep it where it belongs", async () => {
  const health = await call(open, "GET", "/api/community/health");
  assert.match(health.headers.get("content-security-policy"), /default-src 'none'/);
  assert.strictEqual(health.headers.get("referrer-policy"), "no-referrer");
  const bugs = await call(open, "GET", "/api/community/bugs", { headers: { "X-Install": install() } });
  assert.strictEqual(bugs.headers.get("cache-control"), "no-store");
  const missing = await call(open, "GET", "/t/nothing");
  assert.match(missing.headers.get("content-security-policy"), /style-src 'unsafe-inline'/);
  assert.ok(!/<script/.test(missing.text));
});

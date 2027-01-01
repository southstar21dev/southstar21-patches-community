// SPDX-License-Identifier: AGPL-3.0-or-later
// Health status messages end to end: PocketBase with this repo's hooks on an empty data folder,
// written as my tracker app would with the review key and read as the app would.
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
const PORT = 21000 + Math.floor(Math.random() * 1000);
const URL = `http://127.0.0.1:${PORT}`;
const REVIEW_KEY = "test-review-key-0123456789abcdefghij";
const KEY = { "X-Review-Key": REVIEW_KEY };

let server;
let dir;
let admin;

async function api(method, route, { token, body, headers } = {}) {
  const res = await fetch(URL + route, {
    method,
    headers: Object.assign({ "Content-Type": "application/json" }, token ? { Authorization: token } : {}, headers || {}),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {
    // Empty.
  }
  return { status: res.status, json, text, headers: res.headers };
}

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "community-health-"));
  const env = Object.assign({}, process.env, { DASHBOARD: "on", APP_URL: URL, RATE_LIMITS: "off", REVIEW_KEY: REVIEW_KEY });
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

test("writing needs the review key; the collection is closed to everyone else", async () => {
  const body = { patch: "Liquid Glass", part: "Reels glass", level: "known_issue", message: "Hi", active: true };
  assert.strictEqual((await api("GET", "/api/community/review/health")).status, 401);
  assert.strictEqual((await api("GET", "/api/community/review/health", { headers: { "X-Review-Key": "wrong" } })).status, 401);
  assert.strictEqual((await api("POST", "/api/community/review/health", { body })).status, 401);
  assert.strictEqual((await api("POST", "/api/community/review/health", { body, token: admin })).status, 401,
    "the dashboard's token isn't the key");
  assert.strictEqual((await api("POST", "/api/collections/health_status/records", { body })).status, 403);
  assert.strictEqual((await api("GET", "/api/collections/health_status/records")).status, 403);
  assert.strictEqual((await api("DELETE", "/api/community/review/health/nonexistent00000")).status, 401);
});

test("messages: written, changed, switched and deleted; the app sees only the ones on", async () => {
  const created = await api("POST", "/api/community/review/health", {
    headers: KEY,
    body: {
      patch: " Liquid Glass ", part: "Reels glass", level: "known_issue",
      message: "Known issue on this build,\n a fix is coming.", min_build: 386314341, max_build: 0, active: true,
    },
  });
  assert.strictEqual(created.status, 200, created.text);
  const reels = created.json;
  assert.match(reels.id, /^[a-z0-9]{15}$/);
  assert.strictEqual(reels.patch, "Liquid Glass");
  assert.strictEqual(reels.message, "Known issue on this build, a fix is coming.");
  assert.strictEqual(reels.min_build, 386314341);
  assert.strictEqual(reels.max_build, 0);
  assert.strictEqual(reels.active, true);
  assert.match(reels.updated, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);

  const off = (await api("POST", "/api/community/review/health", {
    headers: KEY, body: { patch: "Look", part: "", message: "Fonts load slowly on first start." },
  })).json;
  assert.strictEqual(off.level, "info", "info when no level is sent");
  assert.strictEqual(off.active, false, "off until switched on");
  assert.strictEqual(off.part, "", "the whole patch");

  const pub = await api("GET", "/api/community/health");
  assert.strictEqual(pub.status, 200, pub.text);
  assert.match(pub.headers.get("cache-control"), /max-age=300/);
  assert.deepStrictEqual(pub.json.items.map((i) => i.id), [reels.id]);
  assert.deepStrictEqual(Object.keys(pub.json.items[0]).sort(),
    ["id", "level", "max_build", "message", "min_build", "part", "patch", "updated"]);

  const changed = await api("POST", `/api/community/review/health/${reels.id}`, {
    headers: KEY, body: { level: "fixing", max_build: 386314399 },
  });
  assert.strictEqual(changed.status, 200, changed.text);
  assert.strictEqual(changed.json.level, "fixing");
  assert.strictEqual(changed.json.message, reels.message, "fields not sent stay");
  assert.strictEqual(changed.json.max_build, 386314399);

  await api("POST", `/api/community/review/health/${off.id}`, { headers: KEY, body: { active: true } });
  await api("POST", `/api/community/review/health/${reels.id}`, { headers: KEY, body: { active: false } });
  assert.deepStrictEqual((await api("GET", "/api/community/health")).json.items.map((i) => i.id), [off.id]);

  const listed = await api("GET", "/api/community/review/health", { headers: KEY });
  assert.strictEqual(listed.status, 200, listed.text);
  assert.deepStrictEqual(listed.json.levels, ["info", "known_issue", "fixing", "fixed"]);
  assert.deepStrictEqual(listed.json.items.map((i) => i.id).sort(), [off.id, reels.id].sort(), "on and off");
  const glass = listed.json.features.find((f) => f.patch === "Liquid Glass");
  assert.ok(glass.parts.includes("Reels glass"));

  const custom = (await api("POST", "/api/community/review/health", {
    headers: KEY, body: { patch: "Community", part: "Themes", level: "fixed", message: "Fixed in v1.8.0.", active: true },
  })).json;
  const again = await api("GET", "/api/community/review/health", { headers: KEY });
  assert.deepStrictEqual(again.json.features.find((f) => f.patch === "Community"), { patch: "Community", parts: ["Themes"] },
    "a part the registry doesn't know is listed too");

  assert.strictEqual((await api("DELETE", `/api/community/review/health/${custom.id}`, { headers: KEY })).status, 204);
  assert.strictEqual((await api("DELETE", `/api/community/review/health/${custom.id}`, { headers: KEY })).status, 404);
  assert.strictEqual((await api("POST", `/api/community/review/health/${custom.id}`, { headers: KEY, body: {} })).status, 404);
  assert.ok(!(await api("GET", "/api/community/health")).json.items.some((i) => i.id === custom.id));
});

test("messages are checked", async () => {
  const send = (body) => api("POST", "/api/community/review/health", { headers: KEY, body });
  const ok = { patch: "Look", part: "Font", level: "info", message: "Hello" };
  assert.strictEqual((await send(Object.assign({}, ok, { patch: " " }))).status, 400);
  assert.strictEqual((await send(Object.assign({}, ok, { message: "" }))).status, 400);
  assert.strictEqual((await send(Object.assign({}, ok, { message: "x".repeat(301) }))).status, 400);
  assert.strictEqual((await send(Object.assign({}, ok, { patch: "x".repeat(61) }))).status, 400);
  assert.strictEqual((await send(Object.assign({}, ok, { part: "x".repeat(81) }))).status, 400);
  assert.strictEqual((await send(Object.assign({}, ok, { level: "broken" }))).status, 400);
  assert.strictEqual((await send(Object.assign({}, ok, { min_build: -1 }))).status, 400);
  assert.strictEqual((await send(Object.assign({}, ok, { min_build: 1.5 }))).status, 400);
  assert.strictEqual((await send(Object.assign({}, ok, { min_build: "abc" }))).status, 400);
  const backwards = await send(Object.assign({}, ok, { min_build: 20, max_build: 10 }));
  assert.strictEqual(backwards.status, 400);
  assert.strictEqual(backwards.json.message, "The first build is above the last.");
  const made = await send(Object.assign({}, ok, { min_build: null, active: "yes" }));
  assert.strictEqual(made.status, 200, made.text);
  assert.strictEqual(made.json.min_build, 0);
  assert.strictEqual(made.json.active, false, "only true switches it on");
  const bad = await api("POST", `/api/community/review/health/${made.json.id}`, { headers: KEY, body: { level: "nope" } });
  assert.strictEqual(bad.status, 400);
  const kept = (await api("GET", "/api/community/review/health", { headers: KEY })).json.items.find((i) => i.id === made.json.id);
  assert.strictEqual(kept.level, "info", "a refused change changes nothing");
});

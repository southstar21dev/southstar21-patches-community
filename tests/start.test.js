// SPDX-License-Identifier: AGPL-3.0-or-later
// What the server does when it starts: the settings it refuses, installs hashed with a key, and the
// way back. And the last small doors: handles, what others see of you, review links.
//
//   node --test tests/        (PB_BIN=path/to/pocketbase, default .bin/pocketbase)
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");

const ROOT = path.join(__dirname, "..");
const BIN = process.env.PB_BIN || path.join(ROOT, ".bin", "pocketbase");
const REVIEW_KEY = "test-review-key-0123456789abcdefghij";
const HASH_KEY = "test-hash-key-0123456789abcdefghijkl";
const PORT = 27000 + Math.floor(Math.random() * 1000);
const HERE = `http://127.0.0.1:${PORT}`;
const INSTALL = "start-install-000001";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "community-start-"));
const args = [`--dir=${path.join(dir, "pb_data")}`, `--hooksDir=${path.join(ROOT, "pb_hooks")}`,
  `--migrationsDir=${path.join(ROOT, "pb_migrations")}`];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;

const environment = (extra) => Object.assign({}, process.env, { APP_URL: HERE, RATE_LIMITS: "off", DASHBOARD: "on", REVIEW_KEY }, extra);

async function stop() {
  if (!server) return;
  const gone = new Promise((r) => server.once("exit", r));
  server.kill();
  await gone;
  server = null;
}

/** Starts it; the answer is what it said when it stopped by itself, or "" when it's up. */
async function start(extra) {
  await stop();
  const child = spawn(BIN, ["serve", `--http=127.0.0.1:${PORT}`, "--automigrate=false", "--hooksWatch=false", ...args],
    { env: environment(extra), stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  child.stdout.on("data", (d) => (said += d));
  child.stderr.on("data", (d) => (said += d));
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) return said || "stopped";
    try {
      if ((await fetch(HERE + "/api/health")).ok) {
        server = child;
        return "";
      }
    } catch (_) {
      await sleep(100);
    }
  }
  child.kill();
  return "never came up";
}

async function api(method, route, { token, body, headers } = {}) {
  const res = await fetch(HERE + route, {
    method,
    headers: Object.assign({ "Content-Type": "application/json" }, token ? { Authorization: token } : {}, headers || {}),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {
    // A page.
  }
  return { status: res.status, json, text };
}

function rows(sql, file = "data.db") {
  const db = new DatabaseSync(path.join(dir, "pb_data", file), { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

const signInAdmin = async () => (await api("POST", "/api/collections/_superusers/auth-with-password",
  { body: { identity: "admin@example.com", password: "admin-password-1" } })).json.token;

async function account(admin, email) {
  const made = await api("POST", "/api/collections/users/records",
    { token: admin, body: { email, password: "unused-password-1", passwordConfirm: "unused-password-1" } });
  return { id: made.json.id, token: (await api("POST", `/api/collections/users/impersonate/${made.json.id}`, { token: admin, body: {} })).json.token };
}

const mine = async () => (await api("GET", "/api/community/bugs", { headers: { "X-Install": INSTALL } })).json.items.length;

test.before(() => {
  for (const command of [["migrate", "up"], ["superuser", "upsert", "admin@example.com", "admin-password-1"]]) {
    const done = spawnSync(BIN, [...command, ...args], { env: environment() });
    assert.strictEqual(done.status, 0, String(done.stderr));
  }
});

test.after(async () => {
  await stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("settings that would leave it open keep it off", async () => {
  const live = { APP_URL: "https://patches.example.com", RATE_LIMITS: "" };
  for (const [wrong, why] of [
    [{ APP_URL: "https://patches.example.com" }, /RATE_LIMITS/],
    [{ APP_URL: "" }, /APP_URL/],
    [{ APP_URL: "http://patches.example.com", RATE_LIMITS: "" }, /https/],
    [Object.assign({ GITHUB_API_URL: "http://127.0.0.1:1" }, live), /GITHUB_API_URL/],
    [Object.assign({ ORIGIN_KEY: "short" }, live), /ORIGIN_KEY/],
    [Object.assign({ HASH_KEY: "short" }, live), /HASH_KEY/],
  ]) {
    assert.match(await start(wrong), why);
  }
  assert.strictEqual(await start(live), "", "as it runs for real, nothing new set");
});

test("installs get a key: old rows are made over once, nobody loses anything, and there's a way back until then", async () => {
  assert.strictEqual(await start(), "");
  const admin = await signInAdmin();
  const creator = await account(admin, "creator@example.com");
  const theme = await api("POST", "/api/collections/themes/records",
    { token: creator.token, body: { name: "Keyed", code: "SS21-G1-Q900-1PMQ-0NM5-Q8Q" } });
  assert.strictEqual(theme.status, 200, theme.text);
  await api("PATCH", `/api/collections/themes/records/${theme.json.id}`, { token: admin, body: { status: "approved" } });
  const act = (what, install) => api("POST", `/api/community/themes/${theme.json.id}/${what}`, { body: { install, reason: "other" } });
  assert.ok((await act("add", INSTALL)).status < 300);
  assert.ok((await act("report", INSTALL)).status < 300);
  const sent = await api("POST", "/api/community/bugs", { body: { install: INSTALL, patch: "Navigation bar",
    title: "Tab bar covers the keyboard", what: "It covers the keyboard in every chat." } });
  assert.strictEqual(sent.status, 200, sent.text);
  const all = "SELECT install FROM adds UNION ALL SELECT install FROM reports UNION ALL SELECT install FROM bug_reports";
  assert.strictEqual(new Set(rows(all).map((r) => r.install)).size, 1, "without a key, one hash for all three");

  // The way back, and forth again: twice, as a restart would.
  await stop();
  const count = () => ["users", "themes", "adds", "reports", "bug_reports"].map((name) => rows(`SELECT count(*) n FROM ${name}`)[0].n);
  const before = count();
  const migrate = (extra, ...command) => spawnSync(BIN, ["migrate", ...command, ...args], { env: environment(extra), input: "y\n" });
  assert.strictEqual(migrate({}, "down", "4").status, 0);
  assert.deepStrictEqual(rows("SELECT name FROM sqlite_master WHERE name IN ('ended_sessions', 'issue_removals', 'same_here', 'issue_notes')"), []);
  assert.deepStrictEqual(count(), before);
  for (let i = 0; i < 2; i++) assert.strictEqual(migrate({}, "up").status, 0);
  assert.deepStrictEqual(count(), before);

  assert.strictEqual(await start({ HASH_KEY }), "");
  const once = rows(all).map((r) => r.install);
  assert.strictEqual(new Set(once).size, 3, "with one, nothing says they came from one phone");
  assert.strictEqual(await mine(), 1, "its report is still found");
  await act("add", INSTALL);
  await act("report", INSTALL);
  assert.strictEqual(rows(all).length, 3, "and it still counts once");
  await act("add", "start-install-000002");
  assert.strictEqual(await start({ HASH_KEY }), "");
  assert.deepStrictEqual(rows(all).map((r) => r.install).filter((h) => once.includes(h)).length, 3, "made over once only");
  assert.strictEqual(await mine(), 1);

  await stop();
  const back = migrate({ HASH_KEY }, "down", "2");
  assert.match(String(back.stdout) + back.stderr, /HASH_KEY was used/, "no way back that would lose who sent what");
  assert.match(await start(), /HASH_KEY is missing/);
  assert.strictEqual(await start({ HASH_KEY }), "", "and with it again, all is well");
});

test("a handle can't pass for me or for someone in charge", async () => {
  assert.strictEqual(await start({ HASH_KEY }), "");
  const admin = await signInAdmin();
  const a = await account(admin, "handles@example.com");
  const rename = (token, handle) => api("PATCH", `/api/collections/users/records/${a.id}`, { token, body: { handle } });
  for (const handle of ["southstar21", "southstar_21", "s0uthstar21", "admin", "support", "morphe"]) {
    const r = await rename(a.token, handle);
    assert.strictEqual(r.status, 400, handle);
    assert.match(r.json.data.handle.code, /unique/, "the apps say: That name is taken");
  }
  assert.strictEqual((await rename(a.token, "helper")).status, 200);
  assert.strictEqual((await rename(admin, "southstar21")).status, 200, "I can, in the dashboard");
  const avatar = await api("PATCH", `/api/collections/users/records/${a.id}`, { token: a.token, body: { avatar: 3 } });
  assert.strictEqual(avatar.status, 200, "who has one keeps it, and can still change the rest");

  const seen = (await api("GET", `/api/collections/users/records/${a.id}`)).json;
  assert.deepStrictEqual(Object.keys(seen).filter((k) => /mail|verified|updated|signed/.test(k)), []);
  assert.ok(seen.created && seen.handle);
});

test("review links end after a week, and decisions are logged without names", async () => {
  const key = { "X-Review-Key": REVIEW_KEY };
  const item = (await api("GET", "/api/community/review/bugs/queue", { headers: key })).json.items[0];
  const link = item.preview.replace(/^https?:\/\/[^/]+/, "");
  assert.strictEqual((await api("GET", link)).status, 200);
  const sign = (seconds) => {
    const until = Math.floor(Date.now() / 1000 + seconds).toString(16).padStart(8, "0");
    return until + crypto.createHmac("sha256", REVIEW_KEY).update(`review-bug:${item.id}:${until}`).digest("hex").substring(0, 24);
  };
  const open = (sig) => api("GET", link.replace(/sig=.*/, "sig=" + sig)).then((r) => r.status);
  assert.strictEqual(await open(sign(60)), 200);
  assert.strictEqual(await open(sign(-60)), 404, "over");
  assert.strictEqual(await open("ffffffff" + sign(60).substring(8)), 404, "made longer by hand");

  assert.strictEqual((await api("POST", `/api/community/review/bugs/${item.id}`, { headers: key, body: { decision: "reject" } })).status, 200);
  await sleep(4000);
  const log = rows("SELECT message, data FROM _logs WHERE message = 'Reviewed'", "auxiliary.db");
  assert.ok(log.some((r) => r.data.includes(item.id) && r.data.includes("reject")));
  assert.ok(!log.some((r) => r.data.includes("keyboard")));
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// The status route end to end: PocketBase with this repo's hooks on an empty data folder.
//
//   node --test tests/*.test.js        (PB_BIN=path/to/pocketbase, default .bin/pocketbase)
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const buildcode = require("../pb_hooks/buildcode.js");

const BIN = process.env.PB_BIN || path.join(ROOT, ".bin", "pocketbase");
const PORT = 25000 + Math.floor(Math.random() * 900);
const URL = `http://127.0.0.1:${PORT}`;
const REVIEW_KEY = "test-review-key-0123456789abcdefghij";
const KEY = { "X-Review-Key": REVIEW_KEY };
const SECRET = "test-webhook-secret";

let server;
let dir;
let admin;

async function api(method, route, { token, body, headers, raw } = {}) {
  const res = await fetch(URL + route, {
    method,
    headers: Object.assign({ "Content-Type": "application/json" }, token ? { Authorization: token } : {}, headers || {}),
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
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

async function record(collection, body) {
  const made = await api("POST", `/api/collections/${collection}/records`, { token: admin, body });
  assert.strictEqual(made.status, 200, made.text);
  return made.json;
}

const status = () => api("GET", "/api/community/review/status", { headers: KEY });

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "community-status-"));
  const env = Object.assign({}, process.env, {
    DASHBOARD: "on", APP_URL: URL, RATE_LIMITS: "off", REVIEW_KEY, GITHUB_TOKEN: "", GITHUB_WEBHOOK_SECRET: SECRET, SOURCE_COMMIT: "abc123",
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
  fs.rmSync(dir, { recursive: true, force: true });
});

test("only the review key reads it", async () => {
  assert.strictEqual((await api("GET", "/api/community/review/status")).status, 401);
  const wrong = await api("GET", "/api/community/review/status", { headers: { "X-Review-Key": "x".repeat(40) } });
  assert.strictEqual(wrong.status, 401);
});

test("an empty server: nothing waits, and nothing has run yet", async () => {
  const r = await status();
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.headers.get("cache-control"), "no-store");
  const s = r.json;
  assert.match(s.version.pocketbase, /^\d+\.\d+\.\d+$/);
  assert.strictEqual(s.version.commit, "abc123");
  assert.deepStrictEqual(s.waiting, { themes: 0, reports: 0, oldest: "" });
  assert.deepStrictEqual(s.stuck, { count: 0, oldest: "", error: "" });
  assert.deepStrictEqual(s.github, { token: false, webhook: true });
  assert.strictEqual(s.last_webhook, "");
  assert.deepStrictEqual(s.jobs.map((j) => j.name), ["bug-publish", "bug-cleanup", "theme-of-the-month"]);
  assert.ok(s.jobs.every((j) => j.last === ""));
  assert.ok(s.database.data_bytes > 0);
  assert.ok(s.disk.total_bytes > s.disk.free_bytes);
  assert.deepStrictEqual(s.reported, []);
});

test("waiting and stuck reports, and reported themes, without anyone's data", async () => {
  const email = "person@example.com";
  const user = await record("users", { email, password: "unused-password-1", passwordConfirm: "unused-password-1" });
  const theme = await record("themes", { name: "Neon", code: buildcode.encode({}), creator: user.id, status: "approved" });
  await record("themes", { name: "Waiting", code: buildcode.encode({ blur_radius: 9 }), creator: user.id, status: "pending" });
  const installs = [1, 2, 3].map(() => crypto.randomBytes(32).toString("hex"));
  for (const [i, install] of installs.entries()) {
    await record("reports", { theme: theme.id, install, reason: i < 2 ? "Offensive name" : "Spam" });
  }
  const bug = (extra) => Object.assign({ install: installs[0], app: "instagram", kind: "bug", patch: "Look", title: "A private title here",
    what: "A private description", state: "checking" }, extra);
  await record("bug_reports", bug({}));
  await record("bug_reports", bug({ state: "approved", error: "Making the issue failed with 503" }));
  await record("bug_reports", bug({ state: "open", issue: 7 }));

  const r = await status();
  const s = r.json;
  assert.strictEqual(s.waiting.themes, 1);
  assert.strictEqual(s.waiting.reports, 1);
  assert.match(s.waiting.oldest, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.strictEqual(s.stuck.count, 1);
  assert.strictEqual(s.stuck.error, "Making the issue failed with 503");
  assert.strictEqual(s.reported.length, 1);
  assert.strictEqual(s.reported[0].name, "Neon");
  assert.strictEqual(s.reported[0].count, 3);
  assert.deepStrictEqual(s.reported[0].reasons.map((x) => `${x.reason}:${x.count}`).sort(), ["Offensive name:2", "Spam:1"]);
  for (const secret of [email, user.id, "A private", ...installs, REVIEW_KEY, SECRET]) {
    assert.ok(!r.text.includes(secret), "leaked: " + secret);
  }
});

test("the last webhook is noted, only when its signature is right", async () => {
  const raw = JSON.stringify({ zen: "hello" });
  const send = (secret) => api("POST", "/api/community/github/webhook", {
    raw,
    headers: { "X-GitHub-Event": "ping", "X-Hub-Signature-256": "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex") },
  });
  assert.notStrictEqual((await send("wrong")).status, 200);
  assert.strictEqual((await status()).json.last_webhook, "");
  const ok = await send(SECRET);
  assert.ok(ok.status < 300, ok.text);
  assert.match((await status()).json.last_webhook, /^\d{4}-\d\d-\d\dT/);
});

test("a scheduled job's run is noted", async () => {
  const run = await api("POST", "/api/crons/bug-publish", { token: admin, body: {} });
  assert.strictEqual(run.status, 204, run.text);
  let last = "";
  for (let i = 0; i < 50 && !last; i++) {
    await new Promise((r) => setTimeout(r, 100));
    last = (await status()).json.jobs.find((j) => j.name === "bug-publish").last;
  }
  assert.match(last, /^\d{4}-\d\d-\d\dT/);
});

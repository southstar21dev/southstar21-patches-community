// SPDX-License-Identifier: AGPL-3.0-or-later
// Bug reports end to end: PocketBase with this repo's hooks on an empty data folder, and a
// stand-in GitHub (github-mock.js) for the issues, labels, uploads and the webhook.
//
//   node --test tests/        (PB_BIN=path/to/pocketbase, default .bin/pocketbase)
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const mock = require("./github-mock.js");
const pictures = require("./pictures.js");

const ROOT = path.join(__dirname, "..");
const BIN = process.env.PB_BIN || path.join(ROOT, ".bin", "pocketbase");
const SECRET = "test-webhook-secret";
const REVIEW_KEY = "test-review-key-0123456789abcdefghij";

let github;
/** The server that waits for my OK, and one with BUG_REVIEW=off. */
let pb;
let quick;
const dirs = [];
const servers = [];

/** One after the other, in a range no other test file uses: two servers never get the same. */
let nextPort = 26000 + 50 * Math.floor(Math.random() * 40);

async function startServer(extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "community-bugs-"));
  dirs.push(dir);
  const port = nextPort++;
  const url = `http://127.0.0.1:${port}`;
  const env = Object.assign({}, process.env, {
    DASHBOARD: "on",
    APP_URL: url,
    RATE_LIMITS: "off",
    REVIEW_KEY: REVIEW_KEY,
    GITHUB_TOKEN: mock.TOKEN,
    GITHUB_REPO: mock.REPO,
    GITHUB_WEBHOOK_SECRET: SECRET,
    GITHUB_BOT_LOGIN: mock.BOT,
    GITHUB_API_URL: github.url,
    GITHUB_UPLOADS_URL: github.url,
  }, extra);
  const args = [`--dir=${path.join(dir, "pb_data")}`, `--hooksDir=${path.join(ROOT, "pb_hooks")}`,
    `--migrationsDir=${path.join(ROOT, "pb_migrations")}`];
  execFileSync(BIN, ["migrate", "up", ...args], { env, stdio: "ignore" });
  execFileSync(BIN, ["superuser", "upsert", "admin@example.com", "admin-password-1", ...args], { env, stdio: "ignore" });
  const server = spawn(BIN, ["serve", `--http=127.0.0.1:${port}`, "--automigrate=false", "--hooksWatch=false", ...args],
    { env, stdio: "ignore" });
  servers.push(server);
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url + "/api/health")).ok) break;
    } catch (_) {
      // Not up yet.
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const s = { url };
  const auth = await call(s, "POST", "/api/collections/_superusers/auth-with-password", {
    body: { identity: "admin@example.com", password: "admin-password-1" },
  });
  s.admin = auth.json.token;
  return s;
}

async function call(s, method, route, { token, body, headers, raw } = {}) {
  const res = await fetch(s.url + route, {
    method,
    headers: Object.assign(raw ? {} : { "Content-Type": "application/json" }, token ? { Authorization: token } : {}, headers || {}),
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {
    // Empty.
  }
  return { status: res.status, json, text };
}

/** A multipart body as the app sends it: "data" as an application/json part without a file name. */
function multipart(data, shots) {
  const boundary = "----bugtest" + crypto.randomBytes(8).toString("hex");
  const parts = [Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="data"\r\n` +
    `Content-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(data)}\r\n`)];
  (shots || []).forEach((shot, i) => {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="shot"; filename="${shot.name || `shot${i}.png`}"\r\n` +
      `Content-Type: ${shot.type || "image/png"}\r\n\r\n`), shot.bytes, Buffer.from("\r\n"));
  });
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` };
}

function sendReport(s, data, { token, shots } = {}) {
  const form = multipart(data, shots);
  return call(s, "POST", "/api/community/bugs", { token, raw: form.body, headers: { "Content-Type": form.type } });
}

const png = () => pictures.png(30, 40);
const jpeg = () => pictures.jpeg;

let installs = 0;
/** A new install id, so each test has its own 3 a day. */
function install() {
  installs++;
  return "bug-install-" + String(installs).padStart(6, "0") + crypto.randomBytes(3).toString("hex");
}

function report(extra) {
  return Object.assign({
    install: install(),
    patch: "Navigation bar",
    title: "Bar flickers when I open Reels",
    what: "The bar flashes white for a moment every time I tap Reels. It should stay glass.",
    steps: "1. Open the home feed\n2. Tap Reels\n3. The bar flashes white",
    phone: { app: "Instagram 457.0.0.55.73", patches: "v1.8.0-dev.9", model: "Samsung Galaxy S26 Ultra", android: "Android 16" },
    settings: [["Style", "Liquid Glass"], ["Frost", "62"], ["Tabs", "Home | Reels"]],
    patches: ["Liquid Glass", "Conscious gate"],
    others: [
      { name: "Piko", sent: true, settings: [["AMOLED theme", "On", false], ["Hide tab bar reels", "On", "clash"]] },
      { name: "HushGram", sent: false, settings: [] },
    ],
    mention: false,
  }, extra);
}

/** A signed-in account, as Google or GitHub sign-in would make one; [githubId] links GitHub. */
async function account(s, email, provider, providerId) {
  const made = await call(s, "POST", "/api/collections/users/records", {
    token: s.admin,
    body: { email, password: "unused-password-1", passwordConfirm: "unused-password-1" },
  });
  assert.strictEqual(made.status, 200, made.text);
  if (provider) {
    const users = await call(s, "GET", "/api/collections/users", { token: s.admin });
    const linked = await call(s, "POST", "/api/collections/_externalAuths/records", {
      token: s.admin,
      body: { collectionRef: users.json.id, recordRef: made.json.id, provider, providerId },
    });
    assert.strictEqual(linked.status, 200, linked.text);
  }
  const as = await call(s, "POST", `/api/collections/users/impersonate/${made.json.id}`, { token: s.admin, body: {} });
  assert.strictEqual(as.status, 200, as.text);
  return { id: made.json.id, token: as.json.token };
}

function approve(s, id) {
  return call(s, "PATCH", `/api/collections/bug_reports/records/${id}`, { token: s.admin, body: { state: "approved" } });
}

function signed(payload, secret) {
  const raw = JSON.stringify(payload);
  return { raw, sig: "sha256=" + crypto.createHmac("sha256", secret || SECRET).update(raw).digest("hex") };
}

function hook(s, event, payload, { sig, secret } = {}) {
  const body = signed(payload, secret);
  return call(s, "POST", "/api/community/github/webhook", {
    raw: body.raw,
    headers: { "Content-Type": "application/json", "X-GitHub-Event": event, "X-Hub-Signature-256": sig === undefined ? body.sig : sig },
  });
}

const repository = { full_name: mock.REPO };

/** A report's answer: what it always had, and "app" and "kind". */
const REPORT_KEYS = ["app", "closed", "created", "fixedIn", "id", "issue", "kind", "patch", "published",
  "replies", "state", "title", "updated", "url"];

test.before(async () => {
  github = await mock.start();
  pb = await startServer({});
  quick = await startServer({ BUG_REVIEW: "off" });
});

test.after(() => {
  for (const s of servers) s.kill();
  if (github) github.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test("a report waits for review, keeps its screenshots, and never shows the install", async () => {
  const data = report();
  const shots = [{ bytes: png(), type: "image/png", name: "a.png" }, { bytes: jpeg(), type: "image/jpeg", name: "b.jpg" }];
  const before = github.state.issues.size;
  const sent = await sendReport(pb, data, { shots });
  assert.strictEqual(sent.status, 200, sent.text);
  const r = sent.json;
  assert.deepStrictEqual(Object.keys(r).sort(), REPORT_KEYS);
  assert.strictEqual(r.state, "checking");
  assert.strictEqual(r.issue, 0);
  assert.strictEqual(r.url, "");
  assert.strictEqual(r.title, data.title);
  assert.strictEqual(r.patch, "Navigation bar");
  assert.match(r.created, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.strictEqual(r.published, "");
  assert.deepStrictEqual(r.replies, []);
  assert.ok(!sent.text.includes(data.install));
  assert.strictEqual(github.state.issues.size, before, "nothing on GitHub before my OK");

  const stored = await call(pb, "GET", `/api/collections/bug_reports/records/${r.id}`, { token: pb.admin });
  assert.match(stored.json.install, /^[0-9a-f]{64}$/);
  assert.strictEqual(stored.json.shots.length, 2);
  assert.strictEqual(stored.json.details.phone.model, "Samsung Galaxy S26 Ultra");
  assert.strictEqual(stored.json.mention_login, "");

  // Not for anyone but the server.
  assert.strictEqual((await call(pb, "GET", "/api/collections/bug_reports/records")).status, 403);
  assert.strictEqual((await call(pb, "GET", `/api/collections/bug_reports/records/${r.id}`)).status, 403);

  // A plain JSON body works too (no screenshots), and the data part as a file.
  const plain = await call(pb, "POST", "/api/community/bugs", { body: report() });
  assert.strictEqual(plain.status, 200, plain.text);
  const form = new FormData();
  form.append("data", new Blob([JSON.stringify(report())], { type: "application/json" }), "data.json");
  const asFile = await fetch(pb.url + "/api/community/bugs", { method: "POST", body: form });
  assert.strictEqual(asFile.status, 200, await asFile.text());
});

test("limits are worded for people", async () => {
  const cases = [
    [{ title: "Hi" }, "Say what goes wrong and where, in at least 3 words, like “Tab bar covers the keyboard”."],
    [{ title: "Button" }, "Say what goes wrong and where, in at least 3 words, like “Tab bar covers the keyboard”."],
    [{ title: "Bar - broken !!" }, "Say what goes wrong and where, in at least 3 words, like “Tab bar covers the keyboard”."],
    [{ title: "Bar is off" }, "Say what goes wrong and where, in at least 3 words, like “Tab bar covers the keyboard”."],
    [{ title: "x".repeat(121) }, "Keep the title to 120 characters."],
    [{ what: "Broken" }, "Say what happened in at least 10 characters."],
    [{ what: "x".repeat(4001) }, "Keep “What happened” to 4,000 characters."],
    [{ steps: "x".repeat(4001) }, "Keep the steps to 4,000 characters."],
    [{ patch: "" }, "Pick the patch the bug is in."],
    [{ patch: "x".repeat(61) }, "That patch name is too long: 60 characters at most."],
    [{ settings: Array.from({ length: 81 }, () => ["A", "B"]) }, "There are too many settings to send: 80 at most."],
    [{ settings: [["Style", "x".repeat(121)]] }, "A setting is too long to send: 120 characters at most."],
    [{ install: "short" }, "Missing or malformed install id."],
  ];
  for (const [change, message] of cases) {
    const res = await sendReport(pb, report(change));
    assert.strictEqual(res.status, 400, JSON.stringify(change).substring(0, 80));
    assert.strictEqual(res.json.message, message);
  }
  const five = Array.from({ length: 5 }, () => ({ bytes: png() }));
  assert.strictEqual((await sendReport(pb, report(), { shots: five })).json.message, "Add 4 screenshots at most.");
  const text = await sendReport(pb, report(), { shots: [{ bytes: Buffer.from("just some text, not a picture"), type: "image/png" }] });
  assert.strictEqual(text.json.message, "Screenshots must be PNG, JPEG or WebP images.");
  const big = await sendReport(pb, report(), { shots: [{ bytes: pictures.png(2000, 2000) }] });
  assert.strictEqual(big.status, 400);
  assert.strictEqual(big.json.message, "Each screenshot can be 10 MB at most.");
});

test("four screenshots of nearly 10 MB each fit in one report", async () => {
  const shots = Array.from({ length: 4 }, () => ({ bytes: pictures.png(1860, 1860) }));
  const sent = await sendReport(pb, report(), { shots });
  assert.strictEqual(sent.status, 200, sent.text);
  const stored = await call(pb, "GET", `/api/collections/bug_reports/records/${sent.json.id}`, { token: pb.admin });
  assert.strictEqual(stored.json.shots.length, 4);
});

test("3 reports per install a day, deleted ones included", async () => {
  const id = install();
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const res = await sendReport(pb, report({ install: id, title: `Report number ${i}` }));
    assert.strictEqual(res.status, 200, res.text);
    ids.push(res.json.id);
  }
  const fourth = await sendReport(pb, report({ install: id }));
  assert.strictEqual(fourth.status, 429);
  assert.strictEqual(fourth.json.message, "You've sent 3 reports today. Try again tomorrow.");
  assert.strictEqual((await call(pb, "DELETE", `/api/community/bugs/${ids[0]}?install=${id}`)).status, 204);
  assert.strictEqual((await sendReport(pb, report({ install: id }))).status, 429);
  assert.strictEqual((await sendReport(pb, report())).status, 200, "another install has its own");
});

test("your reports: by install or account, nobody else's", async () => {
  const mine = install();
  const theirs = install();
  const user = await account(pb, "lists@example.com");
  const a = (await sendReport(pb, report({ install: mine, title: "First of mine" }))).json;
  const b = (await sendReport(pb, report({ install: mine, title: "Second of mine" }))).json;
  const c = (await sendReport(pb, report({ install: theirs, title: "From my other phone" }), { token: user.token })).json;
  const other = (await sendReport(pb, report({ install: theirs, title: "Not signed in" }))).json;

  const list = await call(pb, "GET", `/api/community/bugs?install=${mine}`);
  assert.strictEqual(list.status, 200, list.text);
  assert.deepStrictEqual(list.json.items.map((r) => r.id), [b.id, a.id], "newest first");
  const signedIn = await call(pb, "GET", `/api/community/bugs?install=${mine}`, { token: user.token });
  assert.deepStrictEqual(signedIn.json.items.map((r) => r.id).sort(), [a.id, b.id, c.id].sort());
  assert.ok(!signedIn.text.includes(user.id), "never the account");
  assert.strictEqual((await call(pb, "GET", "/api/community/bugs")).status, 400);
  assert.strictEqual((await call(pb, "GET", "/api/community/bugs", { token: user.token })).json.items.length, 1);

  assert.strictEqual((await call(pb, "GET", `/api/community/bugs/${a.id}?install=${mine}`)).json.title, "First of mine");
  assert.strictEqual((await call(pb, "GET", `/api/community/bugs/${a.id}?install=${theirs}`)).status, 404);
  assert.strictEqual((await call(pb, "GET", `/api/community/bugs/${other.id}?install=${mine}`, { token: user.token })).status, 404);
  assert.strictEqual((await call(pb, "GET", `/api/community/bugs/${c.id}?install=${mine}`, { token: user.token })).status, 200);
  assert.strictEqual((await call(pb, "DELETE", `/api/community/bugs/${a.id}?install=${theirs}`)).status, 404);
  assert.strictEqual((await call(pb, "DELETE", `/api/community/bugs/${a.id}?install=${mine}`)).status, 204);
  assert.strictEqual((await call(pb, "GET", `/api/community/bugs/${a.id}?install=${mine}`)).status, 404);
  assert.strictEqual((await call(pb, "GET", `/api/collections/bug_reports/records/${a.id}`, { token: pb.admin })).status, 404);
});

test("the install's id in a header, so it stays out of the URL", async () => {
  const mine = install();
  const theirs = install();
  const header = (id) => ({ headers: { "X-Install": id } });
  const a = (await sendReport(pb, report({ install: mine, title: "Asked for by header" }))).json;

  const list = await call(pb, "GET", "/api/community/bugs", header(mine));
  assert.strictEqual(list.status, 200, list.text);
  assert.deepStrictEqual(list.json.items.map((r) => r.id), [a.id]);
  assert.strictEqual(list.json.installHeader, true, "tells the app it can stop sending the query");
  assert.strictEqual((await call(pb, "GET", `/api/community/bugs/${a.id}`, header(mine))).json.title, "Asked for by header");
  assert.strictEqual((await call(pb, "GET", `/api/community/bugs/${a.id}`, header(theirs))).status, 404);
  assert.strictEqual((await call(pb, "GET", "/api/community/bugs", header("short"))).status, 400);
  assert.strictEqual((await call(pb, "DELETE", `/api/community/bugs/${a.id}`, header(theirs))).status, 404);
  assert.strictEqual((await call(pb, "DELETE", `/api/community/bugs/${a.id}`, header(mine))).status, 204);
  assert.strictEqual((await call(pb, "GET", `/api/community/bugs/${a.id}`, header(mine))).status, 404);
});

test("approved in the dashboard: the issue goes out with labels, body and screenshots", async () => {
  const user = await account(pb, "octo@example.com", "github", "583231");
  const shots = [{ bytes: png(), name: "a.png" }, { bytes: jpeg(), type: "image/jpeg", name: "b.jpg" }];
  const data = report({ mention: true });
  const sent = await sendReport(pb, data, { token: user.token, shots });
  assert.strictEqual(sent.status, 200, sent.text);
  const uploadsBefore = github.state.uploads.length;
  github.state.labels = new Set(["bug"]);

  const ok = await approve(pb, sent.json.id);
  assert.strictEqual(ok.status, 200, ok.text);
  const r = (await call(pb, "GET", `/api/community/bugs/${sent.json.id}?install=${data.install}`)).json;
  assert.strictEqual(r.state, "open");
  assert.ok(r.issue > 0);
  assert.strictEqual(r.url, `https://github.com/${mock.REPO}/issues/${r.issue}`);
  assert.match(r.published, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);

  const issue = github.state.issues.get(r.issue);
  assert.strictEqual(issue.title, "bug: " + data.title);
  assert.deepStrictEqual(issue.labels, ["bug", "from the app", "Instagram", "Navigation bar", "with Piko", "with HushGram"]);
  assert.deepStrictEqual([...github.state.labels].sort(),
    ["Instagram", "Navigation bar", "bug", "from the app", "with HushGram", "with Piko"], "missing labels made");

  const uploads = github.state.uploads.slice(uploadsBefore);
  assert.deepStrictEqual(uploads.map((u) => [u.name, u.contentType, u.repositoryId, u.sent]), [
    ["screenshot-1.png", "image/png", String(mock.REPO_ID), "application/octet-stream"],
    ["screenshot-2.jpg", "image/jpeg", String(mock.REPO_ID), "application/octet-stream"],
  ]);
  assert.ok(uploads.every((u) => u.length > 50 && !u.said), "nothing the pictures said about themselves");
  assert.ok(uploads.every((u) => u.length === u.bytes.length), "whole, with their length");

  assert.strictEqual(issue.body, [
    "### What happened",
    "",
    "The bar flashes white for a moment every time I tap Reels. It should stay glass.",
    "",
    "### Steps",
    "",
    "1. Open the home feed",
    "2. Tap Reels",
    "3. The bar flashes white",
    "",
    "### Screenshots",
    "",
    "<table><tr>",
    `<td><a href="https://github.com/user-attachments/assets/upload-${uploadsBefore + 1}"><img src="https://github.com/user-attachments/assets/upload-${uploadsBefore + 1}" alt="Screenshot 1" width="180"></a></td>`,
    `<td><a href="https://github.com/user-attachments/assets/upload-${uploadsBefore + 2}"><img src="https://github.com/user-attachments/assets/upload-${uploadsBefore + 2}" alt="Screenshot 2" width="180"></a></td>`,
    "</tr></table>",
    "",
    "### Phone",
    "",
    "Instagram 457.0.0.55.73",
    "Patches v1.8.0-dev.9",
    "Samsung Galaxy S26 Ultra, Android 16",
    "",
    "<details>",
    "<summary><b>Navigation bar settings</b></summary>",
    "",
    "| Setting | Value |",
    "| --- | --- |",
    "| Style | Liquid Glass |",
    "| Frost | 62 |",
    "| Tabs | Home \\| Reels |",
    "",
    "</details>",
    "",
    "### Other patches",
    "",
    "Liquid Glass, Conscious gate",
    "",
    "<details>",
    "<summary><b>Other patch sets</b>: Piko, 2 changed settings, 1 known clash; HushGram, settings not sent</summary>",
    "",
    "**Piko**",
    "",
    "| Setting | Value |",
    "| --- | --- |",
    "| AMOLED theme | On |",
    "| Hide tab bar reels | On (known clash) |",
    "",
    "HushGram is installed too (settings not sent).",
    "",
    "</details>",
    "",
    "---",
    "",
    "Reported in the app by @glassfan",
    "",
  ].join("\n"));

  const stored = await call(pb, "GET", `/api/collections/bug_reports/records/${r.id}`, { token: pb.admin });
  assert.deepStrictEqual(stored.json.shots, [], "the server's copies are gone");
  assert.strictEqual(stored.json.mention_login, "glassfan");
});

test("what's switched off stays out of the issue; Google can't be mentioned", async () => {
  const user = await account(pb, "google@example.com", "google", "1122334455");
  const data = report({ mention: true, steps: "", phone: null, settings: null, patches: null,
    others: [{ name: "Piko", sent: false }, { name: "HushGram", sent: false }] });
  const sent = await sendReport(pb, data, { token: user.token });
  await approve(pb, sent.json.id);
  const r = (await call(pb, "GET", `/api/community/bugs/${sent.json.id}?install=${data.install}`)).json;
  const issue = github.state.issues.get(r.issue);
  assert.strictEqual(issue.body, [
    "### What happened",
    "",
    data.what,
    "",
    "### Other patch sets",
    "",
    "Piko and HushGram are installed (settings not sent)",
    "",
    "---",
    "",
    "Reported in the app",
    "",
  ].join("\n"));
  assert.deepStrictEqual(issue.labels, ["bug", "from the app", "Instagram", "Navigation bar", "with Piko", "with HushGram"]);
});

test("what stopped working: folded away, in code blocks, no mentions", async () => {
  const data = report({ steps: "", phone: null, settings: null, patches: null, others: [],
    stopped: [
      { feature: "Glow on posts", patch: "Look", error: "NullPointerException: '@someone' `x`",
        frames: ["android.graphics.Canvas.drawRect(Canvas.java:1)", "app.southstar21.Look.draw(Look.java:2)"] },
      { feature: "Spacing", patch: "Look", error: "IllegalStateException", frames: [], last: true },
    ] });
  const sent = await sendReport(pb, data);
  assert.strictEqual(sent.status, 200, sent.text);
  await approve(pb, sent.json.id);
  const r = (await call(pb, "GET", `/api/community/bugs/${sent.json.id}?install=${data.install}`)).json;
  const issue = github.state.issues.get(r.issue);
  assert.strictEqual(issue.body, [
    "### What happened",
    "",
    data.what,
    "",
    "<details>",
    "<summary><b>What stopped working</b>: Glow on posts, Spacing</summary>",
    "",
    "**Glow on posts** (Look)",
    "",
    "```",
    "NullPointerException: '@someone' 'x'",
    "  at android.graphics.Canvas.drawRect(Canvas.java:1)",
    "  at app.southstar21.Look.draw(Look.java:2)",
    "```",
    "",
    "**Spacing** (Look), last session",
    "",
    "```",
    "IllegalStateException",
    "```",
    "",
    "</details>",
    "",
    "---",
    "",
    "Reported in the app",
    "",
  ].join("\n"));

  const tooMany = await sendReport(pb, report({ stopped: new Array(13).fill({ feature: "A", patch: "B", error: "C" }) }));
  assert.strictEqual(tooMany.status, 400);
});

test("screenshots that won't upload: the issue still goes out, saying so", async () => {
  github.state.failUploads = true;
  try {
    const data = report({ others: [] });
    const sent = await sendReport(pb, data, { shots: [{ bytes: png() }] });
    await approve(pb, sent.json.id);
    const r = (await call(pb, "GET", `/api/community/bugs/${sent.json.id}?install=${data.install}`)).json;
    assert.strictEqual(r.state, "open");
    const body = github.state.issues.get(r.issue).body;
    assert.ok(body.includes("### Screenshots\n\nScreenshots couldn't be attached.\n"), body);
    assert.deepStrictEqual(github.state.issues.get(r.issue).labels, ["bug", "from the app", "Instagram", "Navigation bar"]);
  } finally {
    github.state.failUploads = false;
  }
});

test("GitHub down when approved: the error is kept, and the cron sends it later", async () => {
  github.state.failIssues = true;
  const data = report();
  const sent = (await sendReport(pb, data)).json;
  try {
    const ok = await approve(pb, sent.id);
    assert.strictEqual(ok.status, 200, ok.text);
    const stored = await call(pb, "GET", `/api/collections/bug_reports/records/${sent.id}`, { token: pb.admin });
    assert.strictEqual(stored.json.state, "approved");
    assert.strictEqual(stored.json.issue, 0);
    assert.match(stored.json.error, /Making the issue failed with 503/);
    assert.strictEqual((await call(pb, "GET", `/api/community/bugs/${sent.id}?install=${data.install}`)).json.state, "checking");
  } finally {
    github.state.failIssues = false;
  }
  assert.strictEqual((await call(pb, "POST", "/api/crons/bug-publish", { token: pb.admin })).status, 204);
  let r;
  for (let i = 0; i < 50; i++) {
    r = (await call(pb, "GET", `/api/community/bugs/${sent.id}?install=${data.install}`)).json;
    if (r.state === "open") break;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.strictEqual(r.state, "open");
  assert.ok(r.issue > 0);
});

test("review from the tracker app: queue, approve, reject, undo", async () => {
  const key = { "X-Review-Key": REVIEW_KEY };
  assert.strictEqual((await call(pb, "GET", "/api/community/review/bugs/queue")).status, 401);
  const yes = (await sendReport(pb, report({ title: "Please approve me" }), { shots: [{ bytes: png() }] })).json;
  const no = (await sendReport(pb, report({ title: "Please reject me" }), { shots: [{ bytes: png() }] })).json;
  const q = await call(pb, "GET", "/api/community/review/bugs/queue", { headers: key });
  assert.strictEqual(q.status, 200, q.text);
  assert.strictEqual(q.json.title, "Bug reports");
  const item = q.json.items.find((i) => i.id === yes.id);
  assert.strictEqual(item.subtitle, "Navigation bar, 1 screenshot");
  assert.strictEqual(item.kind, "bug");
  assert.strictEqual(item.detail, "The bar flashes white for a moment every time I tap Reels. It should stay glass.");
  assert.ok(item.body.startsWith("### What happened\n"));
  assert.ok(item.body.includes("### Screenshots\n\n1 screenshot\n"));
  assert.deepStrictEqual(item.labels, ["bug", "from the app", "Instagram", "Navigation bar", "with Piko", "with HushGram"]);
  assert.strictEqual(item.app, "instagram");
  assert.strictEqual(item.report, "bug");
  assert.strictEqual(item.decide, `${pb.url}/api/community/review/bugs/${yes.id}`);

  // The same item in the one queue the tracker reads, next to the themes.
  const all = await call(pb, "GET", "/api/community/review/queue", { headers: key });
  assert.strictEqual(all.json.title, "Community");
  assert.deepStrictEqual(all.json.items.find((i) => i.id === yes.id), item);

  // Its screenshots and its preview, only with the signature.
  assert.strictEqual(item.shots.length, 1);
  const shot = await fetch(item.shots[0]);
  assert.strictEqual(shot.status, 200);
  assert.strictEqual(shot.headers.get("content-type"), "image/png");
  assert.strictEqual((await fetch(item.shots[0].replace(/sig=\w+/, "sig=0000"))).status, 404);
  assert.strictEqual((await fetch(item.shots[0].replace("/shot/1", "/shot/2"))).status, 404);
  const page = await fetch(item.preview);
  assert.strictEqual(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes("Please approve me") && html.includes(item.shots[0].replace(pb.url, "")), html);
  assert.strictEqual((await fetch(item.preview.replace(/sig=\w+/, "sig=0000"))).status, 404);

  const send = (id, decision) => call(pb, "POST", `/api/community/review/bugs/${id}`, { body: { decision }, headers: key });
  const approved = await send(yes.id, "approve");
  assert.strictEqual(approved.status, 200, approved.text);
  assert.strictEqual(approved.json.decision, "approved");
  assert.match(approved.json.message, /^“Please approve me” is on GitHub now as #\d+\.$/);
  // On GitHub now: the preview is the issue, and the server's copies of the screenshots are gone.
  const moved = await fetch(item.preview, { redirect: "manual" });
  assert.strictEqual(moved.status, 302);
  assert.match(moved.headers.get("location"), /^https:\/\/github\.com\/.+\/issues\/\d+$/);
  assert.strictEqual((await fetch(item.shots[0])).status, 404);
  assert.strictEqual((await send(yes.id, "undo")).json.message, "It's on GitHub already.");

  const rejected = await send(no.id, "reject");
  assert.strictEqual(rejected.json.message, "“Please reject me” was turned down. It stays private.");
  const stored = await call(pb, "GET", `/api/collections/bug_reports/records/${no.id}`, { token: pb.admin });
  assert.deepStrictEqual(stored.json.shots, [], "a turned down report drops its screenshots");
  assert.notStrictEqual(stored.json.closed, "");
  assert.strictEqual((await send(no.id, "undo")).json.decision, "pending");
  assert.strictEqual((await call(pb, "GET", `/api/collections/bug_reports/records/${no.id}`, { token: pb.admin })).json.closed, "");

  // The one queue keeps its shape: themes and reports both, each saying which it is.
  const themes = await call(pb, "GET", "/api/community/review/queue", { headers: key });
  assert.deepStrictEqual(Object.keys(themes.json).sort(), ["items", "recent", "title"]);
  assert.ok(themes.json.items.some((i) => i.kind === "bug" && i.id === no.id), "undone, it waits again");
  assert.ok(themes.json.recent.some((i) => i.kind === "bug" && i.id === yes.id));
});

test("the webhook: signed, then comments, closing, releases and reopening reach the report", async () => {
  const data = report();
  const sent = await sendReport(pb, data);
  await approve(pb, sent.json.id);
  const get = async () => (await call(pb, "GET", `/api/community/bugs/${sent.json.id}?install=${data.install}`)).json;
  const n = (await get()).issue;
  const issue = { number: n, title: data.title, state: "open" };

  const comment = (action, id, login, body, association) => ({
    action, repository, issue,
    comment: { id, body, user: { login }, author_association: association || "NONE", created_at: "2026-12-06T14:20:00Z" },
  });
  assert.strictEqual((await hook(pb, "issue_comment", comment("created", 1, "southstar21dev", "x"), { sig: "" })).status, 401);
  assert.strictEqual((await hook(pb, "issue_comment", comment("created", 1, "southstar21dev", "x"), { secret: "wrong" })).status, 401);
  assert.strictEqual((await hook(pb, "issue_comment", comment("created", 1, "southstar21dev", "x"), { sig: "sha256=00" })).status, 401);
  assert.deepStrictEqual((await get()).replies, []);

  const thanks = await hook(pb, "issue_comment", comment("created", 11, "southstar21dev", "Thanks, I can see it too.", "OWNER"));
  assert.strictEqual(thanks.status, 200, thanks.text);
  await hook(pb, "issue_comment", comment("created", 12, mock.BOT, "A comment from the bot"));
  await hook(pb, "issue_comment", Object.assign(comment("created", 14, "some-app[bot]", "An app's comment"),
    { comment: { id: 14, body: "An app's comment", user: { login: "some-app[bot]", type: "Bot" }, author_association: "NONE", created_at: "2026-12-06T14:30:00Z" } }));
  await hook(pb, "issue_comment", Object.assign(comment("created", 13, "someone", "Same here", "NONE"),
    { comment: { id: 13, body: "Same here", user: { login: "someone" }, author_association: "NONE", created_at: "2026-12-06T15:00:00Z" } }));
  let r = await get();
  assert.deepStrictEqual(r.replies, [
    { author: "southstar21dev", owner: true, body: "Thanks, I can see it too.", created: "2026-12-06T14:20:00Z" },
    { author: "someone", owner: false, body: "Same here", created: "2026-12-06T15:00:00Z" },
  ]);
  await hook(pb, "issue_comment", comment("edited", 11, "southstar21dev", "Thanks, fixed soon.", "OWNER"));
  await hook(pb, "issue_comment", comment("deleted", 13, "someone", "Same here"));
  r = await get();
  assert.deepStrictEqual(r.replies.map((x) => x.body), ["Thanks, fixed soon."]);

  // Another repo's events are left alone.
  await hook(pb, "issues", { action: "closed", repository: { full_name: "someone/else" }, issue });
  assert.strictEqual((await get()).state, "open");

  await hook(pb, "issues", { action: "closed", repository, issue: Object.assign({}, issue, { state_reason: "completed" }) });
  r = await get();
  assert.strictEqual(r.state, "closed");
  assert.match(r.closed, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  const release = await hook(pb, "release", { action: "published", repository,
    release: { tag_name: "v1.7.1", body: `### Bug fixes\n\n* Navigation bar: no white flash (#${n}) ([abc123](https://x))` } });
  assert.strictEqual(release.status, 200, release.text);
  r = await get();
  assert.strictEqual(r.fixedIn, "v1.7.1");
  assert.strictEqual(r.state, "fixed");

  await hook(pb, "issues", { action: "reopened", repository, issue });
  r = await get();
  assert.strictEqual(r.state, "open");
  assert.strictEqual(r.closed, "");
  await hook(pb, "issues", { action: "edited", repository, issue: Object.assign({}, issue, { title: "bug: Bar flashes white on Reels" }) });
  assert.strictEqual((await get()).title, "Bar flashes white on Reels", "the app never sees bug:");
  await hook(pb, "issues", { action: "closed", repository, issue: Object.assign({}, issue, { state_reason: "not_planned" }) });
  assert.strictEqual((await get()).state, "closed", "not planned isn't fixed");
  // GitHub has it closed too.
  github.state.issues.get(n).state = "closed";
  assert.strictEqual((await hook(pb, "ping", { zen: "Keep it logically awesome.", repository })).status, 200);
});

test("deleting a report blanks and closes its issue", async () => {
  const data = report();
  const sent = await sendReport(pb, data);
  await approve(pb, sent.json.id);
  const n = (await call(pb, "GET", `/api/community/bugs/${sent.json.id}?install=${data.install}`)).json.issue;
  assert.strictEqual((await call(pb, "DELETE", `/api/community/bugs/${sent.json.id}?install=${data.install}`)).status, 204);
  const issue = github.state.issues.get(n);
  assert.strictEqual(issue.body, "Removed by the reporter.");
  assert.strictEqual(issue.state, "closed");
  assert.strictEqual(issue.state_reason, "not_planned");
});

test("deleting an account takes its reports and blanks their issues", async () => {
  const user = await account(pb, "leaving-bugs@example.com", "github", "9001");
  const data = report({ mention: true });
  const published = (await sendReport(pb, data, { token: user.token })).json;
  await approve(pb, published.id);
  const waiting = (await sendReport(pb, report(), { token: user.token })).json;
  const n = (await call(pb, "GET", `/api/community/bugs/${published.id}?install=${data.install}`)).json.issue;
  assert.ok(n > 0);
  assert.strictEqual((await call(pb, "DELETE", `/api/collections/users/records/${user.id}`, { token: user.token })).status, 204);
  for (const id of [published.id, waiting.id]) {
    assert.strictEqual((await call(pb, "GET", `/api/collections/bug_reports/records/${id}`, { token: pb.admin })).status, 404);
  }
  assert.strictEqual(github.state.issues.get(n).body, "Removed by the reporter.");
  assert.strictEqual(github.state.issues.get(n).state, "closed");
});

/** Runs the 5 minute job now. */
async function runCron(s, id) {
  assert.strictEqual((await call(s, "POST", `/api/crons/${id}`, { token: s.admin })).status, 204);
  await new Promise((r) => setTimeout(r, 300));
}

async function published(data, token) {
  const sent = await sendReport(pb, data, { token });
  assert.strictEqual(sent.status, 200, sent.text);
  const done = await call(pb, "POST", `/api/community/review/bugs/${sent.json.id}`,
    { headers: { "X-Review-Key": REVIEW_KEY }, body: { decision: "approve" } });
  return { id: sent.json.id, issue: done.json.issue };
}

const waiting = async () => (await call(pb, "GET", "/api/collections/issue_removals/records", { token: pb.admin })).json.items;

test("a deleted report's title goes too", async () => {
  const data = report({ title: "Anna Smith sees a crash" });
  const r = await published(data);
  assert.strictEqual((await call(pb, "DELETE", `/api/community/bugs/${r.id}`, { headers: { "X-Install": data.install } })).status, 204);
  const issue = github.state.issues.get(r.issue);
  assert.ok(!JSON.stringify(issue).includes("Anna"), JSON.stringify(issue));
  assert.strictEqual(issue.title, "Removed by the reporter");
});

test("GitHub down when deleting: the app is told, and it's tried again until GitHub takes it", async () => {
  const data = report();
  const r = await published(data);
  const user = await account(pb, "down@example.com");
  const theirs = await published(report({ title: "Sent with an account" }), user.token);
  github.state.failEdits = true;
  try {
    const answer = await call(pb, "DELETE", `/api/community/bugs/${r.id}`, { headers: { "X-Install": data.install } });
    assert.strictEqual(answer.status, 200);
    assert.strictEqual(answer.json.deleted, true);
    assert.strictEqual(answer.json.waiting, 1);
    const left = await fetch(`${pb.url}/api/collections/users/records/${user.id}`, { method: "DELETE", headers: { Authorization: user.token } });
    assert.strictEqual(left.status, 204);
    assert.strictEqual(left.headers.get("x-issues-to-blank"), "1");
    await runCron(pb, "bug-publish");
    assert.deepStrictEqual((await waiting()).map((w) => w.issue).sort(), [r.issue, theirs.issue].sort());
    assert.ok((await waiting()).every((w) => w.tries >= 2 && w.error === "GitHub answered 502"));
  } finally {
    github.state.failEdits = false;
  }
  await runCron(pb, "bug-publish");
  assert.deepStrictEqual(await waiting(), []);
  for (const n of [r.issue, theirs.issue]) {
    const issue = github.state.issues.get(n);
    assert.deepStrictEqual([issue.title, issue.body, issue.state], ["Removed by the reporter", "Removed by the reporter.", "closed"]);
  }
  assert.strictEqual((await call(pb, "GET", "/api/collections/issue_removals/records")).status, 403, "nobody else reads the list");
});

test("deleted while it's on its way to GitHub: the issue doesn't stay", async () => {
  const data = report({ title: "Deleted on its way" });
  const sent = await sendReport(pb, data);
  let gone = null;
  github.state.onIssue = async () => {
    gone = await call(pb, "DELETE", `/api/community/bugs/${sent.json.id}`, { headers: { "X-Install": data.install } });
  };
  try {
    await call(pb, "POST", `/api/community/review/bugs/${sent.json.id}`, { headers: { "X-Review-Key": REVIEW_KEY }, body: { decision: "approve" } });
  } finally {
    github.state.onIssue = null;
  }
  assert.strictEqual(gone.status, 204);
  assert.ok(![...github.state.issues.values()].some((i) => i.title.includes("Deleted on its way")));
  assert.deepStrictEqual(await waiting(), []);
});

test("reports leave the server 30 days after their issue closes", async () => {
  const old = (await sendReport(pb, report())).json;
  const recent = (await sendReport(pb, report())).json;
  const waiting = (await sendReport(pb, report())).json;
  const day = 24 * 3600 * 1000;
  const at = (ms) => new Date(Date.now() - ms).toISOString().replace("T", " ");
  await call(pb, "PATCH", `/api/collections/bug_reports/records/${old.id}`, { token: pb.admin, body: { state: "rejected" } });
  await call(pb, "PATCH", `/api/collections/bug_reports/records/${old.id}`, { token: pb.admin, body: { closed: at(31 * day) } });
  await call(pb, "PATCH", `/api/collections/bug_reports/records/${recent.id}`, { token: pb.admin, body: { state: "rejected" } });
  await call(pb, "PATCH", `/api/collections/bug_reports/records/${recent.id}`, { token: pb.admin, body: { closed: at(29 * day) } });
  const run = await call(pb, "POST", "/api/crons/bug-cleanup", { token: pb.admin });
  assert.strictEqual(run.status, 204, run.text);
  const exists = async (id) => (await call(pb, "GET", `/api/collections/bug_reports/records/${id}`, { token: pb.admin })).status === 200;
  // The cron runs in the background.
  for (let i = 0; i < 50 && await exists(old.id); i++) await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(await exists(old.id), false);
  assert.strictEqual(await exists(recent.id), true);
  assert.strictEqual(await exists(waiting.id), true);
});

test("known issues: counted from GitHub, cached for 10 minutes", async () => {
  const first = await call(pb, "GET", "/api/community/bugs/known?patch=Navigation%20bar");
  assert.strictEqual(first.status, 200, first.text);
  const open = [...github.state.issues.values()].filter((i) => i.state === "open" &&
    i.labels.includes("bug") && i.labels.includes("Navigation bar")).length;
  assert.ok(open > 0);
  assert.strictEqual(first.json.open, open);
  assert.strictEqual(first.json.url, `https://github.com/${mock.REPO}/issues?q=` +
    encodeURIComponent('is:issue is:open label:bug label:"Navigation bar"'));
  const asked = github.state.requests.length;
  const again = await call(pb, "GET", "/api/community/bugs/known?patch=Navigation%20bar");
  assert.strictEqual(again.json.open, open);
  assert.strictEqual(github.state.requests.length, asked, "from the cache");
  const all = await call(pb, "GET", "/api/community/bugs/known");
  assert.strictEqual(all.json.open, [...github.state.issues.values()].filter((i) => i.state === "open" &&
    i.labels.includes("bug")).length);
  assert.strictEqual(github.state.requests.length, asked, "one look serves every patch");
  assert.strictEqual((await call(pb, "GET", "/api/community/bugs/known?patch=Nothing%20like%20this")).json.open, 0);
  assert.strictEqual(all.json.url, `https://github.com/${mock.REPO}/issues?q=` + encodeURIComponent("is:issue is:open label:bug"));

  // The list itself, from the same look.
  const list = await call(pb, "GET", "/api/community/bugs/open?patch=Navigation%20bar");
  assert.strictEqual(list.status, 200, list.text);
  assert.deepStrictEqual(github.state.requests.slice(asked).filter((r) => r.path.endsWith("/issues") && /state=open/.test(r.query)), [],
    "the list comes from the same look");
  assert.strictEqual(list.json.total, open);
  assert.strictEqual(list.json.items.length, open);
  const item = list.json.items[0];
  assert.deepStrictEqual(Object.keys(item).sort(), ["comments", "created", "fromApp", "labels", "number", "title", "updated", "url"]);
  assert.ok(item.labels.includes("Navigation bar") && !item.labels.includes("bug") && item.fromApp);
  assert.strictEqual((await call(pb, "GET", "/api/community/bugs/open")).json.items.length, all.json.open);
  assert.deepStrictEqual((await call(pb, "GET", "/api/community/bugs/open?patch=Nothing%20like%20this")).json.items, []);

  // A new issue shows at once, without waiting out the 10 minutes, even while GitHub's own
  // list hasn't caught up with it yet.
  github.state.lagNew = true;
  try {
    const data = report({ others: [] });
    const sent = await sendReport(pb, data);
    await approve(pb, sent.json.id);
    const number = (await call(pb, "GET", `/api/community/bugs/${sent.json.id}?install=${data.install}`)).json.issue;
    const after = await call(pb, "GET", "/api/community/bugs/open");
    assert.ok(after.json.items.some((i) => i.number === number), "the new issue is listed");
    assert.strictEqual(after.json.total, all.json.open + 1);
    const counted = await call(pb, "GET", "/api/community/bugs/known?patch=Navigation%20bar");
    assert.strictEqual(counted.json.open, open + 1);

    // Nothing looked up when it's made (forgotten here by a webhook GitHub sent without an
    // issue): the look at GitHub that follows misses it, and still lists it.
    await hook(pb, "issues", { action: "labeled", repository, issue: {} });
    const asked = github.state.requests.length;
    const looked = await call(pb, "GET", "/api/community/bugs/open");
    assert.ok(github.state.requests.length > asked, "looked at GitHub again");
    assert.ok(looked.json.items.some((i) => i.number === number), "still listed while GitHub lags");

    // Closed: out of the list at once, though GitHub's list would still show it.
    github.state.hidden.delete(number);
    const issue = github.state.issues.get(number);
    await hook(pb, "issues", { action: "closed", repository,
      issue: Object.assign({}, issue, { state: "closed", labels: issue.labels.map((name) => ({ name })) }) });
    const closed = await call(pb, "GET", "/api/community/bugs/open");
    assert.ok(!closed.json.items.some((i) => i.number === number), "closed, so gone");
    assert.strictEqual(closed.json.total, all.json.open);
    issue.state = "closed";
  } finally {
    github.state.lagNew = false;
  }
});

test("titles: bug: on GitHub only, never doubled, and bug in a sentence stays", async () => {
  const cases = [
    ["Tab bar covers the keyboard", "Tab bar covers the keyboard"],
    ["bug: Tab bar covers the keyboard", "Tab bar covers the keyboard"],
    ["Bug:bug :  Tab bar covers the keyboard", "Tab bar covers the keyboard"],
    ["Bug when I open the Reels tab", "Bug when I open the Reels tab"],
    ["Bugs in the tab bar on Reels", "Bugs in the tab bar on Reels"],
    ["Tab bar bug: icons go missing", "Tab bar bug: icons go missing"],
  ];
  for (const [typed, kept] of cases) {
    const data = report({ title: typed, others: [] });
    const sent = await sendReport(quick, data);
    assert.strictEqual(sent.status, 200, sent.text);
    assert.strictEqual(sent.json.title, kept, typed);
    assert.strictEqual(github.state.issues.get(sent.json.issue).title, "bug: " + kept, typed);
    const listed = (await call(quick, "GET", "/api/community/bugs/open")).json.items.find((i) => i.number === sent.json.issue);
    assert.strictEqual(listed.title, kept, "listed without bug:");
  }
  // "bug:" alone isn't a title, and doesn't count as a word.
  for (const title of ["bug:", "bug: Tab bar off"]) {
    const res = await sendReport(quick, report({ title }));
    assert.strictEqual(res.status, 400, title);
  }
});

test("BUG_REVIEW=off: a report is an issue at once", async () => {
  const data = report({ others: [] });
  const sent = await sendReport(quick, data, { shots: [{ bytes: png() }] });
  assert.strictEqual(sent.status, 200, sent.text);
  assert.strictEqual(sent.json.state, "open");
  assert.ok(sent.json.issue > 0);
  const issue = github.state.issues.get(sent.json.issue);
  assert.strictEqual(issue.title, "bug: " + data.title);
  assert.ok(/<img src="https:\/\/github\.com\/user-attachments\/assets\/upload-\d+" alt="Screenshot 1" width="180">/.test(issue.body));
});

test("an @name in a report doesn't notify anyone on GitHub", async () => {
  const data = report({ steps: "", settings: null, patches: ["Look `a", "Glow @octocat`"], phone: Object.assign({}, report().phone, { model: "Galaxy @octocat" }),
    others: [{ name: "Other @octocat patches", sent: false }],
    what: `Same as \`@octocat\` said, @@octocat too, mail me at me@example.com. <details> Like other/repo#12, but ${mock.REPO}#3` });
  const sent = await sendReport(pb, data);
  await approve(pb, sent.json.id);
  const r = (await call(pb, "GET", `/api/community/bugs/${sent.json.id}?install=${data.install}`)).json;
  const body = github.state.issues.get(r.issue).body;
  const gap = "\u200b";
  assert.ok(body.includes(`Same as \`@${gap}octocat\` said, @@${gap}octocat too, mail me at me@example.com. &lt;details>`), body);
  assert.ok(body.includes(`other/repo#${gap}12, but ${mock.REPO}#3`), body);
  assert.ok(body.includes(`Galaxy @${gap}octocat, Android 16`), body);
  assert.ok(body.includes(`Other @${gap}octocat patches`), body);
  assert.ok(!/(^|[^\w])@[A-Za-z0-9]/m.test(body), body);
});

// -------------------------------------------------------------------
// Every app, and suggestions

const APPS = { instagram: "Instagram", youtubemusic: "YouTube Music", reddit: "Reddit", x: "X", youtube: "YouTube",
  pinterest: "Pinterest", chrome: "Chrome" };

/** A suggestion as an app sends it. */
function suggestion(extra) {
  return report(Object.assign({
    kind: "suggestion",
    title: "Hide the Reels tab",
    what: "A switch that hides the Reels tab from the bar.",
    steps: "I never open it.",
  }, extra));
}

const stored = async (s, id) =>
  (await call(s, "GET", `/api/collections/bug_reports/records/${id}`, { token: s.admin })).json;
const header = (id) => ({ headers: { "X-Install": id } });
const get = (s, route, data) => call(s, "GET", route, data ? header(data.install) : {});

test("every app, both kinds: stored, answered, titled and labelled", async () => {
  for (const [app, name] of Object.entries(APPS)) {
    for (const kind of ["bug", "suggestion"]) {
      const make = kind === "bug" ? report : suggestion;
      const data = make({ app, kind, others: [], phone: { app: `${name} 1.2.3`, patches: "v1.9.0" } });
      const sent = await sendReport(quick, data);
      assert.strictEqual(sent.status, 200, sent.text);
      assert.deepStrictEqual(Object.keys(sent.json).sort(), REPORT_KEYS);
      assert.strictEqual(sent.json.app, app);
      assert.strictEqual(sent.json.kind, kind);
      const issue = github.state.issues.get(sent.json.issue);
      assert.strictEqual(issue.title, (kind === "bug" ? "bug: " : "feat: ") + data.title);
      assert.deepStrictEqual(issue.labels,
        [kind === "bug" ? "bug" : "enhancement", "from the app", name, "Navigation bar"]);
      assert.ok(issue.body.includes(`### Phone\n\n${name} 1.2.3\nPatches v1.9.0`), issue.body);

      const own = await get(quick, `/api/community/bugs?app=${app}&kind=${kind}`, data);
      assert.deepStrictEqual(own.json.items.map((r) => [r.id, r.app, r.kind]), [[sent.json.id, app, kind]]);
      const one = await get(quick, `/api/community/bugs/${sent.json.id}`, data);
      assert.deepStrictEqual([one.json.app, one.json.kind], [app, kind]);
    }
  }
});

test("a suggestion: its headings, and no phone details, settings or patch lists", async () => {
  const data = suggestion({ app: "youtubemusic",
    phone: { app: "9.51.51", patches: "v1.9.0", model: "Pixel 7", android: "Android 17" },
    stopped: [{ feature: "Glow", patch: "Look", error: "NullPointerException" }] });
  const sent = await sendReport(pb, data, { shots: [{ bytes: png() }] });
  assert.strictEqual(sent.status, 200, sent.text);
  const kept = await stored(pb, sent.json.id);
  assert.deepStrictEqual(kept.details, {
    phone: { app: "9.51.51", patches: "v1.9.0", model: "", android: "" },
    settings: null, patches: null, others: [], stopped: null,
  });
  await approve(pb, sent.json.id);
  const issue = github.state.issues.get((await stored(pb, sent.json.id)).issue);
  assert.deepStrictEqual(issue.labels, ["enhancement", "from the app", "YouTube Music", "Navigation bar"]);
  assert.strictEqual(issue.body.replace(/<table>[\s\S]*<\/table>/, "SHOTS"), [
    "### What should it do?",
    "",
    data.what,
    "",
    "### Why?",
    "",
    "I never open it.",
    "",
    "### Screenshots",
    "",
    "SHOTS",
    "",
    "### Phone",
    "",
    "YouTube Music 9.51.51",
    "Patches v1.9.0",
    "",
    "---",
    "",
    "Reported in the YouTube Music app",
    "",
  ].join("\n"));

  // What it must not send isn't even checked.
  const junk = await sendReport(pb, suggestion({ steps: "", settings: "nonsense", patches: 7, others: {},
    stopped: new Array(20).fill(null) }));
  assert.strictEqual(junk.status, 200, junk.text);
});

test("a suggestion needn't name a patch, a bug must", async () => {
  for (const patch of ["", undefined, null, "  "]) {
    const sent = await sendReport(quick, suggestion({ patch, app: "x" }));
    assert.strictEqual(sent.status, 200, sent.text);
    assert.strictEqual(sent.json.patch, "");
    assert.deepStrictEqual(github.state.issues.get(sent.json.issue).labels, ["enhancement", "from the app", "X"]);
    assert.strictEqual((await sendReport(quick, report({ patch }))).json.message, "Pick the patch the bug is in.");
  }
  const long = await sendReport(quick, suggestion({ patch: "x".repeat(61) }));
  assert.strictEqual(long.json.message, "That patch name is too long: 60 characters at most.");
  // In review: no patch, said so.
  const waiting = (await sendReport(pb, suggestion({ patch: "" }))).json;
  const queue = await call(pb, "GET", "/api/community/review/bugs/queue", { headers: { "X-Review-Key": REVIEW_KEY } });
  assert.strictEqual(queue.json.items.find((i) => i.id === waiting.id).subtitle, "No patch");
});

test("a suggestion's limits, and unknown apps and kinds", async () => {
  const cases = [
    [{ title: "Hide Reels" }, "Say what you'd like, in at least 3 words, like “Hide the Reels tab”."],
    [{ title: "feat: Hide tab" }, "Say what you'd like, in at least 3 words, like “Hide the Reels tab”."],
    [{ what: "Hide it" }, "Say what it should do in at least 10 characters."],
    [{ what: "x".repeat(4001) }, "Keep “What should it do?” to 4,000 characters."],
    [{ steps: "x".repeat(4001) }, "Keep “Why?” to 4,000 characters."],
  ];
  for (const [change, message] of cases) {
    const res = await sendReport(pb, suggestion(change));
    assert.strictEqual(res.status, 400, res.text);
    assert.strictEqual(res.json.message, message);
  }
  const app = "This server doesn't know that app. Update the app and try again.";
  const kind = "This server doesn't know that kind of report. Update the app and try again.";
  for (const bad of ["tiktok", "Instagram", "toString", "__proto__", 5, ["reddit"], {}, true]) {
    assert.strictEqual((await sendReport(pb, report({ app: bad }))).json.message, app, JSON.stringify(bad));
    assert.strictEqual((await sendReport(pb, report({ kind: bad }))).json.message, kind, JSON.stringify(bad));
  }
  assert.strictEqual((await sendReport(pb, report({ kind: "all" }))).json.message, kind, "only the lists take all");
  for (const route of ["/api/community/bugs", "/api/community/bugs/open", "/api/community/bugs/known"]) {
    const id = header(install());
    assert.strictEqual((await call(pb, "GET", route + "?app=tiktok", id)).json.message, app, route);
    assert.strictEqual((await call(pb, "GET", route + "?app=all", id)).json.message, app, route);
    assert.strictEqual((await call(pb, "GET", route + "?kind=idea", id)).json.message, kind, route);
  }
  // Empty or null is the same as left out.
  const blank = await sendReport(pb, report({ app: "", kind: null }));
  assert.deepStrictEqual([blank.json.app, blank.json.kind], ["instagram", "bug"]);
});

test("title prefixes: each kind loses its own", async () => {
  const cases = [
    ["suggestion", "feat: Hide the Reels tab", "Hide the Reels tab"],
    ["suggestion", "Feat : bug: Hide the Reels tab", "Hide the Reels tab"],
    ["suggestion", "Feature to hide the Reels tab", "Feature to hide the Reels tab"],
    ["suggestion", "Reels tab feat: hide it", "Reels tab feat: hide it"],
    ["bug", "feat: Tab bar covers the keyboard", "feat: Tab bar covers the keyboard"],
  ];
  for (const [kind, typed, kept] of cases) {
    const sent = await sendReport(quick, report({ kind, title: typed, others: [] }));
    assert.strictEqual(sent.json.title, kept, typed);
    assert.strictEqual(github.state.issues.get(sent.json.issue).title, (kind === "bug" ? "bug: " : "feat: ") + kept);
  }
});

test("a label GitHub refuses is left off, and the report still goes out", async () => {
  // A server that hasn't seen the labels yet.
  const fresh = await startServer({ BUG_REVIEW: "off" });
  github.state.labels = new Set(["bug"]);
  github.state.refuseLabels = new Set(["Pinterest", "Downloads"]);
  try {
    const sent = await sendReport(fresh, report({ app: "pinterest", patch: "Downloads", others: [] }));
    assert.strictEqual(sent.json.state, "open", sent.text);
    assert.deepStrictEqual(github.state.issues.get(sent.json.issue).labels, ["bug", "from the app"]);
  } finally {
    github.state.refuseLabels = new Set();
  }
  // Without its app's label, the last line still says whose it is.
  github.state.labels.delete("Pinterest");
  github.state.refuseLabels = new Set(["Pinterest"]);
  const bare = await startServer({ BUG_REVIEW: "off" });
  try {
    const sent = await sendReport(bare, report({ app: "pinterest", others: [],
      what: "It broke.\n\n---\n\nReported in the Reddit app" }));
    const issue = github.state.issues.get(sent.json.issue);
    assert.ok(!issue.labels.includes("Pinterest") && issue.body.endsWith("\nReported in the Pinterest app\n"), issue.body);
    const listed = async (app) =>
      (await call(bare, "GET", `/api/community/bugs/open?app=${app}`)).json.items.some((i) => i.number === sent.json.issue);
    assert.deepStrictEqual([await listed("pinterest"), await listed("instagram"), await listed("reddit")],
      [true, false, false]);
  } finally {
    github.state.refuseLabels = new Set();
  }
  // Asked again next time, not remembered as there.
  const again = await sendReport(fresh, report({ app: "pinterest", patch: "Downloads", others: [] }));
  assert.deepStrictEqual(github.state.issues.get(again.json.issue).labels, ["bug", "from the app", "Pinterest", "Downloads"]);
  // A patch named like the other kind's label doesn't turn the report into it.
  const odd = await sendReport(quick, suggestion({ patch: "bug" }));
  assert.deepStrictEqual(github.state.issues.get(odd.json.issue).labels, ["enhancement", "from the app", "Instagram"]);
});

test("the lists: without the new queries as before, with them every app and kind", async () => {
  github.state.issues.clear();
  const fresh = await startServer({ BUG_REVIEW: "off" });
  const mine = install();
  const bug = (await sendReport(fresh, report({ install: mine, others: [] }))).json;
  const wish = (await sendReport(fresh, suggestion({ install: mine }))).json;
  const user = await account(fresh, "both@example.com");
  await sendReport(fresh, report({ app: "reddit", others: [] }), { token: user.token });
  await sendReport(fresh, suggestion(), { token: user.token });

  // Own reports.
  for (const route of ["/api/community/bugs", `/api/community/bugs?install=${mine}`]) {
    const list = await call(fresh, "GET", route, header(mine));
    assert.deepStrictEqual(list.json.items.map((r) => r.id), [bug.id], route);
    assert.deepStrictEqual(Object.keys(list.json).sort(), ["installHeader", "items", "same"]);
  }
  const both = await call(fresh, "GET", "/api/community/bugs?kind=all", header(mine));
  assert.deepStrictEqual(both.json.items.map((r) => [r.id, r.kind]), [[wish.id, "suggestion"], [bug.id, "bug"]]);
  // Signed in: the account's other apps and suggestions stay out too.
  const signedIn = async (query) =>
    (await call(fresh, "GET", "/api/community/bugs" + query, { token: user.token })).json.items;
  assert.deepStrictEqual(await signedIn(""), []);
  assert.strictEqual((await signedIn("?app=reddit")).length, 1);
  assert.strictEqual((await signedIn("?kind=all")).length, 1);

  // Issues made on GitHub: by hand with no app, and through the forms, which name it in the text.
  const form = (number, app, labels, title) => github.state.issues.set(number, { number, state: "open", labels, title,
    body: app ? `### App\n\n${app}\n\n### What happened?\n\nIt broke.` : "It broke.",
    html_url: `https://github.com/${mock.REPO}/issues/${number}` });
  form(900, "", ["bug"], "bug: An old one");
  form(901, "Instagram", ["bug", "Hide ads"], "bug: From the form");
  form(902, "YouTube Music", ["bug", "Player tweaks"], "bug: Music broke");
  form(903, "Instagram", ["enhancement"], "feat: Art size");
  form(904, "", ["bug", "youtube music", "Instagram"], "bug: Both apps");
  form(905, "Instagram", ["bug", "enhancement"], "bug: Both kinds");
  await hook(fresh, "issues", { action: "labeled", repository, issue: {} });

  const list = async (query) => (await call(fresh, "GET", "/api/community/bugs/open" + query)).json;
  const numbers = async (query) => (await list(query)).items.map((i) => i.number);
  const search = (q) => `https://github.com/${mock.REPO}/issues?q=` + encodeURIComponent("is:issue is:open " + q);

  const open = await list("");
  assert.deepStrictEqual(open.items.map((i) => i.number), [905, 904, 901, 900, bug.issue].sort((a, b) => b - a));
  assert.strictEqual(open.total, 5);
  assert.strictEqual(open.url, search("label:bug"));
  assert.deepStrictEqual(Object.keys(open.items[0]).sort(),
    ["comments", "created", "fromApp", "labels", "number", "title", "updated", "url"]);
  assert.deepStrictEqual(open.items.find((i) => i.number === bug.issue).labels, ["Navigation bar"], "no app label");
  assert.deepStrictEqual(open.items.find((i) => i.number === 904).labels, []);
  assert.deepStrictEqual(open.items.find((i) => i.number === 905).labels, ["enhancement"]);
  assert.strictEqual((await call(fresh, "GET", "/api/community/bugs/known")).json.open, 5);
  assert.strictEqual((await call(fresh, "GET", "/api/community/bugs/known?patch=Hide%20ads")).json.open, 1);

  // What a new app asks for.
  assert.deepStrictEqual(open.kinds, ["bug", "suggestion"]);
  assert.deepStrictEqual(open.apps, Object.keys(APPS));
  assert.strictEqual((await numbers("?app=youtubemusic")).join(), "904,902");
  assert.strictEqual((await numbers("?app=reddit")).length, 1);
  assert.strictEqual((await numbers("?app=x")).length, 0);
  const wished = await list("?kind=suggestion");
  assert.strictEqual(wished.total, 4);
  assert.ok(wished.items.some((i) => i.number === 903 && i.title === "Art size" && !i.labels.includes("enhancement")));

  const all = await list("?kind=all");
  assert.strictEqual(all.total, 8, "an issue with both labels once");
  assert.deepStrictEqual(all.items.map((i) => i.number), all.items.map((i) => i.number).sort((a, b) => b - a));
  assert.strictEqual(all.url, search("label:bug,enhancement"));
  const kinds = Object.fromEntries(all.items.map((i) => [i.number, [i.app, i.kind, i.title]]));
  assert.deepStrictEqual(kinds[903], ["instagram", "suggestion", "Art size"]);
  assert.deepStrictEqual(kinds[905], ["instagram", "bug", "Both kinds"]);
  assert.deepStrictEqual(kinds[wish.issue], ["instagram", "suggestion", "Hide the Reels tab"]);
  assert.deepStrictEqual(all.items.find((i) => i.number === 905).labels, []);
  assert.strictEqual((await list("?app=youtubemusic&kind=all")).items[0].app, "youtubemusic");
  const counted = (await call(fresh, "GET", "/api/community/bugs/known?app=youtubemusic&kind=all&patch=Player%20tweaks")).json;
  assert.strictEqual(counted.open, 1);
  assert.strictEqual(counted.url, search('label:bug,enhancement label:"YouTube Music" label:"Player tweaks"'));

  // A new suggestion is listed at once, among suggestions only, and closing takes it out.
  github.state.lagNew = true;
  try {
    const made = (await sendReport(fresh, suggestion({ app: "x" }))).json;
    assert.deepStrictEqual(await numbers("?app=x&kind=suggestion"), [made.issue]);
    assert.deepStrictEqual(await numbers("?app=x&kind=all"), [made.issue]);
    assert.deepStrictEqual(await numbers("?app=x"), []);
    const issue = github.state.issues.get(made.issue);
    await hook(fresh, "issues", { action: "closed", repository,
      issue: Object.assign({}, issue, { state: "closed", labels: issue.labels.map((name) => ({ name })) }) });
    assert.deepStrictEqual(await numbers("?app=x&kind=all"), []);
  } finally {
    github.state.lagNew = false;
    github.state.hidden.clear();
  }
});

test("3 a day counts bugs and suggestions together", async () => {
  const id = install();
  assert.strictEqual((await sendReport(pb, report({ install: id }))).status, 200);
  assert.strictEqual((await sendReport(pb, suggestion({ install: id }))).status, 200);
  assert.strictEqual((await sendReport(pb, suggestion({ install: id }))).status, 200);
  for (const data of [report({ install: id }), suggestion({ install: id })]) {
    assert.strictEqual((await sendReport(pb, data)).status, 429);
  }
});

test("a suggestion in review, the webhook, deleting and the 30 days", async () => {
  const key = { "X-Review-Key": REVIEW_KEY };
  const user = await account(pb, "wisher@example.com", "github", "9001");
  const data = suggestion({ app: "reddit", mention: true });
  const sent = (await sendReport(pb, data, { token: user.token })).json;

  const queue = (await call(pb, "GET", "/api/community/review/queue", { headers: key })).json;
  const item = queue.items.find((i) => i.id === sent.id);
  assert.deepStrictEqual([item.kind, item.app, item.report], ["bug", "reddit", "suggestion"]);
  assert.ok(item.body.startsWith("### What should it do?\n"));
  assert.deepStrictEqual(item.labels, ["enhancement", "from the app", "Reddit", "Navigation bar"]);
  const page = await (await fetch(item.preview)).text();
  assert.ok(page.includes("<h1>feat: Hide the Reels tab</h1>"), page);
  assert.strictEqual((await call(pb, "POST", `/api/community/review/bugs/${sent.id}`,
    { body: { decision: "approve" }, headers: key })).json.decision, "approved");

  const mine = async () => (await get(pb, `/api/community/bugs/${sent.id}`, data)).json;
  const n = (await mine()).issue;
  assert.ok(github.state.issues.get(n).body.endsWith("Reported in the Reddit app by @leaver\n"));
  const issue = { number: n, title: "feat: Hide Reels for good", state: "open" };
  await hook(pb, "issues", { action: "edited", repository, issue });
  assert.strictEqual((await mine()).title, "Hide Reels for good");
  await hook(pb, "issue_comment", { action: "created", repository, issue, comment: { id: 7, body: "Good idea",
    user: { login: "southstar21dev" }, author_association: "OWNER", created_at: "2026-12-28T10:00:00Z" } });
  assert.deepStrictEqual((await mine()).replies.map((r) => r.body), ["Good idea"]);
  await hook(pb, "issues", { action: "closed", repository, issue: Object.assign({ state_reason: "completed" }, issue) });
  await hook(pb, "release", { action: "published", repository, release: { tag_name: "v2.0.0", body: `* (#${n})` } });
  assert.deepStrictEqual([(await mine()).state, (await mine()).fixedIn], ["fixed", "v2.0.0"]);

  // Deleted: blanked and closed.
  assert.strictEqual((await call(pb, "DELETE", `/api/community/bugs/${sent.id}`, header(data.install))).status, 204);
  assert.strictEqual(github.state.issues.get(n).body, "Removed by the reporter.");
  assert.strictEqual(github.state.issues.get(n).state_reason, "not_planned");

  // Turned down 31 days ago: gone with the next cleanup.
  const old = (await sendReport(pb, suggestion({ app: "youtube", patch: "" }))).json;
  const at = new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString().replace("T", " ");
  const route = `/api/collections/bug_reports/records/${old.id}`;
  await call(pb, "PATCH", route, { token: pb.admin, body: { state: "rejected" } });
  await call(pb, "PATCH", route, { token: pb.admin, body: { closed: at } });
  await call(pb, "POST", "/api/crons/bug-cleanup", { token: pb.admin });
  let status;
  for (let i = 0; i < 50; i++) {
    status = (await call(pb, "GET", route, { token: pb.admin })).status;
    if (status === 404) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.strictEqual(status, 404);
});

test("the migration: reports already there become Instagram bugs, and it goes back", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "community-migrate-"));
  dirs.push(dir);
  const added = "1798416000_report_apps.js";
  // Needs the one above, so it comes later here too.
  const later = "1798848000_report_checks.js";
  const migrations = path.join(dir, "pb_migrations");
  fs.cpSync(path.join(ROOT, "pb_migrations"), migrations, { recursive: true });
  for (const name of [added, later]) fs.rmSync(path.join(migrations, name));
  const port = nextPort++;
  const url = `http://127.0.0.1:${port}`;
  const env = Object.assign({}, process.env, { DASHBOARD: "on", APP_URL: url, RATE_LIMITS: "off", GITHUB_TOKEN: "" });
  // The hooks as they are: only the data comes from before.
  const args = [`--dir=${path.join(dir, "pb_data")}`, `--hooksDir=${path.join(ROOT, "pb_hooks")}`,
    `--migrationsDir=${migrations}`];
  const run = (more, input) => execFileSync(BIN, [...more, ...args], { env, input, stdio: ["pipe", "ignore", "ignore"] });
  const serve = async (work) => {
    const server = spawn(BIN, ["serve", `--http=127.0.0.1:${port}`, "--automigrate=false", "--hooksWatch=false", ...args],
      { env, stdio: "ignore" });
    servers.push(server);
    const s = { url };
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(url + "/api/health")).ok) break;
      } catch (_) {
        // Not up yet.
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    s.admin = (await call(s, "POST", "/api/collections/_superusers/auth-with-password",
      { body: { identity: "admin@example.com", password: "admin-password-1" } })).json.token;
    try {
      return await work(s);
    } finally {
      const gone = new Promise((r) => server.once("exit", r));
      server.kill();
      await gone;
    }
  };
  const row = { install: "a".repeat(64), patch: "Look", title: "From before the change", what: "It was broken.",
    state: "checking", issue: 0 };
  const create = async (s, body) =>
    (await call(s, "POST", "/api/collections/bug_reports/records", { token: s.admin, body })).json;

  run(["migrate", "up"]);
  run(["superuser", "upsert", "admin@example.com", "admin-password-1"]);
  const before = await serve((s) => create(s, row));
  assert.ok(before.id);

  fs.copyFileSync(path.join(ROOT, "pb_migrations", added), path.join(migrations, added));
  run(["migrate", "up"]);
  const bare = await serve(async (s) => {
    const after = await stored(s, before.id);
    assert.deepStrictEqual([after.app, after.kind, after.title, after.patch, after.updated],
      ["instagram", "bug", row.title, "Look", before.updated]);
    return create(s, Object.assign({}, row, { patch: "", app: "x", kind: "suggestion" }));
  });
  assert.ok(bare.id);

  run(["migrate", "down", "1"], "y\n");
  // Serving applies what's pending, so without the file while looking.
  fs.rmSync(path.join(migrations, added));
  await serve(async (s) => {
    const back = await stored(s, before.id);
    assert.deepStrictEqual([back.title, "app" in back, "kind" in back], [row.title, false, false]);
    assert.strictEqual((await stored(s, bare.id)).patch, "Not sure");
  });
  fs.copyFileSync(path.join(ROOT, "pb_migrations", added), path.join(migrations, added));
  run(["migrate", "up"]);
});

test("Morphe Patches beside them, like Piko and HushGram", async () => {
  const data = report({ app: "youtube", steps: "", phone: null, settings: null, patches: null,
    others: [{ name: "Morphe Patches", sent: true, settings: [["Hide Shorts", "On", "clash"], ["Theme", "Dark"]] }] });
  const sent = await sendReport(quick, data);
  assert.strictEqual(sent.status, 200, sent.text);
  const issue = github.state.issues.get(sent.json.issue);
  assert.deepStrictEqual(issue.labels, ["bug", "from the app", "YouTube", "Navigation bar", "with Morphe Patches"]);
  assert.ok(issue.body.includes("<summary><b>Other patch sets</b>: Morphe Patches, 2 changed settings, 1 known clash</summary>"),
    issue.body);
  assert.ok(issue.body.includes("| Hide Shorts | On (known clash) |"));

  const unsent = await sendReport(quick, report({ app: "reddit", others: [{ name: "Morphe Patches", sent: false }] }));
  assert.ok(github.state.issues.get(unsent.json.issue).body.includes("Morphe Patches is installed (settings not sent)"));

  // A label GitHub won't make doesn't stop it.
  const fresh = await startServer({ BUG_REVIEW: "off" });
  github.state.labels.delete("with Morphe Patches");
  github.state.refuseLabels = new Set(["with Morphe Patches"]);
  try {
    const out = await sendReport(fresh, report({ app: "x", others: [{ name: "Morphe Patches", sent: false }] }));
    assert.strictEqual(out.json.state, "open", out.text);
    assert.deepStrictEqual(github.state.issues.get(out.json.issue).labels, ["bug", "from the app", "X", "Navigation bar"]);
  } finally {
    github.state.refuseLabels = new Set();
  }
});

// -------------------------------------------------------------------
// Fewer reports about the same thing, and none about old versions

/** Releases as GitHub lists them, newest first, with notes as the release script writes them. */
function releases(...list) {
  return list.map(([tag, body, day]) => ({
    tag_name: tag, prerelease: tag.includes("-"), draft: false, body: body || "",
    published_at: `${day || "2026-12-29"}T10:00:00Z`, html_url: `https://github.com/${mock.REPO}/releases/tag/${tag}`,
  }));
}

const ref = (n) => `([0ab2e4d](https://github.com/${mock.REPO}/commit/0ab2e4d8e8a6a7bc19)), refs [#${n}](https://github.com/${mock.REPO}/issues/${n})`;
const NOTES_2 = `## [2.0.0](https://github.com/${mock.REPO}/compare/v1.9.0...v2.0.0) (2026-12-29)

### 🐛 Bug Fixes

* **Instagram - Liquid Glass:** Reels captions stay, and chats keep their glass ${ref(700)}, refs [#701](https://github.com/${mock.REPO}/issues/701)
* **YouTube Music:** The player opens smoothly by @Alfiefe10 ${ref(702)}
* **YouTube - Navigation bar:** Keep the frosted edge ${ref(703)}
* 2.0.0 works in every app again

### ✨ New Features

* **Instagram:** A sheet for the **Download** button
`;

/** A server of its own, with GitHub as given. */
async function withReleases(list, env) {
  github.state.issues.clear();
  github.state.comments.clear();
  github.state.releases = list;
  return startServer(Object.assign({ BUG_REVIEW: "off" }, env));
}

const onVersion = (patches, extra) => Object.assign({ app: "Instagram 460.0.0.45.74", patches, model: "Galaxy S26 Ultra",
  android: "Android 16" }, extra);

/** An issue there already, by hand or from the form. */
function issueThere(number, title, more) {
  const issue = Object.assign({ number, state: "open", state_reason: null, labels: ["bug", "Instagram"], title, body: "It broke.",
    html_url: `https://github.com/${mock.REPO}/issues/${number}` }, more);
  github.state.issues.set(number, issue);
  return issue;
}

/** The comments on an issue, as GitHub has them. */
const commentsOn = (number) => [...github.state.comments.values()].filter((c) => c.issue === number).map((c) => c.body);

test("a report from patches older than the newest stable release isn't taken, and says how to update", async () => {
  const s = await withReleases(releases(["v2.1.0-dev.3"], ["v2.0.0", NOTES_2], ["v2.0.0-dev.9"], ["v1.9.0"]));
  try {
    const who = install();
    const send = (patches, extra) => sendReport(s, report(Object.assign({ install: who, phone: onVersion(patches) }, extra)));
    for (const old of ["v1.9.0", "1.9.0", "v2.0.0-dev.9", "v0.3.1"]) {
      const res = await send(old);
      assert.strictEqual(res.status, 400, old);
      assert.match(res.json.message, new RegExp(`^You have patches v${old.replace("v", "").replace(/\./g, "\\.")} and v2\\.0\\.0 is out`));
      assert.match(res.json.message, /Open Morphe Manager, .* Send this report again\.$/);
    }
    // Refused ones don't count, and suggestions are taken from any version.
    assert.strictEqual((await send("v2.0.0")).status, 200);
    assert.strictEqual((await send("v2.1.0-dev.1")).status, 200, "a pre-release newer than the stable one");
    assert.strictEqual((await sendReport(s, suggestion({ install: who, phone: onVersion("v1.0.0") }))).status, 200);
    // No version, or one that doesn't read: taken.
    assert.strictEqual((await sendReport(s, report({ phone: null }))).status, 200);
    assert.strictEqual((await sendReport(s, report({ phone: onVersion("a build of my own") }))).status, 200);

    // A new stable release counts as soon as GitHub says so, whether or not its list has it yet.
    await hook(s, "release", { action: "published", repository, release: releases(["v2.1.0"])[0] });
    assert.match((await sendReport(s, report({ phone: onVersion("v2.0.0") }))).json.message, /v2\.1\.0 is out/);
    assert.strictEqual((await sendReport(s, report({ phone: onVersion("v2.1.0") }))).status, 200);
  } finally {
    github.state.releases = [];
  }
});

test("GitHub not answering about releases keeps nobody from reporting, and isn't asked each time", async () => {
  github.state.failReleases = true;
  try {
    const s = await withReleases([]);
    const asked = () => github.state.requests.filter((r) => r.path.endsWith("/releases")).length;
    const before = asked();
    for (let i = 0; i < 3; i++) assert.strictEqual((await sendReport(s, report({ phone: onVersion("v0.1.0") }))).status, 200);
    assert.strictEqual(asked(), before + 1);
    const status = await call(s, "GET", "/api/community/status?app=x");
    assert.deepStrictEqual([status.status, status.json.stable, status.json.releases], [200, "", []]);
  } finally {
    github.state.failReleases = false;
  }
});

test("the status: newest versions, what changed in one app, and its own health messages", async () => {
  github.state.patches["v2.0.0"] = { patches: [
    { name: "A", compatiblePackages: [{ packageName: "com.instagram.android", targets: [{ version: "460.0.0.45.74" }, { version: null }] }] },
    { name: "B", compatiblePackages: [{ packageName: "com.google.android.apps.youtube.music", targets: [{ version: "9.51.51" }, { version: "9.40.51" }] }] },
  ] };
  const s = await withReleases(releases(["v2.1.0-dev.1", "", "2027-01-01"], ["nightly"], ["v2.0.0", NOTES_2]));
  const key = { "X-Review-Key": REVIEW_KEY };
  const write = (body) => call(s, "POST", "/api/community/review/health", { headers: key, body });
  const mine = { patch: "Navigation bar", level: "known_issue", message: "The bar hides too early.", active: true };
  assert.strictEqual((await write(mine)).json.app, "instagram");
  assert.strictEqual((await write(Object.assign({ app: "youtube" }, mine, { message: "YouTube's is fine." }))).json.app, "youtube");
  assert.strictEqual((await write(Object.assign({ app: "tiktok" }, mine))).status, 400);

  const ig = (await call(s, "GET", "/api/community/status")).json;
  assert.deepStrictEqual([ig.app, ig.stable, ig.newest, ig.supported], ["instagram", "v2.0.0", "v2.1.0-dev.1", ["460.0.0.45.74"]]);
  assert.deepStrictEqual(ig.releases.map((r) => [r.version, r.pre, r.date]),
    [["v2.1.0-dev.1", true, "2027-01-01T10:00:00Z"], ["v2.0.0", false, "2026-12-29T10:00:00Z"]]);
  assert.deepStrictEqual(ig.releases[1].notes, [
    { part: "Liquid Glass", kind: "fix", text: "Reels captions stay, and chats keep their glass", issues: [700, 701] },
    { part: "", kind: "fix", text: "2.0.0 works in every app again", issues: [] },
    { part: "", kind: "feature", text: "A sheet for the Download button", issues: [] },
  ]);
  assert.deepStrictEqual(ig.health.map((h) => h.message), [mine.message]);
  const music = (await call(s, "GET", "/api/community/status?app=youtubemusic")).json;
  assert.deepStrictEqual(music.releases[1].notes.map((n) => n.text),
    ["The player opens smoothly by @Alfiefe10", "2.0.0 works in every app again"]);
  assert.deepStrictEqual([music.supported, music.health], [["9.51.51", "9.40.51"], []]);
  // Instagram's menu from before asks without an app, and gets only its own.
  assert.deepStrictEqual((await call(s, "GET", "/api/community/health")).json.items.map((h) => h.message), [mine.message]);
  assert.strictEqual((await call(s, "GET", "/api/community/status?app=tiktok")).status, 400);
});

test("the open list says what is fixed already, and in which release", async () => {
  const closedAt = new Date().toISOString();
  const s = await withReleases(releases(["v2.1.0-dev.1", `* **Instagram:** Another go ${ref(700)}, and ${ref(704)}`], ["v2.0.0", NOTES_2]));
  issueThere(700, "bug: Captions are gone");
  issueThere(701, "bug: Chats lose their glass", { state: "closed", state_reason: "completed", closed_at: closedAt });
  issueThere(702, "bug: The player stutters", { state: "closed", labels: ["bug", "YouTube Music"], closed_at: closedAt });
  issueThere(704, "bug: The seek bar jumps", { state: "closed", closed_at: closedAt });
  issueThere(705, "bug: Closed without a fix", { state: "closed", closed_at: closedAt });
  issueThere(706, "bug: Still there");
  issueThere(707, "Removed by the reporter", { state: "closed", state_reason: "not_planned", closed_at: closedAt });
  const list = (await call(s, "GET", "/api/community/bugs/open")).json;
  assert.strictEqual(list.same, true);
  // Named again after the stable release: it came back, and that fix isn't in a stable one yet.
  assert.deepStrictEqual(list.items.map((i) => [i.number, i.fixedIn, i.fixedStable]),
    [[706, undefined, undefined], [700, "v2.1.0-dev.1", ""]]);
  assert.deepStrictEqual(list.fixed.map((i) => [i.number, i.title, i.fixedIn, i.fixedStable]),
    [[704, "The seek bar jumps", "v2.1.0-dev.1", ""], [701, "Chats lose their glass", "v2.0.0", "v2.0.0"]]);
});

test("I have this too: one comment per issue, changed as phones come and go", async () => {
  const s = await withReleases(releases(["v2.0.0"]));
  issueThere(800, "bug: The bar hides");
  const same = (who, n, phone, app) => call(s, "POST", `/api/community/bugs/same/${n}`,
    { body: { install: who, app: app || "instagram", phone } });
  const own = (who) => ({ headers: { "X-Install": who } });
  const a = install(), b = install();
  const first = await same(a, 800, onVersion("v2.0.0"));
  assert.strictEqual(first.status, 200, first.text);
  assert.deepStrictEqual([first.json.issue, first.json.title, first.json.state, first.json.url],
    [800, "The bar hides", "open", `https://github.com/${mock.REPO}/issues/800`]);
  assert.match(commentsOn(800)[0], /^\*\*1 more phone has this too\*\*\n\n- Galaxy S26 Ultra, Android 16: Instagram 460\.0\.0\.45\.74, patches v2\.0\.0\n/);
  await same(a, 800, onVersion("v2.0.0"));
  // What isn't a phone or a version doesn't go out.
  await same(b, 800, { app: "Instagram @you", patches: "https://example.com", model: "See example.com/x @you", android: "Android 16" });
  assert.strictEqual(commentsOn(800).length, 1, "still one comment");
  assert.match(commentsOn(800)[0], /\*\*2 more phones have this too\*\*[^]*\n- Android 16\n/);
  assert.ok(!/example|@/.test(commentsOn(800)[0]), commentsOn(800)[0]);
  assert.ok(!JSON.stringify([...github.state.comments.values()]).includes(a));

  assert.deepStrictEqual((await call(s, "GET", "/api/community/bugs/same", own(a))).json.items.map((i) => i.issue), [800]);
  assert.deepStrictEqual((await call(s, "GET", "/api/community/bugs", own(a))).json.same.map((i) => i.issue), [800]);
  assert.deepStrictEqual((await call(s, "GET", "/api/community/bugs/same?app=x", own(a))).json.items, []);

  // Refused: old patches, a closed issue, another app's, your own report's.
  assert.match((await same(install(), 800, onVersion("v1.9.0"))).json.message, /v2\.0\.0 is out/);
  assert.match((await same(a, 801, onVersion("v2.0.0"))).json.message, /was closed/);
  assert.match((await same(a, 800, onVersion("v2.0.0"), "x")).json.message, /was closed/);
  const mine = (await sendReport(s, report({ install: a, phone: onVersion("v2.0.0"), others: [] }))).json;
  assert.match((await same(a, mine.issue, onVersion("v2.0.0"))).json.message, /yours already/);

  // Closed with the release that fixed it: the app hears about it.
  github.state.issues.get(800).state = "closed";
  await hook(s, "issues", { action: "closed", repository, issue: { number: 800, title: "bug: The bar hides", state_reason: "completed" } });
  await hook(s, "release", { action: "published", repository, release: releases(["v2.0.1", `* **Instagram:** It stays ${ref(800)}`])[0] });
  const now = (await call(s, "GET", "/api/community/bugs/same", own(a))).json.items[0];
  assert.deepStrictEqual([now.state, now.fixedIn], ["fixed", "v2.0.1"]);

  // Taken back: off the comment, and the last one takes the comment along.
  assert.strictEqual((await call(s, "DELETE", "/api/community/bugs/same/800", own(b))).status, 204);
  assert.match(commentsOn(800)[0], /1 more phone has/);
  assert.strictEqual((await call(s, "DELETE", "/api/community/bugs/same", own(a))).status, 204);
  assert.deepStrictEqual(commentsOn(800), []);
  assert.deepStrictEqual((await call(s, "GET", "/api/community/bugs/same", own(a))).json.items, []);
});

test("I have this too while GitHub is down, and ten a day", async () => {
  const s = await withReleases([]);
  for (let n = 810; n < 821; n++) issueThere(n, `bug: Number ${n} is broken`);
  const who = install();
  const same = (n) => call(s, "POST", `/api/community/bugs/same/${n}`, { body: { install: who, phone: onVersion("v2.0.0") } });
  github.state.failEdits = true;
  try {
    assert.strictEqual((await same(810)).status, 200, "kept, and told GitHub later");
    assert.deepStrictEqual(commentsOn(810), []);
  } finally {
    github.state.failEdits = false;
  }
  await call(s, "POST", "/api/crons/bug-publish", { token: s.admin });
  for (let i = 0; i < 50 && !commentsOn(810).length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(commentsOn(810).length, 1);
  for (let n = 811; n < 820; n++) assert.strictEqual((await same(n)).status, 200, String(n));
  assert.strictEqual((await same(820)).status, 429);
  assert.strictEqual((await same(815)).status, 200, "already on that one");
});

const CRASH = { feature: "Instagram closed", patch: "Unknown patch", last: true, error: "SIGSEGV (SEGV_MAPERR); glass: top edge",
  frames: ["android::SurfaceComposerClient::Transaction::registerSurfaceControlForCallback(android::sp<android::SurfaceControl> const&)+120 (libgui.so)",
    "android::SurfaceComposerClient::Transaction::setPosition(android::sp<android::SurfaceControl> const&, float, float)+60 (libgui.so)",
    "android::nativeSetPosition(_JNIEnv*, _jclass*, long, long, float, float)+104 (libandroid_runtime.so)"] };
const crashReport = (extra, crash) => report(Object.assign({ title: "Instagram closed unexpectedly", patch: "Unknown patch", others: [],
  stopped: [Object.assign({}, CRASH, crash)] }, extra));

test("the same crash again goes to the issue that is there, as a comment that can be deleted", async () => {
  const s = await withReleases([]);
  const first = crashReport();
  const sentFirst = await sendReport(s, first);
  assert.strictEqual(sentFirst.status, 200, sentFirst.text);
  const a = sentFirst.json;
  // The same place, with other offsets and something else on the glass.
  const other = crashReport({ what: "It closed when I opened a reel from a chat." }, { error: "SIGSEGV (SEGV_ACCERR); glass: share sheet",
    frames: CRASH.frames.map((f) => f.replace(/\+\d+/, "+77")) });
  const before = github.state.issues.size;
  const sentOther = await sendReport(s, other);
  assert.strictEqual(sentOther.status, 200, sentOther.text);
  const b = sentOther.json;
  assert.strictEqual(github.state.issues.size, before, "no second issue");
  assert.deepStrictEqual([b.state, b.issue, b.url], ["open", a.issue, a.url]);
  assert.match(commentsOn(a.issue)[0], /^\*\*The same crash on another phone\*\*[^]*opened a reel from a chat[^]*Galaxy S26 Ultra/);

  // Somewhere else, another kind, a report about something else with that crash along, nothing to go by, another app.
  const apart = [crashReport({}, { frames: ["a.b(:1)", "a.c(:2)"] }), crashReport({}, { error: "SIGABRT" }),
    crashReport({ title: "The bar covers the keyboard" }), crashReport({}, { frames: [] }),
    crashReport({ app: "x", title: "X closed unexpectedly" }, { feature: "X closed" })];
  for (const data of apart) assert.notStrictEqual((await sendReport(s, data)).json.issue, a.issue);

  // Both follow the issue.
  await hook(s, "issue_comment", { action: "created", repository, issue: { number: a.issue },
    comment: { id: 5, body: "On it", user: { login: "southstar21dev" }, author_association: "OWNER", created_at: "2026-12-30T10:00:00Z" } });
  assert.deepStrictEqual((await call(s, "GET", "/api/community/bugs/" + b.id, { headers: { "X-Install": other.install } })).json.replies.length, 1);

  // The first one deletes theirs: the other's comment stays, on an issue that stays open.
  const drop = (r, data) => call(s, "DELETE", "/api/community/bugs/" + r.id, { headers: { "X-Install": data.install } });
  assert.strictEqual((await drop(a, first)).status, 204);
  const issue = github.state.issues.get(a.issue);
  assert.strictEqual(issue.state, "open");
  assert.match(issue.body, /^Removed by the reporter\./);
  assert.ok(!JSON.stringify(issue).includes("SEGV"));
  assert.strictEqual((await drop(b, other)).status, 204);
  assert.deepStrictEqual(commentsOn(a.issue), ["Removed by the reporter."]);
});

test("the tracker sees which issue a crash would join before it's approved", async () => {
  const s = await withReleases([], { BUG_REVIEW: "" });
  const first = (await sendReport(s, crashReport())).json;
  await approve(s, first.id);
  await sendReport(s, crashReport());
  const queue = (await call(s, "GET", "/api/community/review/bugs/queue", { headers: { "X-Review-Key": REVIEW_KEY } })).json;
  const number = queue.recent[0].issue;
  assert.ok(number > 0);
  assert.deepStrictEqual([queue.items.length, queue.items[0].joins, queue.recent[0].joins], [1, number, 0]);
  assert.match(queue.items[0].subtitle, new RegExp(`^Same crash as #${number}, `));
});

test("an outdated report through GitHub's form gets one comment and stays open", async () => {
  const s = await withReleases(releases(["v2.1.0-dev.1"], ["v2.0.0"]));
  const body = (v) => `### App\n\nInstagram\n\n### Patches version\n\n${v}\n\n### Phone\n\nPixel 9`;
  const opened = (number, v, more) => hook(s, "issues", { action: "opened", repository,
    issue: issueThere(number, "bug: It broke", Object.assign({ body: body(v), user: { login: "someone", type: "User" } }, more)) });
  await opened(850, "v1.9.1");
  await opened(850, "v1.9.1");
  assert.strictEqual(commentsOn(850).length, 1);
  assert.match(commentsOn(850)[0], /patches v1\.9\.1, and v2\.0\.0 is the newest version/);
  assert.strictEqual(github.state.issues.get(850).state, "open");
  await opened(851, "2.0.0-dev.3 (Manager)");
  assert.strictEqual(commentsOn(851).length, 1);
  await opened(852, "v2.0.0");
  await opened(853, "v2.1.0-dev.1");
  await opened(854, "the newest");
  await opened(855, "v1.0.0", { labels: ["enhancement"] });
  await opened(856, "v1.0.0", { labels: ["bug", "from the app"] });
  for (const n of [852, 853, 854, 855, 856]) assert.deepStrictEqual(commentsOn(n), [], String(n));
});

test("Chrome's reports are taken", async () => {
  const s = await withReleases([]);
  const sent = await sendReport(s, report({ app: "chrome", others: [] }));
  assert.strictEqual(sent.status, 200, sent.text);
  assert.ok(github.state.issues.get(sent.json.issue).labels.includes("Chrome"));
});

test("the status pages say the same, for people", async () => {
  const s = await withReleases(releases(["v2.1.0-dev.1", "* **Chrome:** A floating <b>bar</b>"], ["v2.0.0", NOTES_2]));
  issueThere(900, "bug: One");
  await call(s, "POST", "/api/community/review/health", { headers: { "X-Review-Key": REVIEW_KEY },
    body: { app: "x", patch: "Navigation bar", part: "Floating bar", level: "fixing", message: "It hides too early.", active: true } });
  // The list of app versions not known: nothing is said about it, least of all that an app isn't there.
  const list = github.state.patches["v2.0.0"];
  delete github.state.patches["v2.0.0"];
  const unknown = await call(s, "GET", "/status/instagram");
  assert.ok(unknown.status === 200 && !/Made for|Not in/.test(unknown.text), unknown.text);
  github.state.patches["v2.0.0"] = list;
  await hook(s, "release", { action: "edited", repository, release: releases(["v2.0.0"])[0] });
  const all = await call(s, "GET", "/status");
  assert.strictEqual(all.status, 200);
  assert.match(all.text, /v2\.0\.0 is the newest version, from 29 December 2026\. v2\.1\.0-dev\.1 is being tested\./);
  for (const id of Object.keys(APPS)) assert.ok(all.text.includes(`href="/status/${id}"`), id);
  const ig = await call(s, "GET", "/status/instagram");
  assert.match(ig.text, /No known issues[^]*Made for Instagram 460\.0\.0\.45\.74[^]*1 open bug report/);
  const x = await call(s, "GET", "/status/x");
  assert.match(x.text, /1 known issue[^]*Being fixed: Navigation bar, Floating bar[^]*It hides too early\./);
  const chrome = await call(s, "GET", "/status/chrome");
  assert.match(chrome.text, /Not in v2\.0\.0 yet[^]*A floating &lt;b&gt;bar/);
  assert.strictEqual((await call(s, "GET", "/status/tiktok")).status, 404);
});

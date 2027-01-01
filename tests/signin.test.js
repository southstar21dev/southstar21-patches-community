// SPDX-License-Identifier: AGPL-3.0-or-later
// Signing in end to end, with a stand-in for GitHub's sign-in: the apps' own steps (the same
// since v1.7.0), and someone else's sign-in link opened by a person who never asked for it.
//
//   node --test tests/        (PB_BIN=path/to/pocketbase, default .bin/pocketbase)
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const BIN = process.env.PB_BIN || path.join(ROOT, ".bin", "pocketbase");
const PORT = 22000 + Math.floor(Math.random() * 900);
const URL_ = `http://127.0.0.1:${PORT}`;
const BACK = URL_ + "/api/oauth2-redirect";

let server, dir, provider, providerURL, admin;
const codes = {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, route, { token, body, form, headers } = {}) {
  const res = await fetch(URL_ + route, {
    method,
    redirect: "manual",
    headers: Object.assign(form ? { "Content-Type": "application/x-www-form-urlencoded" } : { "Content-Type": "application/json" },
      token ? { Authorization: token } : {}, headers || {}),
    body: form ? new URLSearchParams(form).toString() : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {
    // A page.
  }
  return { status: res.status, json, text, headers: res.headers };
}

function startProvider() {
  provider = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const send = (status, json) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(json));
      };
      const who = (req.headers.authorization || "").replace(/^Bearer at-/, "");
      if (req.url === "/token") {
        const p = new URLSearchParams(body);
        const c = codes[p.get("code")];
        const sum = crypto.createHash("sha256").update(p.get("code_verifier") || "").digest("base64url");
        if (!c || c.challenge !== sum) return send(400, { error: "invalid_grant" });
        delete codes[p.get("code")];
        return send(200, { access_token: "at-" + c.who, token_type: "bearer" });
      }
      if (req.url === "/user") return send(200, { id: who.length, login: who, name: "Real Name", email: null });
      if (req.url === "/user/emails") return send(200, [{ email: who + "@example.com", primary: true, verified: true }]);
      return send(404, {});
    });
  });
  return new Promise((r) => provider.listen(0, "127.0.0.1", () => {
    providerURL = `http://127.0.0.1:${provider.address().port}`;
    r();
  }));
}

/** What the app does up to opening the browser: its realtime connection, and the provider's address. */
async function appStarts() {
  const methods = (await api("GET", "/api/collections/users/auth-methods")).json.oauth2.providers[0];
  const res = await fetch(URL_ + "/api/realtime", { headers: { Accept: "text/event-stream" } });
  const reader = res.body.getReader();
  const events = [];
  (async () => {
    const text = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += text.decode(value);
        for (let at; (at = buffer.indexOf("\n\n")) >= 0; buffer = buffer.slice(at + 2)) {
          const event = {};
          for (const l of buffer.slice(0, at).split("\n")) event[l.slice(0, l.indexOf(":"))] = l.slice(l.indexOf(":") + 1).trim();
          events.push(event);
        }
      }
    } catch (_) {
      // Closed.
    }
  })();
  while (!events.length) await sleep(10);
  const id = JSON.parse(events[0].data).clientId;
  assert.strictEqual((await api("POST", "/api/realtime", { body: { clientId: id, subscriptions: ["@oauth2"] } })).status, 204);
  const address = new URL(methods.authURL + encodeURIComponent(BACK));
  address.searchParams.set("state", id);
  return { id, address, verifier: methods.codeVerifier, events, close: () => reader.cancel().catch(() => {}) };
}

/** The provider said yes: the browser of [who] lands back on the server. */
function browserLands(address, who, headers) {
  const code = "code-" + crypto.randomBytes(8).toString("hex");
  codes[code] = { who, challenge: address.searchParams.get("code_challenge") };
  return { code, page: api("GET", `/api/oauth2-redirect?state=${address.searchParams.get("state")}&code=${code}`, { headers }) };
}

const ticketOf = (page) => (/name="ticket" value="([^"]+)"/.exec(page.text) || [])[1].replace(/&#43;/g, "+");
const press = (ticket, go, headers) => api("POST", "/api/oauth2-redirect", { form: { ticket, go }, headers });

async function answerTo(app) {
  for (let i = 0; i < 30; i++) {
    const e = app.events.find((x) => x.event === "@oauth2");
    if (e) return JSON.parse(e.data);
    await sleep(10);
  }
  return null;
}

const finish = (app, code) => api("POST", "/api/collections/users/auth-with-oauth2",
  { body: { provider: "github", code, codeVerifier: app.verifier, redirectURL: BACK } });

test.before(async () => {
  await startProvider();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "community-signin-"));
  const env = Object.assign({}, process.env, {
    DASHBOARD: "on",
    APP_URL: URL_, RATE_LIMITS: "off", GITHUB_CLIENT_ID: "test", GITHUB_CLIENT_SECRET: "test-secret",
  });
  const args = [`--dir=${path.join(dir, "pb_data")}`, `--hooksDir=${path.join(ROOT, "pb_hooks")}`,
    `--migrationsDir=${path.join(ROOT, "pb_migrations")}`];
  execFileSync(BIN, ["migrate", "up", ...args], { env, stdio: "ignore" });
  execFileSync(BIN, ["superuser", "upsert", "admin@example.com", "admin-password-1", ...args], { env, stdio: "ignore" });
  server = spawn(BIN, ["serve", `--http=127.0.0.1:${PORT}`, "--automigrate=false", "--hooksWatch=false", ...args],
    { env, stdio: "ignore" });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(URL_ + "/api/health")).ok) break;
    } catch (_) {
      await sleep(100);
    }
  }
  admin = (await api("POST", "/api/collections/_superusers/auth-with-password",
    { body: { identity: "admin@example.com", password: "admin-password-1" } })).json.token;
  const users = (await api("GET", "/api/collections/users", { token: admin })).json;
  users.oauth2.providers = [{ name: "github", clientId: "test", clientSecret: "test-secret",
    authURL: providerURL + "/authorize", tokenURL: providerURL + "/token", userInfoURL: providerURL + "/user" }];
  assert.strictEqual((await api("PATCH", "/api/collections/users", { token: admin, body: { oauth2: users.oauth2 } })).status, 200);
});

test.after(() => {
  if (server) server.kill();
  if (provider) provider.close();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test("signing in as the apps do: one tap on Continue, then the code arrives as before", async () => {
  const app = await appStarts();
  const { code, page } = browserLands(app.address, "glassfan");
  const shown = await page;
  assert.strictEqual(shown.status, 200);
  assert.ok(shown.text.includes("Only continue if you just tapped Sign in in the app yourself."));
  assert.ok(!shown.text.includes(code), "the code stays out of the page");
  assert.strictEqual(await answerTo(app), null, "nothing reaches the app before the tap");
  const done = await press(ticketOf(shown), "continue", { "Sec-Fetch-Site": "same-origin" });
  assert.strictEqual(done.status, 200);
  assert.ok(done.text.includes("signed in"));
  assert.deepStrictEqual(await answerTo(app), { state: app.id, code });
  const auth = await finish(app, code);
  assert.strictEqual(auth.status, 200, auth.text);
  assert.ok(auth.json.token);
  assert.strictEqual(auth.json.meta.isNew, true);
  app.close();

  // Renewed as the app does when it opens, for 180 days; signing in again starts over.
  const renew = () => api("POST", "/api/collections/users/auth-refresh", { token: auth.json.token });
  const since = async (body) => (await api("PATCH", `/api/collections/users/records/${auth.json.record.id}`, { token: admin, body })).json.signed_in;
  assert.strictEqual((await renew()).status, 200);
  assert.ok(Date.now() - Date.parse(await since({})) < 60000);
  assert.strictEqual((await renew()).json.record.signed_in, undefined, "not in the answers");
  await since({ signed_in: new Date(Date.now() - 181 * 24 * 3600 * 1000).toISOString().replace("T", " ") });
  assert.strictEqual((await renew()).status, 401);
  await since({ signed_in: "" });
  assert.strictEqual((await renew()).status, 200, "an account from before counts from now");
  assert.ok(await since({}));
});

test("someone else's sign-in link: opening it gives them nothing", async () => {
  const attacker = await appStarts();
  const { code, page } = browserLands(attacker.address, "victim");
  const shown = await page;
  assert.strictEqual(await answerTo(attacker), null);
  // The provider sending the browser back with a form (response_mode=form_post) doesn't skip the page.
  await api("POST", "/api/oauth2-redirect", { form: { state: attacker.id, code } });
  await api("POST", "/api/oauth2-redirect/", { form: { state: attacker.id, code, go: "continue" } });
  await api("HEAD", `/api/oauth2-redirect?state=${attacker.id}&code=${code}`);
  await api("POST", `/api/oauth2-redirect?state=${attacker.id}&code=${code}&go=continue`);
  // Nor does a form on another page, or a made up ticket.
  assert.strictEqual((await press(ticketOf(shown), "continue", { "Sec-Fetch-Site": "cross-site" })).status, 400);
  assert.strictEqual((await press("AAAA", "continue")).status, 400);
  assert.strictEqual(await answerTo(attacker), null);
  // Cancel tells the one waiting no, never the code.
  await press(ticketOf(shown), "cancel");
  assert.deepStrictEqual(await answerTo(attacker), { state: attacker.id, error: "access_denied" });
  assert.strictEqual((await press(ticketOf(shown), "continue")).status, 400, "a ticket works once");
  attacker.close();
});

test("the page can't be framed or cached, and nothing on it runs or is sent on", async () => {
  const app = await appStarts();
  const shown = await browserLands(app.address, "framed").page;
  assert.strictEqual(shown.headers.get("x-frame-options"), "DENY");
  assert.strictEqual(shown.headers.get("cache-control"), "no-store");
  assert.strictEqual(shown.headers.get("referrer-policy"), "no-referrer");
  const policy = shown.headers.get("content-security-policy");
  for (const p of ["default-src 'none'", "frame-ancestors 'none'", "form-action 'self'"]) assert.ok(policy.includes(p), policy);
  assert.ok(!/<script/i.test(shown.text));
  app.close();
});

test("a sign-in the person turned down at GitHub ends in the app at once", async () => {
  const app = await appStarts();
  const shown = await api("GET", `/api/oauth2-redirect?state=${app.id}&error=access_denied`);
  assert.ok(shown.text.includes("Not signed in"));
  assert.strictEqual((await answerTo(app)).error, "access_denied");
  app.close();
});

test("a sign-in nobody waits for any more says so", async () => {
  const shown = await api("GET", "/api/oauth2-redirect?state=nobody&code=x");
  assert.strictEqual((await press(ticketOf(shown), "continue")).status, 400);
  assert.strictEqual((await api("GET", "/api/oauth2-redirect")).status, 400);
});

test("the code never reaches the request log", async () => {
  await api("GET", "/api/oauth2-redirect?state=log-state&code=log-code");
  await sleep(4000);
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(path.join(dir, "pb_data", "auxiliary.db"), { readOnly: true });
  const rows = db.prepare("SELECT message || data AS row FROM _logs WHERE data LIKE '%oauth2-redirect%'").all();
  db.close();
  assert.ok(rows.length > 0);
  assert.ok(!rows.some((r) => /code|state/.test(r.row)), JSON.stringify(rows.slice(0, 3)));
});

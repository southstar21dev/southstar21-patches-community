// SPDX-License-Identifier: AGPL-3.0-or-later
// The page between Google or GitHub and the app. PocketBase's own /api/oauth2-redirect hands the
// sign-in's code to whoever's id is in the address, at once. Someone could send you a sign-in
// address with their own id in it, and end up in your account. So nothing is handed on until you
// say on this page that you started it.
//
//   GET  /api/oauth2-redirect   where Google or GitHub sends the browser: the page, with
//                               Continue and Cancel. Nothing goes to the app yet.
//   POST /api/oauth2-redirect   the button pressed. Only the page's own ticket counts: it holds
//                               the code encrypted, works once and for 5 minutes.
//
// The apps wait as they always did (PocketBase's realtime "@oauth2" message), from v1.7.0 on.

const PATH = /^\/api\/oauth2-redirect\/?$/;
const MINUTES = 5;
const TOPIC = "@oauth2";

/** Takes the code out of the address before anything logs it. */
function hide(e) {
  if (!PATH.test(e.request.url.path)) return;
  const query = e.request.url.query();
  e.set("signin", { state: query.get("state"), code: query.get("code"), error: query.get("error") });
  e.request.url.rawQuery = "";
}

/** The key tickets are locked with: new on every start, never written down. */
function key(app) {
  return app.store().getOrSet("signin:key", () => $security.randomString(32));
}

function page(e, status, view) {
  const nonce = $security.randomString(24);
  const header = e.response.header();
  header.set("Cache-Control", "no-store");
  header.set("Referrer-Policy", "no-referrer");
  header.set("X-Frame-Options", "DENY");
  header.set("X-Robots-Tag", "noindex");
  header.set("Content-Security-Policy",
    `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
  return e.html(status, $template.loadFiles(`${__hooks}/views/signin.html`)
    .render(Object.assign({ nonce: nonce, ticket: "", title: "", text: "" }, view)));
}

function gone(e) {
  return page(e, 400, { title: "That took too long", text: "Go back to the app and tap Sign in again." });
}

/** Tells the app that waits under the id [state] how it went. Returns whether it was still waiting. */
function tell(app, state, answer) {
  let client = null;
  try {
    client = app.subscriptionsBroker().clientById(state);
  } catch (_) {
    return false;
  }
  if (client.isDiscarded() || !client.hasSubscription(TOPIC)) return false;
  client.send(new SubscriptionMessage({ name: TOPIC, data: JSON.stringify(Object.assign({ state: state }, answer)) }));
  // One answer for each sign-in, as PocketBase does.
  client.unsubscribe(TOPIC);
  return true;
}

function handle(e) {
  if (!PATH.test(e.request.url.path)) return e.next();
  const method = e.request.method;
  if (method === "GET") return ask(e);
  if (method === "POST") return answer(e);
  return e.noContent(405);
}

function ask(e) {
  const got = e.get("signin") || {};
  const state = String(got.state || "");
  const code = String(got.code || "");
  if (!state || state.length > 200 || code.length > 4000) return gone(e);
  if (got.error || !code) {
    tell(e.app, state, { error: "access_denied" });
    return page(e, 200, { title: "Not signed in", text: "You can close this page and go back to the app." });
  }
  const ticket = $security.encrypt(JSON.stringify({ state: state, code: code, until: Date.now() + MINUTES * 60000 }), key(e.app));
  return page(e, 200, { ticket: ticket });
}

function answer(e) {
  // A form on someone else's page, or Google answering with a form of its own, never counts.
  const from = e.request.header.get("Sec-Fetch-Site");
  if (from && from !== "same-origin") return gone(e);
  const body = e.requestInfo().body || {};
  const sealed = String(body.ticket || "");
  let ticket = null;
  // PocketBase's decrypt breaks on anything shorter than a real one.
  if (!/^[A-Za-z0-9+/=]{60,9000}$/.test(sealed)) return gone(e);
  try {
    ticket = JSON.parse(toString($security.decrypt(sealed, key(e.app))));
  } catch (_) {
    // Not one of ours, or from before a restart.
  }
  if (!ticket || !(ticket.until > Date.now()) || !once(e.app, sealed, ticket.until)) return gone(e);
  if (body.go !== "continue") {
    tell(e.app, ticket.state, { error: "access_denied" });
    return page(e, 200, { title: "Not signed in", text: "Nothing was shared. You can close this page." });
  }
  if (!tell(e.app, ticket.state, { code: ticket.code })) return gone(e);
  return page(e, 200, { title: "You're signed in", text: "Go back to the app. You can close this page." });
}

/** True the first time a ticket is used. The used ones are remembered until they'd have expired. */
function once(app, sealed, until) {
  const now = Date.now();
  let first = false;
  app.store().setFunc("signin:used", (old) => {
    const used = JSON.parse(old || "{}");
    for (const k of Object.keys(used)) if (used[k] < now) delete used[k];
    const id = $security.sha256(sealed);
    first = !used[id];
    used[id] = until;
    return JSON.stringify(used);
  });
  return first;
}

module.exports = { hide, handle };

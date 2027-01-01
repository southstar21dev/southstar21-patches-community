// SPDX-License-Identifier: AGPL-3.0-or-later
// Ending sign-ins. PocketBase's tokens are good until they run out (5 days, renewed while the app
// is used), whatever the phone does with them. So:
//
//   POST /api/community/signout   ends the sign-in it's sent with, or with {"everywhere": true}
//                                 every one of the account's. The app forgets its token as before.
//
// And a sign-in is renewed for 180 days at most: after that you sign in again.
//
// Kept of an ended sign-in: a one-way hash of its token, until the token would have run out.

const DAY = 24 * 3600 * 1000;
const MAX_DAYS = 180;

function tokenOf(e) {
  return (e.request.header.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
}

function hash(token) {
  return $security.sha256("southstar21-session:" + token);
}

function dbTime(ms) {
  return new Date(ms).toISOString().replace("T", " ");
}

/** On every request with a sign-in: an ended one is no sign-in. */
function check(e) {
  const user = require(`${__hooks}/bugs.js`).userOf(e);
  if (user && e.app.countRecords("ended_sessions", $dbx.hashExp({ token: hash(tokenOf(e)) })) > 0) {
    throw new UnauthorizedError("You were signed out.");
  }
  return e.next();
}

/** POST /api/community/signout */
function signOut(e) {
  const user = require(`${__hooks}/bugs.js`).userOf(e);
  if (!user) throw new UnauthorizedError("You're not signed in.");
  if ((e.requestInfo().body || {}).everywhere === true) {
    const record = e.app.findRecordById("users", user.id);
    // Every token is signed with this too.
    record.refreshTokenKey();
    e.app.save(record);
    return e.json(200, { signedOut: "everywhere" });
  }
  const token = tokenOf(e);
  const row = new Record(e.app.findCollectionByNameOrId("ended_sessions"));
  row.set("token", hash(token));
  row.set("until", dbTime($security.parseUnverifiedJWT(token).exp * 1000));
  e.app.save(row);
  return e.json(200, { signedOut: "here" });
}

/** Signed in with Google or GitHub just now: the 180 days start. */
function started(app, id) {
  app.db().newQuery("UPDATE users SET signed_in = {:now} WHERE id = {:id}").bind({ now: dbTime(Date.now()), id: id }).execute();
}

/** Renewing a sign-in: not for ever. An account from before this counts from now. */
function renew(e) {
  const since = e.record.getDateTime("signed_in");
  if (since.isZero()) started(e.app, e.record.id);
  else if (since.unix() * 1000 < Date.now() - MAX_DAYS * DAY) throw new UnauthorizedError("Sign in again to carry on.");
  return e.next();
}

/** Daily: ended sign-ins that would have run out by now. */
function cleanup(app) {
  app.db().newQuery("DELETE FROM ended_sessions WHERE until < {:now}").bind({ now: dbTime(Date.now()) }).execute();
}

module.exports = { check, signOut, started, renew, cleanup };

// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference path="../pb_data/types.d.ts" />

// The community server: who may do what is in the collections' rules (pb_migrations), what
// happens here is in community.js.

onBootstrap((e) => {
  const setup = require(`${__hooks}/setup.js`);
  // Before anything opens: with these settings wrong, the server stays off.
  setup.check();
  e.next();
  setup.apply(e.app);
});

// Every request: see guard.js. The numbers place each step among PocketBase's own: its request log
// starts at -1040, it knows who's signed in from -1020, and its limits count at -1000.
routerUse(new Middleware((e) => require(`${__hooks}/guard.js`).around(e), -1038));
routerUse(new Middleware((e) => require(`${__hooks}/guard.js`).door(e), -1005));
routerUse(new Middleware((e) => require(`${__hooks}/sessions.js`).check(e), -995));
routerUse(new Middleware((e) => require(`${__hooks}/guard.js`).size(e), -990));

// Signing in: a page asks before the app gets the code, see signin.js. Hiding the code comes right
// after PocketBase's request log starts (-1040), so the log and the limits never see it.
routerUse(new Middleware((e) => {
  require(`${__hooks}/signin.js`).hide(e);
  return e.next();
}, -1035));
routerUse(new Middleware((e) => require(`${__hooks}/signin.js`).handle(e)));

onRecordCreate((e) => {
  require(`${__hooks}/community.js`).prepareUser(e.record);
  e.next();
}, "users");

onRecordUpdateRequest((e) => {
  require(`${__hooks}/community.js`).checkHandle(e);
  e.next();
}, "users");

// What others see of an account: its handle, avatar and when it joined.
onRecordEnrich((e) => {
  if (!e.requestInfo || !e.requestInfo.hasSuperuserAuth()) e.record.hide("verified", "emailVisibility", "updated");
  e.next();
}, "users");

onRecordCreateRequest((e) => {
  require(`${__hooks}/community.js`).prepareTheme(e);
  e.next();
}, "themes");

onRecordUpdate((e) => {
  require(`${__hooks}/community.js`).prepareThemeUpdate(e.record);
  e.next();
}, "themes");

onRecordAfterCreateSuccess((e) => {
  require(`${__hooks}/community.js`).recountRatings(e.app, e.record.getString("theme"));
  e.next();
}, "ratings");

onRecordAfterUpdateSuccess((e) => {
  require(`${__hooks}/community.js`).recountRatings(e.app, e.record.getString("theme"));
  e.next();
}, "ratings");

onRecordAfterDeleteSuccess((e) => {
  require(`${__hooks}/community.js`).recountRatings(e.app, e.record.getString("theme"));
  e.next();
}, "ratings");

// Deleting an account takes its bug reports with it (cascade), and blanks their issues. The issues
// are listed first, so none is forgotten when GitHub is down; the header says how many there are.
onRecordDeleteRequest((e) => {
  const bugs = require(`${__hooks}/bugs.js`);
  const issues = bugs.issuesOf(e.app, e.record.id);
  for (const i of issues) bugs.removeLater(e.app, i.issue, i.comment);
  if (issues.length) e.requestEvent.response.header().set("X-Issues-To-Blank", String(issues.length));
  e.next();
  bugs.blankIssues(e.app, issues);
}, "users");

// A bug report approved (or turned down) in the dashboard: see bugs.js.
onRecordUpdate((e) => {
  require(`${__hooks}/bugs.js`).prepareUpdate(e.record);
  e.next();
}, "bug_reports");

onRecordAfterUpdateSuccess((e) => {
  e.next();
  require(`${__hooks}/bugs.js`).afterUpdate($app, e.record);
}, "bug_reports");

routerAdd("POST", "/api/community/themes/{id}/add", (e) => require(`${__hooks}/community.js`).addTheme(e));

routerAdd("GET", "/api/community/top", (e) => require(`${__hooks}/community.js`).top(e));

routerAdd("POST", "/api/community/themes/{id}/report", (e) => require(`${__hooks}/community.js`).report(e));

cronAdd("theme-of-the-month", "10 0 1 * *", () => {
  require(`${__hooks}/community.js`).pickThemeOfTheMonth($app);
  require(`${__hooks}/status.js`).note($app, "theme-of-the-month");
});

routerAdd("GET", "/api/community/creators", (e) => require(`${__hooks}/community.js`).creators(e));

routerAdd("GET", "/t/{id}", (e) => require(`${__hooks}/community.js`).themePage(e));

// Bug reports from the app, sent on to GitHub: see bugs.js. Up to 4 screenshots of 10 MB each.

routerAdd("POST", "/api/community/bugs", (e) => require(`${__hooks}/bugs.js`).create(e), $apis.bodyLimit(45 << 20));

routerAdd("GET", "/api/community/bugs", (e) => require(`${__hooks}/bugs.js`).list(e));

routerAdd("GET", "/api/community/bugs/known", (e) => require(`${__hooks}/bugs.js`).known(e));
routerAdd("GET", "/api/community/bugs/open", (e) => require(`${__hooks}/bugs.js`).openList(e));

// "I have this too", instead of one more report: see same.js.

routerAdd("GET", "/api/community/bugs/same", (e) => require(`${__hooks}/same.js`).list(e));
routerAdd("DELETE", "/api/community/bugs/same", (e) => require(`${__hooks}/same.js`).removeAll(e));
routerAdd("POST", "/api/community/bugs/same/{issue}", (e) => require(`${__hooks}/same.js`).add(e));
routerAdd("DELETE", "/api/community/bugs/same/{issue}", (e) => require(`${__hooks}/same.js`).remove(e));

routerAdd("GET", "/api/community/bugs/{id}", (e) => require(`${__hooks}/bugs.js`).view(e));

routerAdd("DELETE", "/api/community/bugs/{id}", (e) => require(`${__hooks}/bugs.js`).remove(e));

routerAdd("POST", "/api/community/github/webhook", (e) => {
  // A wrong signature throws, so only GitHub's own calls are noted.
  require(`${__hooks}/bugs.js`).webhook(e);
  require(`${__hooks}/status.js`).note(e.app, "webhook");
});

// Signing out, and how long a sign-in lasts: see sessions.js.

routerAdd("POST", "/api/community/signout", (e) => require(`${__hooks}/sessions.js`).signOut(e));

onRecordAuthWithOAuth2Request((e) => {
  e.next();
  if (e.record) require(`${__hooks}/sessions.js`).started(e.app, e.record.id);
}, "users");

onRecordAuthRefreshRequest((e) => require(`${__hooks}/sessions.js`).renew(e), "users");

cronAdd("sessions-cleanup", "50 3 * * *", () => require(`${__hooks}/sessions.js`).cleanup($app));

cronAdd("bug-publish", "*/5 * * * *", () => {
  require(`${__hooks}/bugs.js`).retry($app);
  require(`${__hooks}/status.js`).note($app, "bug-publish");
});

cronAdd("bug-cleanup", "40 3 * * *", () => {
  require(`${__hooks}/bugs.js`).cleanup($app);
  require(`${__hooks}/status.js`).note($app, "bug-cleanup");
});

// Reviewing from my issue tracker app: see review.js.

routerAdd("GET", "/api/community/review/queue", (e) => require(`${__hooks}/review.js`).queue(e));

routerAdd("POST", "/api/community/review/{id}", (e) => require(`${__hooks}/review.js`).decide(e));

routerAdd("GET", "/review/{id}", (e) => require(`${__hooks}/review.js`).previewPage(e));

routerAdd("GET", "/api/community/review/bugs/queue", (e) => require(`${__hooks}/review.js`).bugQueue(e));

routerAdd("POST", "/api/community/review/bugs/{id}", (e) => require(`${__hooks}/review.js`).bugDecide(e));

routerAdd("GET", "/review/bug/{id}", (e) => require(`${__hooks}/review.js`).bugPreview(e));

routerAdd("GET", "/review/bug/{id}/shot/{n}", (e) => require(`${__hooks}/review.js`).bugShot(e));

// The newest releases and how each app is doing: see releases.js, and the same as a page in status-page.js.

routerAdd("GET", "/api/community/status", (e) => require(`${__hooks}/releases.js`).status(e));

routerAdd("GET", "/status", (e) => require(`${__hooks}/status-page.js`).index(e));

routerAdd("GET", "/status/{app}", (e) => require(`${__hooks}/status-page.js`).page(e));

// Health status messages: see health.js. Read by the app, written from my tracker app.

routerAdd("GET", "/api/community/health", (e) => require(`${__hooks}/health.js`).list(e));

routerAdd("GET", "/api/community/review/health", (e) => require(`${__hooks}/health.js`).reviewList(e));

routerAdd("POST", "/api/community/review/health", (e) => require(`${__hooks}/health.js`).create(e));

routerAdd("POST", "/api/community/review/health/{id}", (e) => require(`${__hooks}/health.js`).update(e));

routerAdd("DELETE", "/api/community/review/health/{id}", (e) => require(`${__hooks}/health.js`).remove(e));

// How the server is doing, read by my tracker on this Mac: see status.js.

routerAdd("GET", "/api/community/review/status", (e) => require(`${__hooks}/status.js`).status(e));

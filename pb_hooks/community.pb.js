// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference path="../pb_data/types.d.ts" />

// The community server: who may do what is in the collections' rules (pb_migrations), what
// happens here is in community.js.

onBootstrap((e) => {
  e.next();
  require(`${__hooks}/setup.js`).apply(e.app);
});

onRecordCreate((e) => {
  require(`${__hooks}/community.js`).prepareUser(e.record);
  e.next();
}, "users");

onRecordCreateRequest((e) => {
  require(`${__hooks}/community.js`).prepareTheme(e);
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

routerAdd("POST", "/api/community/themes/{id}/add", (e) => require(`${__hooks}/community.js`).addTheme(e));

routerAdd("GET", "/api/community/top", (e) => require(`${__hooks}/community.js`).top(e));

routerAdd("POST", "/api/community/themes/{id}/report", (e) => require(`${__hooks}/community.js`).report(e));

cronAdd("theme-of-the-month", "10 0 1 * *", () => require(`${__hooks}/community.js`).pickThemeOfTheMonth($app));

routerAdd("GET", "/api/community/creators", (e) => require(`${__hooks}/community.js`).creators(e));

routerAdd("GET", "/t/{id}", (e) => require(`${__hooks}/community.js`).themePage(e));

// Reviewing from my issue tracker app: see review.js.

routerAdd("GET", "/api/community/review/queue", (e) => require(`${__hooks}/review.js`).queue(e));

routerAdd("POST", "/api/community/review/{id}", (e) => require(`${__hooks}/review.js`).decide(e));

routerAdd("GET", "/review/{id}", (e) => require(`${__hooks}/review.js`).previewPage(e));

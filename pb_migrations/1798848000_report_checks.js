// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference path="../pb_data/types.d.ts" />

// Fewer reports about the same thing (pb_hooks/same.js):
//
//   same_here      "I have this too": one row per phone and issue, with the phone's line that goes to
//                  the issue. The install's hash only, as with reports.
//   issue_notes    the one comment of ours on each issue that lists those phones, so it is changed
//                  rather than written again. "pending": GitHub hasn't taken the last change yet.
//   bug_reports    "comment": the comment a crash report became on an issue that was there already,
//                  0 for a report with an issue of its own. Chrome is one of the apps.
//   issue_removals the same: a comment to blank instead of an issue.
//   health_status  the app a message is for. The ones already here are Instagram's.
//
// Going back drops the rows of the two new tables. Chrome's reports go with it, and a report that
// became a comment has no issue any more: its comment stays on GitHub.
const APPS = ["instagram", "youtubemusic", "reddit", "x", "youtube", "pinterest", "chrome"];

migrate((app) => {
  const locked = { listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null };
  app.save(new Collection(Object.assign({
    type: "base",
    name: "same_here",
    fields: [
      { name: "install", type: "text", required: true, min: 64, max: 64 },
      { name: "keyed", type: "bool", hidden: true },
      { name: "app", type: "select", required: true, maxSelect: 1, values: APPS },
      { name: "issue", type: "number", required: true, onlyInt: true, min: 1 },
      // As GitHub had them: what the app lists under Your reports.
      { name: "title", type: "text", max: 200 },
      { name: "url", type: "url" },
      // {"app", "patches", "model", "android"}, each checked to be only that.
      { name: "phone", type: "json", maxSize: 2048 },
      { name: "closed", type: "date" },
      { name: "close_reason", type: "text", max: 20 },
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_same_here_once ON same_here (issue, install)",
      "CREATE INDEX idx_same_here_install ON same_here (install, created)",
      "CREATE INDEX idx_same_here_closed ON same_here (closed)",
    ],
  }, locked)));
  app.save(new Collection(Object.assign({
    type: "base",
    name: "issue_notes",
    fields: [
      { name: "issue", type: "number", required: true, onlyInt: true, min: 1 },
      { name: "comment", type: "number", onlyInt: true, min: 0 },
      { name: "pending", type: "bool" },
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_issue_notes_issue ON issue_notes (issue)",
      "CREATE INDEX idx_issue_notes_pending ON issue_notes (pending)",
    ],
  }, locked)));

  const bugs = app.findCollectionByNameOrId("bug_reports");
  bugs.fields.add(new NumberField({ name: "comment", onlyInt: true, min: 0 }));
  bugs.fields.getByName("app").values = APPS;
  app.save(bugs);

  const removals = app.findCollectionByNameOrId("issue_removals");
  removals.fields.add(new NumberField({ name: "comment", onlyInt: true, min: 0 }));
  removals.indexes = ["CREATE UNIQUE INDEX idx_issue_removals_issue ON issue_removals (issue, comment)"];
  app.save(removals);

  const health = app.findCollectionByNameOrId("health_status");
  health.fields.add(new SelectField({ name: "app", maxSelect: 1, values: APPS }));
  app.save(health);
  // Straight to the table, so "updated" stays as it was.
  app.db().newQuery("UPDATE health_status SET app = 'instagram'").execute();
}, (app) => {
  app.delete(app.findCollectionByNameOrId("same_here"));
  app.delete(app.findCollectionByNameOrId("issue_notes"));

  app.db().newQuery("DELETE FROM bug_reports WHERE app = 'chrome'").execute();
  app.db().newQuery("UPDATE bug_reports SET issue = 0, url = '' WHERE comment > 0").execute();
  const bugs = app.findCollectionByNameOrId("bug_reports");
  bugs.fields.removeByName("comment");
  bugs.fields.getByName("app").values = APPS.filter((a) => a !== "chrome");
  app.save(bugs);

  app.db().newQuery("DELETE FROM issue_removals WHERE comment > 0").execute();
  const removals = app.findCollectionByNameOrId("issue_removals");
  removals.indexes = ["CREATE UNIQUE INDEX idx_issue_removals_issue ON issue_removals (issue)"];
  removals.fields.removeByName("comment");
  app.save(removals);

  app.db().newQuery("DELETE FROM health_status WHERE app != 'instagram' AND app != ''").execute();
  const health = app.findCollectionByNameOrId("health_status");
  health.fields.removeByName("app");
  app.save(health);
});

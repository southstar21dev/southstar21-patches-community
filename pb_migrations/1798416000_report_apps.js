// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference path="../pb_data/types.d.ts" />

// Reports from every app, and suggestions next to bugs: which app sent each one, and which of
// the two it is. The ones already here are Instagram bugs. A suggestion needn't name a patch.
// Going back drops the two fields and keeps the reports ("Not sure" for a missing patch): a
// suggestion still waiting then would be taken for a bug, so turn those down or approve them
// first.
migrate((app) => {
  const bugs = app.findCollectionByNameOrId("bug_reports");
  bugs.fields.add(new SelectField({
    name: "app", required: true, maxSelect: 1,
    values: ["instagram", "youtubemusic", "reddit", "x", "youtube", "pinterest"],
  }));
  bugs.fields.add(new SelectField({ name: "kind", required: true, maxSelect: 1, values: ["bug", "suggestion"] }));
  bugs.fields.getByName("patch").required = false;
  app.save(bugs);
  // Straight to the table: no hooks, and "updated" stays as it was.
  app.db().newQuery("UPDATE bug_reports SET app = 'instagram', kind = 'bug'").execute();
}, (app) => {
  app.db().newQuery("UPDATE bug_reports SET patch = 'Not sure' WHERE patch = ''").execute();
  const bugs = app.findCollectionByNameOrId("bug_reports");
  bugs.fields.getByName("patch").required = true;
  bugs.fields.removeByName("app");
  bugs.fields.removeByName("kind");
  app.save(bugs);
});

// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference path="../pb_data/types.d.ts" />

// Issues on GitHub whose report was deleted here and whose text still has to go: kept until GitHub
// says yes (pb_hooks/bugs.js). Only the issue's number, nothing about who deleted it.
//
// Going back drops the list, so let it run empty first.
migrate((app) => {
  try {
    app.findCollectionByNameOrId("issue_removals");
    return;
  } catch (_) {
    // Not there yet.
  }
  app.save(new Collection({
    type: "base",
    name: "issue_removals",
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
    fields: [
      { name: "issue", type: "number", required: true, onlyInt: true, min: 1 },
      { name: "tries", type: "number", onlyInt: true, min: 0 },
      // What GitHub said last, for the dashboard.
      { name: "error", type: "text", max: 300 },
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
    indexes: ["CREATE UNIQUE INDEX idx_issue_removals_issue ON issue_removals (issue)"],
  }));
}, (app) => {
  try {
    app.delete(app.findCollectionByNameOrId("issue_removals"));
  } catch (_) {
    // Gone already.
  }
});

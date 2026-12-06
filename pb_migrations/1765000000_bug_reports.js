// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference path="../pb_data/types.d.ts" />

// Bug reports sent from the app. Only the server reads and writes them (pb_hooks/bugs.js, the
// /api/community/bugs routes); I read them and approve them in the dashboard. Each one keeps a
// hash of the install that sent it, never the install's id.
//
// state: checking (waiting for my OK), approved (OK given, on its way to GitHub), open, closed
// (on GitHub) or rejected (stays private). The app never sees "approved": to it that's still
// checking.
migrate((app) => {
  const users = app.findCollectionByNameOrId("users");
  const bugs = new Collection({
    type: "base",
    name: "bug_reports",
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
    fields: [
      { name: "install", type: "text", required: true, min: 64, max: 64 },
      // Only when the sender was signed in: their reports go with their account.
      { name: "user", type: "relation", maxSelect: 1, cascadeDelete: true, collectionId: users.id },
      { name: "patch", type: "text", required: true, max: 60 },
      { name: "title", type: "text", required: true, max: 120 },
      { name: "what", type: "text", required: true, max: 4000 },
      { name: "steps", type: "text", max: 4000 },
      // What the sender left on: {"phone", "settings", "patches", "others"}.
      { name: "details", type: "json", maxSize: 524288 },
      // The sender's GitHub login, only when they asked to be mentioned.
      { name: "mention_login", type: "text", max: 39 },
      // Kept only until the issue exists, then attached to it and deleted here.
      {
        name: "shots", type: "file", maxSelect: 4, maxSize: 10485760, protected: true,
        mimeTypes: ["image/png", "image/jpeg", "image/webp"],
      },
      {
        name: "state", type: "select", required: true, maxSelect: 1,
        values: ["checking", "approved", "open", "closed", "rejected"],
      },
      // GitHub's reason when the issue was closed: completed or not_planned.
      { name: "close_reason", type: "text", max: 20 },
      { name: "issue", type: "number", onlyInt: true, min: 0 },
      { name: "url", type: "url" },
      // The release a fix landed in, as v1.7.1.
      { name: "fixed_in", type: "text", max: 60 },
      // The comments on the issue, read only in the app: [{id, author, owner, body, created}].
      { name: "replies", type: "json", maxSize: 2097152 },
      // Why publishing failed last, for the dashboard.
      { name: "error", type: "text", max: 500 },
      { name: "published", type: "date" },
      { name: "closed", type: "date" },
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
    indexes: [
      "CREATE INDEX idx_bug_reports_install ON bug_reports (install, created)",
      "CREATE INDEX idx_bug_reports_user ON bug_reports (user)",
      "CREATE INDEX idx_bug_reports_issue ON bug_reports (issue)",
      "CREATE INDEX idx_bug_reports_state ON bug_reports (state, closed)",
    ],
  });
  app.save(bugs);
}, (app) => {
  app.delete(app.findCollectionByNameOrId("bug_reports"));
});

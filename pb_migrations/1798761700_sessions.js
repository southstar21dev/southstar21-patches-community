// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference path="../pb_data/types.d.ts" />

// Ended sign-ins, and when an account last signed in with Google or GitHub (pb_hooks/sessions.js).
// Nobody but the server and the dashboard reads either.
migrate((app) => {
  const users = app.findCollectionByNameOrId("users");
  if (!users.fields.getByName("signed_in")) {
    users.fields.add(new DateField({ name: "signed_in", hidden: true }));
    app.save(users);
  }
  try {
    app.findCollectionByNameOrId("ended_sessions");
    return;
  } catch (_) {
    // Not there yet.
  }
  app.save(new Collection({
    type: "base",
    name: "ended_sessions",
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
    fields: [
      { name: "token", type: "text", required: true, min: 64, max: 64 },
      { name: "until", type: "date", required: true },
    ],
    indexes: ["CREATE UNIQUE INDEX idx_ended_sessions_token ON ended_sessions (token)"],
  }));
}, (app) => {
  try {
    app.delete(app.findCollectionByNameOrId("ended_sessions"));
  } catch (_) {
    // Gone already.
  }
  const users = app.findCollectionByNameOrId("users");
  if (users.fields.getByName("signed_in")) {
    users.fields.removeByName("signed_in");
    app.save(users);
  }
});

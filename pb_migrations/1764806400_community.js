// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference path="../pb_data/types.d.ts" />

// The community's tables: accounts (users), the themes people share, their ratings, and the
// installs that added each theme. Sign-in, rate limits and the other settings are applied from
// the environment on every start (pb_hooks/setup.js), not here.
migrate((app) => {
  // Accounts: Google or GitHub only. Public is a handle and one of the built-in avatars, never
  // a real name or a picture.
  const users = app.findCollectionByNameOrId("users");
  users.fields.removeByName("name");
  users.fields.removeByName("avatar");
  users.fields.add(new TextField({ name: "handle", required: true, min: 3, max: 24, pattern: "^[a-z0-9_.]+$" }));
  users.fields.add(new NumberField({ name: "avatar", onlyInt: true, min: 0, max: 11 }));
  users.addIndex("idx_users_handle", true, "handle", "");
  users.listRule = null;
  users.viewRule = "";
  // Only signing in with Google or GitHub makes an account.
  users.createRule = '@request.context = "oauth2"';
  users.updateRule = "id = @request.auth.id && @request.body.email:isset = false && " +
    "@request.body.emailVisibility:isset = false && @request.body.password:isset = false";
  users.deleteRule = "id = @request.auth.id";
  app.save(users);

  const themes = new Collection({
    type: "base",
    name: "themes",
    // Everyone sees approved themes; a creator also sees their own while they wait for review.
    listRule: 'status = "approved" || (@request.auth.id != "" && creator = @request.auth.id)',
    viewRule: 'status = "approved" || (@request.auth.id != "" && creator = @request.auth.id)',
    createRule: '@request.auth.collectionName = "users"',
    updateRule: null,
    deleteRule: '@request.auth.id != "" && creator = @request.auth.id',
    fields: [
      { name: "name", type: "text", required: true, min: 1, max: 40 },
      { name: "code", type: "text", required: true, max: 80, pattern: "^SS21-G1-[0-9A-Z-]+$" },
      { name: "creator", type: "relation", required: true, maxSelect: 1, cascadeDelete: true, collectionId: users.id },
      { name: "status", type: "select", required: true, maxSelect: 1, values: ["pending", "approved", "rejected"] },
      // Why it was turned down, for its creator.
      { name: "note", type: "text", max: 200 },
      // Theme of the Month, as 2026-12.
      { name: "month", type: "text", max: 7, pattern: "^([0-9]{4}-[0-9]{2})?$" },
      { name: "adds", type: "number", onlyInt: true, min: 0 },
      { name: "opens", type: "number", onlyInt: true, min: 0 },
      { name: "rating_sum", type: "number", onlyInt: true, min: 0 },
      { name: "rating_count", type: "number", onlyInt: true, min: 0 },
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_themes_code ON themes (code)",
      "CREATE INDEX idx_themes_status ON themes (status, adds)",
      "CREATE INDEX idx_themes_creator ON themes (creator)",
      "CREATE INDEX idx_themes_month ON themes (month)",
    ],
  });
  app.save(themes);

  const ratings = new Collection({
    type: "base",
    name: "ratings",
    // Your own ratings only; a theme's totals are on the theme.
    listRule: "user = @request.auth.id",
    viewRule: "user = @request.auth.id",
    createRule: '@request.auth.collectionName = "users" && user = @request.auth.id && ' +
      'theme.status = "approved" && theme.creator != @request.auth.id',
    updateRule: "user = @request.auth.id && @request.body.theme:isset = false && @request.body.user:isset = false",
    deleteRule: "user = @request.auth.id",
    fields: [
      { name: "theme", type: "relation", required: true, maxSelect: 1, cascadeDelete: true, collectionId: themes.id },
      { name: "user", type: "relation", required: true, maxSelect: 1, cascadeDelete: true, collectionId: users.id },
      { name: "stars", type: "number", required: true, onlyInt: true, min: 1, max: 5 },
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
    indexes: ["CREATE UNIQUE INDEX idx_ratings_once ON ratings (theme, user)"],
  });
  app.save(ratings);

  // One row per install that added a theme, so an install adds it once. Only the server
  // writes here (POST /api/community/themes/{id}/add), and keeps a hash of the install's id.
  const adds = new Collection({
    type: "base",
    name: "adds",
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
    fields: [
      { name: "theme", type: "relation", required: true, maxSelect: 1, cascadeDelete: true, collectionId: themes.id },
      { name: "install", type: "text", required: true, min: 64, max: 64 },
      { name: "created", type: "autodate", onCreate: true },
    ],
    indexes: ["CREATE UNIQUE INDEX idx_adds_once ON adds (theme, install)"],
  });
  app.save(adds);
}, (app) => {
  for (const name of ["adds", "ratings", "themes"]) app.delete(app.findCollectionByNameOrId(name));
  const users = app.findCollectionByNameOrId("users");
  users.removeIndex("idx_users_handle");
  users.fields.removeByName("handle");
  users.fields.removeByName("avatar");
  users.fields.add(new TextField({ name: "name", max: 255 }));
  users.fields.add(new FileField({ name: "avatar", maxSelect: 1, maxSize: 0, mimeTypes: ["image/jpeg", "image/png", "image/svg+xml", "image/gif", "image/webp"] }));
  app.save(users);
});

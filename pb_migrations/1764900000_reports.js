// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference path="../pb_data/types.d.ts" />

// Reports: someone telling me a theme shouldn't be in Community. One per install and theme,
// written only by the server (POST /api/community/themes/{id}/report), read in the dashboard.
migrate((app) => {
  const themes = app.findCollectionByNameOrId("themes");
  const reports = new Collection({
    type: "base",
    name: "reports",
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
    fields: [
      { name: "theme", type: "relation", required: true, maxSelect: 1, cascadeDelete: true, collectionId: themes.id },
      { name: "install", type: "text", required: true, min: 64, max: 64 },
      { name: "reason", type: "text", max: 300 },
      { name: "created", type: "autodate", onCreate: true },
    ],
    indexes: ["CREATE UNIQUE INDEX idx_reports_once ON reports (theme, install)"],
  });
  app.save(reports);
}, (app) => {
  app.delete(app.findCollectionByNameOrId("reports"));
});

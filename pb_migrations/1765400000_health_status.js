// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference path="../pb_data/types.d.ts" />

// Health status: my notes on a patch, or one part of it, that the app shows on its Health page
// and next to the patch ("Reels glass: known issue on this build, a fix is coming"). Only a
// message: nothing in the app is switched off by it. Written from my tracker app with the review
// key (pb_hooks/health.js), read by anyone through GET /api/community/health, which gives only
// the ones switched on.
//
// patch and part are the names the app's Health registry uses: the patch's title in the menu
// and the part's own name ("Liquid Glass", "Reels glass"). An empty part is the whole patch.
// min_build and max_build: Instagram version codes the message is for, 0 for no limit.
migrate((app) => {
  const health = new Collection({
    type: "base",
    name: "health_status",
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
    fields: [
      { name: "patch", type: "text", required: true, max: 60 },
      { name: "part", type: "text", max: 80 },
      {
        name: "level", type: "select", required: true, maxSelect: 1,
        values: ["info", "known_issue", "fixing", "fixed"],
      },
      { name: "message", type: "text", required: true, max: 300 },
      { name: "min_build", type: "number", onlyInt: true, min: 0 },
      { name: "max_build", type: "number", onlyInt: true, min: 0 },
      { name: "active", type: "bool" },
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
    indexes: ["CREATE INDEX idx_health_status_active ON health_status (active, patch, part)"],
  });
  app.save(health);
}, (app) => {
  app.delete(app.findCollectionByNameOrId("health_status"));
});

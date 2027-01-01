// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference path="../pb_data/types.d.ts" />

// Whether a row's install hash was made with HASH_KEY, one kind for each table (pb_hooks/installs.js
// makes the old ones over when the server starts with a key).
//
// Going back: only while no key was used. A keyed hash can't be turned back into a plain one, so
// after that, go back with a backup from before the key.
migrate((app) => {
  for (const name of ["adds", "reports", "bug_reports"]) {
    const table = app.findCollectionByNameOrId(name);
    if (table.fields.getByName("keyed")) continue;
    table.fields.add(new BoolField({ name: "keyed", hidden: true }));
    app.save(table);
  }
}, (app) => {
  for (const name of ["adds", "reports", "bug_reports"]) {
    const table = app.findCollectionByNameOrId(name);
    if (!table.fields.getByName("keyed")) continue;
    if (app.countRecords(name, $dbx.hashExp({ keyed: true })) > 0) {
      throw new Error("HASH_KEY was used: go back with a backup from before it.");
    }
    table.fields.removeByName("keyed");
    app.save(table);
  }
});

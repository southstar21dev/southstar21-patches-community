// SPDX-License-Identifier: AGPL-3.0-or-later
// The install's random id as it's kept: only ever a one-way hash.
//
//   HASH_KEY   at least 32 characters. With it, theme adds, theme reports, bug reports and "I have this too"
//              each get a hash of their own, so not even someone with the database can tell that they came
//              from one phone. Left out: one hash for all four, as before.
//
// Set it once and keep a copy somewhere safe, apart from the backups. With another key, or without
// it, phones don't find their reports any more, so the server doesn't start without a key it needs.

const TABLES = ["adds", "reports", "bug_reports", "same_here"];

function key() {
  return ($os.getenv("HASH_KEY") || "").trim();
}

function keyed(table, plain) {
  return $security.hs256(table + ":" + plain, key());
}

/** The hash of [install] for one of the tables above. */
function hash(install, table) {
  const plain = $security.sha256("southstar21-install:" + install);
  return key() ? keyed(table, plain) : plain;
}

/** On a new row: its hash, and which kind it is. */
function put(record, install, table) {
  record.set("install", hash(install, table));
  record.set("keyed", !!key());
}

function hasMark(app, table) {
  try {
    return !!app.findCollectionByNameOrId(table).fields.getByName("keyed");
  } catch (_) {
    return false;
  }
}

/** On start: rows from before the key are made over, once. */
function convert(app) {
  for (const table of TABLES) {
    // "migrate up" starts the server's code before the column is there.
    if (!hasMark(app, table)) continue;
    const rows = arrayOf(new DynamicModel({ id: "", install: "" }));
    app.db().newQuery(`SELECT id, install FROM ${table} WHERE keyed = ${key() ? "FALSE" : "TRUE"}`).all(rows);
    if (!rows.length) continue;
    if (!key()) throw new Error("HASH_KEY is missing, and the installs in the database were hashed with it. Set it again.");
    app.runInTransaction((tx) => {
      for (let i = 0; i < rows.length; i++) {
        tx.db().newQuery(`UPDATE ${table} SET install = {:h}, keyed = TRUE WHERE id = {:id} AND keyed = FALSE`)
          .bind({ h: keyed(table, rows[i].install), id: rows[i].id }).execute();
      }
    });
    app.logger().info("Installs hashed with the key", "table", table, "rows", rows.length);
  }
}

module.exports = { hash, put, convert };

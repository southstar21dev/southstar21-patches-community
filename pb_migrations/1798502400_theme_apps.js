// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference path="../pb_data/types.d.ts" />

// Themes from every app: whose code each one is ("app", from the code), and what it looks like
// ("look"), so the same glass can't be shared twice through two apps. The ones already here are
// Instagram's.
//
// Released Instagram versions can read only Instagram's codes, and ask as they always did. So
// the rules give themes of other apps only to a request that names them: ?apps=reddit,x.
//
// Going back turns the other apps' themes down (they're kept): without these rules every app
// would get them.

const APPS = ["instagram", "youtubemusic", "reddit", "x", "youtube", "pinterest"];
const SEEN = '(status = "approved" || (@request.auth.id != "" && creator = @request.auth.id))';

/** `app` is named in ?apps=, as a whole word of the list: "youtube" isn't in "youtubemusic". */
function named(app) {
  const q = "@request.query.apps";
  return `(app = "${app}" && (${q} = "${app}" || ${q} ~ "${app},%" || ${q} ~ "%,${app}" || ${q} ~ "%,${app},%"))`;
}

const ASKED = '((@request.query.apps = "" && app = "instagram") || ' + APPS.map(named).join(" || ") + ")";

migrate((app) => {
  const themes = app.findCollectionByNameOrId("themes");
  themes.fields.add(new SelectField({ name: "app", maxSelect: 1, values: APPS }));
  themes.fields.add(new TextField({ name: "look", max: 80, hidden: true }));
  themes.fields.getByName("code").pattern = "^SS21-[RXYPM]?G1-[0-9A-Z-]+$";
  themes.listRule = `${SEEN} && ${ASKED}`;
  themes.viewRule = `${SEEN} && ${ASKED}`;
  app.save(themes);

  // Straight to the table: no hooks, and "updated" stays as it was.
  app.db().newQuery("UPDATE themes SET app = 'instagram'").execute();
  const buildcode = require(`${__hooks}/buildcode.js`);
  const rows = arrayOf(new DynamicModel({ id: "", code: "" }));
  app.db().newQuery("SELECT id, code FROM themes ORDER BY created").all(rows);
  const taken = {};
  for (let i = 0; i < rows.length; i++) {
    let look = "";
    try {
      look = buildcode.look(buildcode.parse(rows[i].code));
    } catch (_) {
      // A code that no longer reads: left without.
    }
    if (!look || taken[look]) continue;
    taken[look] = true;
    app.db().newQuery("UPDATE themes SET look = {:l} WHERE id = {:id}").bind({ l: look, id: rows[i].id }).execute();
  }

  const filled = app.findCollectionByNameOrId("themes");
  filled.fields.getByName("app").required = true;
  filled.addIndex("idx_themes_look", true, "look", "look != ''");
  app.save(filled);
}, (app) => {
  app.db().newQuery(
    "UPDATE themes SET status = 'rejected', month = '', note = 'Not in Community for now.' WHERE app != 'instagram'",
  ).execute();
  const themes = app.findCollectionByNameOrId("themes");
  themes.removeIndex("idx_themes_look");
  themes.fields.removeByName("app");
  themes.fields.removeByName("look");
  themes.fields.getByName("code").pattern = "^SS21-G1-[0-9A-Z-]+$";
  themes.listRule = 'status = "approved" || (@request.auth.id != "" && creator = @request.auth.id)';
  themes.viewRule = 'status = "approved" || (@request.auth.id != "" && creator = @request.auth.id)';
  app.save(themes);
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// How each app's patches are doing, as a page for anyone: the same as GET /api/community/status
// (releases.js), with the open bugs. The README links to it, and the app's own menu reads the same.
//
// GET /status        every app, a line each
// GET /status/{app}  one of them: its newest version, what is known, and what is fixed next

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
  "November", "December"];
const LEVELS = { info: "Good to know", known_issue: "Known issue", fixing: "Being fixed", fixed: "Fixed" };

/** "29 December 2026" */
function day(iso) {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "A", "A or B", "A, B or C" */
function either(list) {
  return list.length < 2 ? list.join("") : list.slice(0, -1).join(", ") + " or " + list[list.length - 1];
}

/** What the page says about one app. */
function facts(app, id, name, withBugs) {
  const releases = require(`${__hooks}/releases.js`);
  const bugs = require(`${__hooks}/bugs.js`);
  const look = releases.look(app);
  const list = look ? look.releases : [];
  const stable = list.find((r) => !r.pre);
  const next = list.filter((r) => r.pre && (!stable || releases.older(stable.version, r.version)));
  const about = (r) => r.notes.filter((n) => !n.app || n.app === id);
  const told = {};
  const coming = [];
  for (const r of next) {
    for (const n of about(r)) {
      if (told[n.text]) continue;
      told[n.text] = true;
      coming.push({ part: n.part, text: n.text });
    }
  }
  const known = look ? look.supported : null;
  const supported = (known && known[id]) || [];
  const health = require(`${__hooks}/health.js`).forApp(app, id)
    .map((h) => ({ level: h.level, title: LEVELS[h.level], about: h.part ? `${h.patch}, ${h.part}` : h.patch, text: h.message }));
  const problems = health.filter((h) => h.level === "known_issue" || h.level === "fixing").length;
  const open = withBugs ? bugs.openFor(app, { app: id, kind: "bug" }, "") : null;
  return {
    id, name, health, coming,
    url: "/status/" + id,
    version: stable ? stable.version : "",
    date: stable ? day(stable.date) : "",
    // Only the pre-releases have it. Said when the stable one's list is known.
    notYet: !!(known && !supported.length && stable && next.length),
    madeFor: supported.length ? `${name} ${either(supported)}` : "",
    testing: next.length ? next[0].version : "",
    good: problems === 0,
    says: problems === 0 ? "No known issues" : problems === 1 ? "1 known issue" : problems + " known issues",
    bugs: !open ? "" : open.length === 1 ? "1 open bug report" : open.length + " open bug reports",
    bugsURL: bugs.knownURL({ app: id, kind: "bug" }, ""),
  };
}

function answer(e, data) {
  const out = e.response.header();
  out.set("Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  out.set("Cache-Control", "public, max-age=300");
  return e.html(200, $template.loadFiles(`${__hooks}/views/status.html`).render(data));
}

/** GET /status */
function index(e) {
  const names = require(`${__hooks}/bugs.js`).APPS;
  const apps = Object.keys(names).map((id) => facts(e.app, id, names[id], false));
  return answer(e, { one: false, title: "How the patches are doing", apps: apps, version: apps[0].version, date: apps[0].date,
    testing: apps[0].testing, repo: "https://github.com/" + require(`${__hooks}/bugs.js`).repo() });
}

/** GET /status/{app} */
function page(e) {
  const names = require(`${__hooks}/bugs.js`).APPS;
  const id = e.request.pathValue("app");
  if (Object.keys(names).indexOf(id) < 0) return require(`${__hooks}/community.js`).missing(e);
  return answer(e, { one: true, title: names[id], app: facts(e.app, id, names[id], true), how: require(`${__hooks}/releases.js`).HOW,
    repo: "https://github.com/" + require(`${__hooks}/bugs.js`).repo() });
}

module.exports = { index, page };

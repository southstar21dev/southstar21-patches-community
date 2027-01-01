// SPDX-License-Identifier: AGPL-3.0-or-later
// How the server is doing, for my tracker on this Mac. Read only, with the review key
// (X-Review-Key, see review.js). Counts, times and sizes: no accounts, installs or report texts.
//
// GET /api/community/review/status   what waits for review, reports stuck on the way to GitHub,
//                                    the last webhook and the last run of each scheduled job,
//                                    database and disk size, and the themes people reported
//
// The times of the webhook and the jobs are noted in pb_data/status.json, so a restart or a
// deploy keeps them.

/** The scheduled jobs in community.pb.js, with their schedules. */
const JOBS = [
  { name: "bug-publish", every: "every 5 minutes" },
  { name: "bug-cleanup", every: "daily at 03:40 UTC" },
  { name: "theme-of-the-month", every: "on the 1st at 00:10 UTC" },
];
const MAX_REPORTED = 100;

function iso(ms) {
  return new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
}

/** A time as PocketBase stores it, as the apps read it. "" for none. */
function fromDb(v) {
  return v ? String(v).replace(" ", "T").replace(/\.\d+Z$/, "Z") : "";
}

function file(app) {
  return app.dataDir() + "/status.json";
}

function noted(app) {
  try {
    return JSON.parse(toString($os.readFile(file(app))));
  } catch (_) {
    return {};
  }
}

/** Notes that `name` just ran. Never fails the job or request that calls it. */
function note(app, name) {
  try {
    const times = noted(app);
    times[name] = iso(Date.now());
    $os.writeFile(file(app), JSON.stringify(times), 0o600);
  } catch (err) {
    app.logger().warn("The time of a run couldn't be noted", "name", name, "error", String(err));
  }
}

/** A program's output, or "" when it can't run. */
function output(...args) {
  try {
    return toString($os.cmd(...args).output()).trim();
  } catch (_) {
    return "";
  }
}

/** One row of a query, as plain values. */
function one(app, shape, sql) {
  const row = new DynamicModel(shape);
  app.db().newQuery(sql).one(row);
  return JSON.parse(JSON.stringify(row));
}

function size(path) {
  try {
    return $os.stat(path).size();
  } catch (_) {
    return 0;
  }
}

/** A database with its write-ahead log. */
function database(app, name) {
  const path = app.dataDir() + "/" + name;
  return size(path) + size(path + "-wal");
}

/** Free and total space where the data is, or null when df can't tell. */
function disk(app) {
  const lines = output("df", "-Pk", app.dataDir()).split("\n");
  const cells = lines[lines.length - 1].split(/\s+/);
  const total = Number(cells[1]) * 1024;
  const free = Number(cells[3]) * 1024;
  return total > 0 && free >= 0 ? { free_bytes: free, total_bytes: total } : null;
}

/** Themes with reports, the most recently reported first. Reasons counted, reporters left out. */
function reported(app) {
  const rows = arrayOf(new DynamicModel({ id: "", name: "", app: "", status: "", code: "", reason: "", n: 0, last: "" }));
  app.db().newQuery(
    "SELECT t.id AS id, t.name AS name, t.app AS app, t.status AS status, t.code AS code, " +
    "r.reason AS reason, COUNT(*) AS n, MAX(r.created) AS last " +
    "FROM reports r JOIN themes t ON t.id = r.theme GROUP BY t.id, r.reason ORDER BY last DESC LIMIT 500",
  ).all(rows);
  const themes = [];
  const byId = {};
  for (let i = 0; i < rows.length; i++) {
    const r = JSON.parse(JSON.stringify(rows[i]));
    let t = byId[r.id];
    if (!t) {
      if (themes.length >= MAX_REPORTED) continue;
      t = byId[r.id] = {
        id: r.id, name: r.name, app: r.app || "instagram", status: r.status, code: r.code,
        count: 0, last: fromDb(r.last), reasons: [],
      };
      themes.push(t);
    }
    t.count += r.n;
    t.reasons.push({ reason: r.reason, count: r.n });
  }
  return themes;
}

/** GET /api/community/review/status */
function status(e) {
  require(`${__hooks}/review.js`).requireKey(e);
  const app = e.app;
  const count = (from) =>
    one(app, { n: 0, oldest: "" }, `SELECT COUNT(*) AS n, COALESCE(MIN(created), '') AS oldest FROM ${from}`);
  const themes = count("themes WHERE status = 'pending'");
  const reports = count("bug_reports WHERE state = 'checking'");
  // Approved but not on GitHub yet: the cron tries again, and the last failure says why.
  const stuck = count("bug_reports WHERE state = 'approved' AND issue = 0");
  const failure = arrayOf(new DynamicModel({ error: "" }));
  app.db().newQuery(
    "SELECT error FROM bug_reports WHERE state = 'approved' AND issue = 0 AND error != '' ORDER BY updated DESC LIMIT 1",
  ).all(failure);
  const times = noted(app);
  const oldest = [themes.oldest, reports.oldest].filter((v) => !!v).sort()[0] || "";
  e.response.header().set("Cache-Control", "no-store");
  return e.json(200, {
    now: iso(Date.now()),
    version: {
      pocketbase: output($os.args[0], "--version").split(" ").pop() || "",
      commit: ($os.getenv("SOURCE_COMMIT") || "").substring(0, 40),
    },
    waiting: { themes: themes.n, reports: reports.n, oldest: fromDb(oldest) },
    stuck: {
      count: stuck.n,
      oldest: fromDb(stuck.oldest),
      error: failure.length ? String(failure[0].error).substring(0, 500) : "",
    },
    github: {
      token: !!($os.getenv("GITHUB_TOKEN") || "").trim(),
      webhook: !!($os.getenv("GITHUB_WEBHOOK_SECRET") || "").trim(),
    },
    last_webhook: times.webhook || "",
    jobs: JOBS.map((j) => ({ name: j.name, every: j.every, last: times[j.name] || "" })),
    database: { data_bytes: database(app, "data.db"), logs_bytes: database(app, "auxiliary.db") },
    disk: disk(app),
    reported: reported(app),
  });
}

module.exports = { JOBS, note, status };

// Reviewing themes from outside the dashboard: my issue tracker app asks for the queue of
// themes waiting for review and sends Approve or Reject, with one key set in the environment.
//
//   REVIEW_KEY   at least 32 characters, sent as the X-Review-Key header (not Authorization,
//                which PocketBase reads as its own sign-in). Left out: off.
//
// GET  /api/community/review/queue   the themes waiting, oldest first
// POST /api/community/review/{id}    {"decision": "approve" or "reject", "note": "why"}
// GET  /review/{id}?sig=…            a theme's page while it waits (the queue gives the link)

/** Fewer characters than this and the key is treated as not set. */
const MIN_KEY = 32;

function reviewKey() {
  const key = ($os.getenv("REVIEW_KEY") || "").trim();
  return key.length >= MIN_KEY ? key : "";
}

/** Throws unless the request carries the review key. */
function requireKey(e) {
  const key = reviewKey();
  // Off: as if these routes weren't there.
  if (!key) throw new NotFoundError("Not found.");
  const given = (e.request.header.get("X-Review-Key") || "").trim();
  if (!given || !$security.equal(given, key)) throw new UnauthorizedError("That review key isn't right.");
}

/** The preview link's signature: only the key's holder can make one, and nothing is stored. */
function signature(id) {
  return $security.hs256("review:" + id, reviewKey()).substring(0, 32);
}

function siteURL(app) {
  return (app.settings().meta.appURL || "").replace(/\/+$/, "");
}

/** GET /api/community/review/queue */
function queue(e) {
  requireKey(e);
  const base = siteURL(e.app);
  const themes = e.app.findRecordsByFilter("themes", 'status = "pending"', "created", 100, 0);
  e.app.expandRecords(themes, ["creator"], null);
  return e.json(200, {
    title: "Community themes",
    items: themes.map((t) => {
      const creator = t.expandedOne("creator");
      const handle = creator ? creator.getString("handle") : "";
      return {
        id: t.id,
        title: t.getString("name"),
        subtitle: handle ? "by " + handle : "",
        detail: t.getString("code"),
        created: t.getDateTime("created").string().replace(" ", "T").replace(/\.\d+Z$/, "Z"),
        preview: `${base}/review/${t.id}?sig=${signature(t.id)}`,
        decide: `${base}/api/community/review/${t.id}`,
      };
    }),
  });
}

/** POST /api/community/review/{id} */
function decide(e) {
  requireKey(e);
  let theme = null;
  try {
    theme = e.app.findRecordById("themes", e.request.pathValue("id"));
  } catch (_) {
    throw new NotFoundError("This theme is gone: its creator deleted it.");
  }
  const status = theme.getString("status");
  if (status !== "pending") return e.json(409, { status: 409, message: `It was ${status} already.`, data: {} });
  const body = e.requestInfo().body || {};
  const decision = String(body.decision || "");
  if (decision !== "approve" && decision !== "reject") throw new BadRequestError('Send "approve" or "reject".');
  const name = theme.getString("name");
  const note = String(body.note || "").replace(/\s+/g, " ").trim().substring(0, 200);
  theme.set("status", decision === "approve" ? "approved" : "rejected");
  theme.set("note", decision === "approve" ? "" : note);
  e.app.save(theme);
  return e.json(200, {
    decision: decision === "approve" ? "approved" : "rejected",
    message: decision === "approve"
      ? `“${name}” is in the gallery now.`
      : note ? `“${name}” was turned down. Its creator sees your reason.` : `“${name}” was turned down.`,
  });
}

/** GET /review/{id}?sig=…: the theme's page while it waits. */
function previewPage(e) {
  const id = e.request.pathValue("id");
  let theme = null;
  try {
    theme = e.app.findRecordById("themes", id);
  } catch (_) {
    // Deleted by its creator.
  }
  // Decided since: an approved theme has its public page.
  if (theme && theme.getString("status") === "approved") return e.redirect(302, "/t/" + id);
  const sig = e.request.url.query().get("sig");
  const valid = !!(theme && reviewKey() && sig && $security.equal(sig, signature(id)));
  if (!valid) return e.html(404, $template.loadFiles(`${__hooks}/views/missing.html`).render({}));
  return e.html(200, require(`${__hooks}/community.js`).renderTheme(e.app, theme, true));
}

module.exports = { queue, decide, previewPage };

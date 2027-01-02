// SPDX-License-Identifier: AGPL-3.0-or-later
// A stand-in for GitHub's API and its upload host, for tests/bugs.test.js: just enough of
// issues, labels, users and the user-attachments upload, all kept in memory, with every request
// written down so the tests can check what the server sent.
const http = require("node:http");

const BOT = "southstar21-patches-bot";
const TOKEN = "test-github-token";
const REPO = "southstar21dev/southstar21-patches";
const REPO_ID = 4242;

function start() {
  const state = {
    labels: new Set(["bug"]),
    issues: new Map(),
    uploads: [],
    requests: [],
    logins: { "583231": "glassfan", "9001": "leaver" },
    failUploads: false,
    failIssues: false,
    // Labels GitHub won't make.
    refuseLabels: new Set(),
    failEdits: false,
    /** Called when an issue is about to be made; a promise holds GitHub's answer back. */
    onIssue: null,
    // GitHub's issue list lagging behind: new issues stay out of it until shown.
    lagNew: false,
    hidden: new Set(),
    next: 57,
    /** As GitHub lists them: {tag_name, prerelease, draft, body, published_at}. */
    releases: [],
    failReleases: false,
    /** patches-list.json at a tag. */
    patches: {},
    /** By id: {id, issue, body}. */
    comments: new Map(),
    nextComment: 9000,
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url, "http://localhost");
      const path = decodeURIComponent(url.pathname);
      state.requests.push({ method: req.method, path, query: url.search, headers: req.headers, length: body.length });
      const send = (status, json) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(json === undefined ? "" : JSON.stringify(json));
      };
      const auth = req.headers.authorization || "";
      if (auth !== "Bearer " + TOKEN && auth !== "token " + TOKEN && auth !== "") {
        return send(401, { message: "Bad credentials" });
      }
      const json = () => JSON.parse(body.toString("utf8") || "{}");
      const base = "/repos/" + REPO;
      let m;

      if (req.method === "POST" && path === "/user-attachments/assets") {
        // As gh sends it: the bytes as they are, with the name, type and repo in the query.
        if (auth !== "token " + TOKEN) return send(404, { message: "Not Found" });
        if (state.failUploads) return send(422, { message: "Upload refused" });
        state.uploads.push({
          name: url.searchParams.get("name"),
          contentType: url.searchParams.get("content_type"),
          repositoryId: url.searchParams.get("repository_id"),
          sent: req.headers["content-type"],
          length: Number(req.headers["content-length"]),
          bytes: body,
          said: body.includes("52.5200"),
        });
        return send(201, { url: `https://github.com/user-attachments/assets/upload-${state.uploads.length}` });
      }
      if (req.method === "GET" && path === "/user") return send(200, { login: BOT });
      if (req.method === "GET" && (m = path.match(/^\/user\/(\d+)$/))) {
        return state.logins[m[1]] ? send(200, { login: state.logins[m[1]], id: Number(m[1]) }) : send(404, { message: "Not Found" });
      }
      if (req.method === "GET" && path === base) return send(200, { id: REPO_ID, full_name: REPO });
      if (req.method === "GET" && (m = path.match(/^\/repos\/[^/]+\/[^/]+\/labels\/(.+)$/)) && path.startsWith(base)) {
        return state.labels.has(m[1]) ? send(200, { name: m[1] }) : send(404, { message: "Not Found" });
      }
      if (req.method === "POST" && path === base + "/labels") {
        const { name } = json();
        if (state.refuseLabels.has(name)) return send(403, { message: "Resource not accessible by personal access token" });
        if (state.labels.has(name)) return send(422, { message: "Validation Failed" });
        state.labels.add(name);
        return send(201, { name });
      }
      if (req.method === "POST" && path === base + "/issues") {
        if (state.failIssues) return send(503, { message: "Service unavailable" });
        const issue = Object.assign({ number: state.next++, state: "open", state_reason: null }, json());
        issue.html_url = `https://github.com/${REPO}/issues/${issue.number}`;
        state.issues.set(issue.number, issue);
        if (state.onIssue) await state.onIssue(issue);
        if (state.lagNew) state.hidden.add(issue.number);
        return send(201, issue);
      }
      if (req.method === "PATCH" && (m = path.match(/\/issues\/(\d+)$/))) {
        if (state.failEdits) return send(502, { message: "Bad gateway" });
        const issue = state.issues.get(Number(m[1]));
        if (!issue) return send(404, { message: "Not Found" });
        Object.assign(issue, json());
        return send(200, issue);
      }
      if (req.method === "GET" && path === base + "/releases") {
        return state.failReleases ? send(503, { message: "Service unavailable" }) : send(200, state.releases);
      }
      if (req.method === "GET" && path === base + "/contents/patches-list.json") {
        const list = state.patches[url.searchParams.get("ref")];
        return list ? send(200, list) : send(404, { message: "Not Found" });
      }
      if (req.method === "POST" && (m = path.match(/\/issues\/(\d+)\/comments$/))) {
        if (state.failEdits) return send(502, { message: "Bad gateway" });
        const comment = { id: state.nextComment++, issue: Number(m[1]), body: json().body };
        state.comments.set(comment.id, comment);
        return send(201, comment);
      }
      if ((m = path.match(/\/issues\/comments\/(\d+)$/))) {
        if (state.failEdits) return send(502, { message: "Bad gateway" });
        const comment = state.comments.get(Number(m[1]));
        if (!comment) return send(404, { message: "Not Found" });
        if (req.method === "DELETE") {
          state.comments.delete(comment.id);
          return send(204);
        }
        return send(200, Object.assign(comment, json()));
      }
      if (req.method === "GET" && path === base + "/issues") {
        const want = (url.searchParams.get("labels") || "").split(",").filter((l) => l);
        const page = Number(url.searchParams.get("page") || "1");
        const open = [...state.issues.values()].filter((i) => i.state === (url.searchParams.get("state") || "open") && !state.hidden.has(i.number) &&
          want.every((l) => (i.labels || []).includes(l)));
        // GitHub lists labels as objects.
        return send(200, page > 1 ? [] : open.map((i) => Object.assign({}, i, { labels: (i.labels || []).map((name) => ({ name })) })));
      }
      return send(404, { message: "Not Found" });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${server.address().port}`;
      resolve({ url, state, close: () => server.close() });
    });
  });
}

module.exports = { start, BOT, TOKEN, REPO, REPO_ID };

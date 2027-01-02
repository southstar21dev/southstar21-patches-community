// SPDX-License-Identifier: AGPL-3.0-or-later
// Settings applied on every start, so the environment (Coolify's env vars) is what counts
// and nothing secret is kept in the repo.
//
//   APP_URL                                 https://patches.southstar21.dev
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET  Google sign-in (left out: no Google button)
//   GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET  GitHub sign-in (left out: no GitHub button)
//   REVIEW_KEY                              reviewing from my tracker app (see review.js; left
//                                           out: the dashboard only)
//   GITHUB_TOKEN                            the bot account's token that turns bug reports into
//                                           issues (see bugs.js; left out: reports wait)
//   GITHUB_REPO                             where the issues go, southstar21dev/southstar21-patches
//                                           when left out
//   GITHUB_WEBHOOK_SECRET                   the secret of the repo's webhook to
//                                           /api/community/github/webhook (left out: no webhook)
//   GITHUB_BOT_LOGIN                        the bot account's login: its comments aren't shown
//                                           as replies in the app (GitHub's own bots never are)
//   DASHBOARD=on, ORIGIN_KEY                who gets in: see guard.js
//   HASH_KEY                                see installs.js
//   BUG_REVIEW=off                          bug reports go to GitHub without my OK first
//   BUG_RATE_PER_DAY=3                      bug reports one install can send a day
//   GITHUB_API_URL, GITHUB_UPLOADS_URL      for the tests only (a stand-in GitHub)
//   RATE_LIMITS=off                         for the tests only

function env(key) {
  return ($os.getenv(key) || "").trim();
}

/**
 * Stops the server from starting with settings that would leave it open: it's better off than on
 * without its limits, or sending its GitHub token somewhere else.
 */
function check() {
  const url = env("APP_URL");
  const here = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(url);
  const no = (why) => {
    throw new Error("Not starting: " + why);
  };
  if (!here && !/^https:\/\/[^/]+\/?$/.test(url)) no("APP_URL has to be the server's https address.");
  if (!here && env("RATE_LIMITS")) no("RATE_LIMITS is for the tests only.");
  if (!here && (env("GITHUB_API_URL") || env("GITHUB_UPLOADS_URL"))) no("GITHUB_API_URL and GITHUB_UPLOADS_URL are for the tests only.");
  for (const name of ["ORIGIN_KEY", "HASH_KEY"]) {
    if (env(name) && env(name).length < 32) no(name + " needs at least 32 characters.");
  }
}

/** Settings that work, but could be better: in the log at every start. */
function advise(app) {
  const weak = (name, least) => env(name) && env(name).length < least;
  if (!env("ORIGIN_KEY")) app.logger().warn("ORIGIN_KEY isn't set: requests that go around Cloudflare aren't turned away here");
  if (weak("REVIEW_KEY", 32)) app.logger().error("REVIEW_KEY is shorter than 32 characters: reviewing from outside is off");
  if (weak("GITHUB_WEBHOOK_SECRET", 24)) app.logger().error("GITHUB_WEBHOOK_SECRET is short: use at least 24 characters");
}

function apply(app) {
  const settings = app.settings();
  settings.meta.appName = "southstar21 Patches Community";
  if (env("APP_URL")) settings.meta.appURL = env("APP_URL");
  // Request logs: kept 3 days, without IP addresses. The status checks read them for errors.
  settings.logs.maxDays = 3;
  settings.logs.logIP = false;
  settings.batch.enabled = false;
  // The server is backed up from outside (pb_data as a whole), not by PocketBase itself.
  settings.backups.cron = "";
  // Cloudflare sits in front: the visitor's address, for the rate limits, is in this header. It's
  // only true for requests that came through Cloudflare: see ORIGIN_KEY in guard.js.
  settings.trustedProxy.headers = ["CF-Connecting-IP"];
  settings.trustedProxy.useLeftmostIP = false;
  settings.rateLimits.enabled = env("RATE_LIMITS") !== "off";
  settings.rateLimits.rules = [
    { label: "*:auth", audience: "", duration: 10, maxRequests: 5 },
    { label: "*:create", audience: "", duration: 60, maxRequests: 10 },
    // Bug reports: 3 a day per install (bugs.js); this is per address, for whoever tries more.
    { label: "POST /api/community/bugs", audience: "", duration: 3600, maxRequests: 10 },
    // GitHub sends events in bursts.
    { label: "POST /api/community/github/webhook", audience: "", duration: 60, maxRequests: 120 },
    { label: "POST /api/community/", audience: "", duration: 60, maxRequests: 30 },
    { label: "/t/", audience: "", duration: 60, maxRequests: 60 },
    { label: "/status", audience: "", duration: 60, maxRequests: 60 },
    { label: "/status/", audience: "", duration: 60, maxRequests: 60 },
    { label: "/review/", audience: "", duration: 60, maxRequests: 60 },
    { label: "/api/", audience: "", duration: 10, maxRequests: 300 },
  ];
  app.save(settings);

  const users = app.findCollectionByNameOrId("users");
  const providers = [];
  if (env("GOOGLE_CLIENT_ID") && env("GOOGLE_CLIENT_SECRET")) {
    providers.push({ name: "google", clientId: env("GOOGLE_CLIENT_ID"), clientSecret: env("GOOGLE_CLIENT_SECRET") });
  }
  if (env("GITHUB_CLIENT_ID") && env("GITHUB_CLIENT_SECRET")) {
    providers.push({ name: "github", clientId: env("GITHUB_CLIENT_ID"), clientSecret: env("GITHUB_CLIENT_SECRET") });
  }
  users.oauth2.enabled = providers.length > 0;
  users.oauth2.providers = providers;
  // Nothing from the Google or GitHub profile (name, picture) is copied to the account.
  users.oauth2.mappedFields = { id: "", name: "", username: "", avatarURL: "" };
  users.passwordAuth.enabled = false;
  users.otp.enabled = false;
  users.mfa.enabled = false;
  // No email is sent, so no new-sign-in alerts.
  users.authAlert.enabled = false;
  app.save(users);

  require(`${__hooks}/installs.js`).convert(app);
  advise(app);
}

module.exports = { apply, check };

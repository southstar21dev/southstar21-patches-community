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
//   BUG_REVIEW=off                          bug reports go to GitHub without my OK first
//   BUG_RATE_PER_DAY=3                      bug reports one install can send a day
//   GITHUB_API_URL, GITHUB_UPLOADS_URL      for the tests only (a stand-in GitHub)
//   RATE_LIMITS=off                         for the tests only

function env(key) {
  return ($os.getenv(key) || "").trim();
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
  // Cloudflare sits in front: the visitor's address, for the rate limits, is in this header.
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
}

module.exports = { apply };

# Privacy: Community themes and bug reports

Community themes and bug reports are optional parts of southstar21 Patches, with one policy and
one agreement for both. The app sends nothing to this server until you agree to this policy.
Agreeing turns on both; Stop using Community, in Community's Profile, takes the agreement back
and turns off both. The policy is built into the app, so you can read it there before agreeing, and
reading it sends nothing. This page says what the server at patches.southstar21.dev keeps, and
why.

You can always leave: turn off bug reports and Community whenever you like, in Community's
Profile. Nothing more is sent after that. Have an account? Delete it there too, with everything
you shared. Without an account, delete your bug reports one by one in Report a bug.

Last updated: 22 December 2026, version 5.

## Without an account

You can browse, try and add themes without signing in.

- **Adding a theme:** the app sends a random id made for your install, never anything from
  your phone or your Instagram account. The server keeps only a one-way hash of it, next to
  the theme, so each install counts once.
- **Reporting a theme:** the app sends the reason you pick and the random id made for your
  install. The server keeps only a one-way hash of the id, so each install reports a theme once.
- **Opening a shared link:** the theme's open count goes up by one. Nothing about you is kept.

## With an account

You need an account to share themes and to rate them. You sign in with Google or GitHub.

| What is kept | Why |
| --- | --- |
| Your Google or GitHub account id and email address | To recognize you when you sign in again. Never shown to anyone, never used to contact you unless you write to me first |
| Your handle and avatar (one of the app's built-in ones) | Shown next to the themes you share |
| The themes you share: name, build code, when, and their review state | To show them in Community |
| Your ratings | To count each account once per theme |

Your name and profile picture from Google or GitHub are not copied. Your Instagram account is
never linked, read or sent.

## Bug reports

- **No account needed:** anyone who agrees to this policy can send one.
- **What a report sends:** what you write, the phone details and settings you leave on, the
  list of your other southstar21 patches that are on if you leave it on, which features of the
  patches stopped working since Instagram last started or the time before, if you leave it on
  (each with the error's type, a short message with any text left out, and where in the
  patches' code it happened), screenshots if you add them, whether Piko or HushGram is installed (always, so the issue says so), the settings you
  changed in them if you say yes, and the random id made for this install, so this phone can
  list your reports. The server keeps only a one-way hash of that id. Sent while signed in, a
  report is also tied to your account, so it's listed and deleted with it.
- **Crashes:** if Instagram crashed in the last day, a report says so too, unless you turn off
  What stopped working: the error's type, a short message with quoted text and links left out,
  where in Instagram's or the patches' code it happened, and which glass parts were on screen.
  The full crash logs stay on your phone.
- **Screenshots:** up to 4, 10 MB each. They're public on the issue, on GitHub. Screen
  recordings can only be added on GitHub itself, with your own GitHub account.
- **What becomes public:** the issue on GitHub, with everything the Review screen shows you
  before you send. Never the install id.
- **Your GitHub name:** only when you're signed in with GitHub and turn on Mention me. Then it's
  on the issue, and GitHub notifies you of replies.
- **How long the server keeps it:** until 30 days after the issue is closed, then it's deleted.
  Issues on GitHub stay, like any other.
- **Deleting a report:** delete it in the app: it leaves the server at once, and its text on
  GitHub is replaced with "Removed by the reporter". Screenshots already on GitHub may stay
  there, at their links.
- **Limits:** a few reports a day per install, to keep spam out.

## Health messages

- **What this phone sends:** as Instagram starts, and when you open Health, the app asks the
  server for my notes on the patches, such as a known issue on a new Instagram build. The
  request carries nothing about you, your phone or your install, not even the Instagram
  version: the app picks the notes for its version itself. The notes only say something;
  nothing in the app is switched on or off by them.

## Logs

The server keeps a log of requests (time, path, status) for 3 days, to spot errors and abuse,
without IP addresses. Rate limits use your IP address in memory only, for up to a minute.

## Where it lives

On a server I run myself, behind Cloudflare. Backups are encrypted and kept for 14 days.

The server is open source: its code, the rules for who may read and change what, and this
policy are all in this repository, under the GNU Affero General Public License v3.0. You can
check exactly what it keeps.

## Stopping

Stop using Community in the app (Community's Profile, Danger zone, or Report a bug's Privacy
card): it signs you out on that phone, takes back your agreement and turns off Community
and bug reports, and the app sends nothing more until you agree again. Your account, if you have
one, stays until you delete it. Themes you added stay on your phone.

## Deleting

Delete your account in the app (Community's Profile, Danger zone): your account, the themes you
shared, your ratings and your bug reports are deleted at once, and the text of those reports'
issues on GitHub is replaced with "Removed by the reporter" and they are closed. Screenshots
already on GitHub may stay there. They leave the backups within 14 days. A theme you added from someone else stays on your phone; it's yours.

## Changes

If this policy changes, the app shows what changed and asks you to agree again before it
sends anything more.

What changed in version 5 (22 December 2026):

- **Crashes:** a bug report also says where Instagram crashed in the last day, unless you turn
  off What stopped working. The report becomes a public issue on GitHub.

What changed in version 4 (11 December 2026):

- **What a report sends:** also which features of the patches stopped working, with the error's
  type and where in the patches' code, if you leave it on. Never text from the screen.
- **Health messages:** the app asks the server for my notes on the patches as Instagram starts
  and when you open Health. The request carries nothing about you or your phone.

What changed in version 3 (10 December 2026):

- **Reporting a theme:** it sends the reason and this install's random id, kept as a one-way
  hash.
- **What a report sends:** also your other patches that are on, whether Piko or HushGram is
  installed, and your account if you're signed in.
- **Screenshots:** they may stay on GitHub after a report is deleted.
- **Where to stop or delete:** in Community's Profile, and Stop using in Report a bug too.

What changed in version 2 (7 December 2026):

- **Bug reports:** what a report sends, what becomes public on GitHub, and how long the server
  keeps it.
- **Your GitHub name:** kept only if you sign in with GitHub and turn on Mention me.

## Contact

support@southstar21.dev, for questions or to ask what is stored about you.

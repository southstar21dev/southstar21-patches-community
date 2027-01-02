# Privacy: Community themes, bug reports and suggestions

Community themes, bug reports and suggestions are optional parts of southstar21 Patches, in
Instagram, YouTube Music, Reddit, X, YouTube and Pinterest, with one policy and one agreement for all
of them. The app sends nothing to this server until you agree to this policy. Agreeing turns them on;
Stop using Community, in Community's Profile or in Report a bug, takes the agreement back and turns
them off. Each app is on its own: you agree in it, it has its own random id and sign-in, and stopping
in one doesn't stop the others. The policy is built into the app, so you can read it there before
agreeing, and reading it sends nothing. This page says what the server at patches.southstar21.dev
keeps, and why.

You can always leave: turn off bug reports and Community whenever you like, in Community's Profile or
in Report a bug. Nothing more is sent from that app after that. Have an account? Delete it in
Community's Profile, with everything you sent while signed in.

Last updated: 2 January 2027, version 8.

## Without an account

You can browse, try and add themes without signing in.

- **Adding a theme:** the app sends a random id made for this install, never anything from your phone
  or your account in the app. The server keeps only a one-way hash of it, next to the theme, so each
  install counts once.
- **Reporting a theme:** the app sends the reason you pick and the random id. The server keeps only a
  one-way hash of the id, so each install reports a theme once.
- **Opening a shared link:** the theme's open count goes up by one. Nothing about you is kept with it.
- **One id for all of it:** the same id goes with a theme you add, a theme you report, and your bug
  reports and suggestions. The server keeps only a one-way hash of it with each, but the hashes can be
  the same, so it could tell that they came from the same install. The app never puts the id in a web
  address, so it isn't in the server's log.

## With an account

You need an account to share themes and to rate them. You sign in with Google or GitHub.

| What is kept | Why |
| --- | --- |
| Your Google or GitHub account id and email address | To recognize you when you sign in again. Never shown to anyone, never used to contact you unless you write to me first |
| Your handle and avatar (one of the app's built-in ones) | Shown next to the themes you share |
| The themes you share: name, build code (which says the app), when, and their review state | To show them in Community |
| Your ratings | To count each account once per theme |
| When you last signed in with Google or GitHub | A sign-in ends after 180 days at most, or 5 days without use. Never shown to anyone |

When you sign in, a page of this server asks you to tap Continue. Signing in has a short-lived code
from Google or GitHub, which goes to your app only after that tap and is never logged.

Your name and profile picture from Google or GitHub are not copied. Your account in Instagram or the
other apps is never linked, read or sent.

## Bug reports and suggestions

- **No account needed:** anyone who agrees to this policy can send one. Each one says which app it was
  sent from.
- **What a suggestion sends:** what you write, the patch if you pick one, screenshots if you add them,
  the app's version and the patches' version, and the random id of this install. No phone model,
  Android version, settings, list of patches, crashes or what stopped working. Sent while signed in,
  it is also tied to your account. What is said below about screenshots, what becomes public, your
  GitHub name, how long it's kept, deleting and limits goes for both.
- **What a bug report sends:** what you write, the phone details and settings you leave on, the list
  of your other southstar21 patches that are on if you leave it on, in Instagram, which features of the
  patches stopped working since it last started or the time before, if you leave it on (each with the
  error's type, where in the patches' code it happened, and its message if it's one that Android, Java
  or the patches are known to use, without what varies in it, such as names, text and links),
  screenshots if you add them, which other patch makers' patches are in the app, out of Piko, HushGram,
  Morphe Patches, HushPinterest, X Swipe, bin0culars and Adobo (always, so the issue says so), the
  settings you changed in them if you say yes, and the random id of this install, so this phone can
  list your reports. The server keeps only a one-way hash of the id. Sent while
  signed in, a report is also tied to your account, so it's listed and deleted with it.
- **Crashes, in Instagram:** if it crashed in the last day, a report says so too, unless you turn off
  What stopped working: the error's type, its message by the same rule, where in Instagram's or the
  patches' code it happened, and which glass parts were on screen. The full crash logs stay on your
  phone.
- **Old patches:** a bug report from patches older than the newest stable version isn't taken, and
  nothing of it is kept: the answer says how to update.
- **A crash somebody reported already:** your report becomes a comment on that issue instead of an
  issue of its own. The rest is the same, deleting it included.
- **I have this too:** instead of a report you can add your phone to an issue that is there. That sends
  the app, the patches' version, the app's version, the phone's model, the Android version and the
  random id of this install. All but the id is listed in a comment on the issue, without a name. The
  server keeps it, with a one-way hash of the id, until 30 days after the issue is closed. Take it back
  in the app, and it leaves the server and the comment.
- **Screenshots:** up to 4, 10 MB each. They're public on the issue, on GitHub, with everything they
  show. What is hidden in the file, such as where and when a photo was taken and with which phone, is
  taken out on your phone before it's sent. The server draws each picture again before keeping it, and
  drops its file name. Screen recordings can only be added on GitHub itself, with your own GitHub
  account.
- **What becomes public:** the issue on GitHub, with everything the Review screen shows you before you
  send. Never the install id.
- **Your GitHub name:** only when you're signed in with GitHub and turn on Mention me. Then it's on the
  issue, and GitHub notifies you of replies.
- **How long the server keeps it:** until 30 days after the issue is closed, then it's deleted. Issues
  on GitHub stay, like any other.
- **Deleting a report:** delete it in the app: it leaves the server at once, and its title and text on
  GitHub are replaced with "Removed by the reporter". If GitHub can't be reached, the server keeps
  only the issue's number and tries again every 5 minutes until it's done. GitHub's edit history can
  still show the old text, and screenshots already on GitHub may stay there, at their links. Write to
  me to have those removed too.
- **Limits:** a few reports a day per install, to keep spam out.

## Updates and known issues

- **What this phone sends:** when you open the southstar21 Patches menu, and as Instagram starts, the app asks
  the server for the newest version of the patches, what changed in it, and my notes on the patches,
  such as a known issue on a new version of the app. The request says which app is asking and nothing
  else: nothing about you, your phone or your install, and not which versions you have. Whether you're
  up to date is worked out on your phone. The answer only says something; nothing in the app is switched
  on or off by it.

## Google's fonts, in Instagram

A Google font in the Look studio is downloaded from Google by Google Play services, which then knows
which font your phone asked for. That has nothing to do with this server or with this agreement, and it
doesn't happen while no such font is picked or previewed.

## Logs

The server keeps a log of requests for 3 days, to spot errors and abuse: the time, the method, the
path, the status, how long it took and whether it came with an account's sign-in, but not whose. No IP
addresses, no install id, nothing about your phone or the page you came from. Paths can hold the id of
a theme or a report.

Every request comes from an IP address. My server uses it to stop spam, in memory only, for up to an
hour. Cloudflare, which stands in front of the server, sees it too, under its own privacy policy.

## Where it lives

On a server I run myself, behind Cloudflare. Backups are encrypted and kept for 14 days.

The server is open source: its code, the rules for who may read and change what, and this
policy are all in this repository, under the GNU Affero General Public License v3.0. You can
check exactly what it keeps.

## Stopping

Stop using Community in the app (Community's Profile, Danger zone, or in Report a bug): it signs you
out in that app, takes back your agreement there and turns off Community, bug reports and suggestions,
and that app sends nothing more until you agree again. Your account, if you have one, stays until you
delete it. Themes you added stay on your phone.

## Deleting

Delete your account in the app (Community's Profile, Danger zone): your account, the themes you
shared, your ratings, and the bug reports and suggestions you sent while signed in, from every app, are
deleted at once, and leave the backups within 14 days. The issues of your reports on GitHub say
"Removed by the reporter" and are closed, with the same limits as deleting one report. A theme you
added from someone else stays on your phone; it's yours.

What isn't tied to your account: bug reports and suggestions you sent without signing in. The app you
delete your account in deletes its own first. Delete the ones from other apps one by one, in the app you
sent them from. The one-way hash of an install's id stays with the themes it added or reported, so each
install still counts once.

## Changes

If this policy changes, the app shows what changed and asks you to agree again before it
sends anything more.

What changed in version 8 (2 January 2027):

- **Updates and known issues:** every app, not only Instagram, asks for the newest version of the
  patches and my notes on them. The request says which app is asking and nothing else.
- **I have this too:** add your phone to an issue that is there. Its model and the versions you use go
  on the issue, in public, until you take it back.
- **Bug reports:** ones from old patches aren't taken, a crash that is known becomes a comment on its
  issue, and a report also names HushPinterest, X Swipe, bin0culars and Adobo if they're in the app.

What changed in version 7 (1 January 2027):

- **What goes with an error:** less: its message goes only if it's one that Android, Java or the
  patches are known to use, without what varies in it.
- **Screenshots:** what is hidden in the file, such as where a photo was taken, is taken out before
  it's sent.
- **What this policy said wrong:** deleting your account doesn't delete reports you sent from other
  apps without signing in, GitHub can still show parts of a deleted report, your IP address is used in memory for up
  to an hour, not a minute, and one random id goes with themes and reports alike. That was so before
  too: now it says so.
- **New here:** Google's fonts in Instagram, and that Cloudflare sees your IP address.
- **On the server:** its log keeps less, screenshots are drawn again, a deleted report's issue loses
  its title too and is tried again until GitHub takes it, and a sign-in ends after 180 days at most.

What changed in version 6 (28 December 2026):

- **More apps:** Community, with its themes and bug reports, is also in YouTube Music, Reddit, X,
  YouTube and Pinterest. You agree in each app on its own, one account works in all of them, and themes
  and reports say which app they're from.
- **Suggestions:** you can also suggest something. It sends less than a bug report, and becomes a
  public issue on GitHub the same way.
- **Other patch sets:** a bug report also says whether Morphe Patches is installed.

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

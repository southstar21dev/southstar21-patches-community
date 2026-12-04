# Privacy: Community themes

Community themes is an optional part of southstar21 Patches. It is off until you turn on the
Community themes patch, and the app sends nothing to this server until you open Community.
This page says what the server at patches.southstar21.dev keeps, and why.

## Without an account

You can browse, try and add themes without signing in.

- **Adding a theme:** the app sends a random id made for your install, never anything from
  your phone or your Instagram account. The server keeps only a one-way hash of it, next to
  the theme, so each install counts once.
- **Opening a shared link:** the theme's open count goes up by one. Nothing about you is kept.

## With an account

You need an account to share themes and to rate them. You sign in with Google or GitHub.

| What is kept | Why |
| --- | --- |
| Your Google or GitHub account id and email address | To recognise you when you sign in again. Never shown to anyone, never used to contact you unless you write to me first |
| Your handle and avatar (one of the app's built-in ones) | Shown next to the themes you share |
| The themes you share: name, build code, when, and their review state | To show them in Community |
| Your ratings | To count each account once per theme |

Your name and profile picture from Google or GitHub are not copied. Your Instagram account is
never linked, read or sent.

## Logs

The server keeps a log of requests (time, path, status) for 3 days, to spot errors and abuse,
without IP addresses. Rate limits use your IP address in memory only, for up to a minute.

## Where it lives

On a server I run myself, behind Cloudflare. Backups are encrypted and kept for 14 days.

## Deleting

Delete your account in the app (Community, You, Delete my account and themes): your account,
the themes you shared and your ratings are deleted at once. They leave the backups within 14
days. A theme you added from someone else stays on your phone; it's yours.

## Contact

support@southstar21.dev, for questions or to ask what is stored about you.

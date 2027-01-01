# southstar21 Patches Community

The server behind Community themes in [southstar21 Patches](https://github.com/southstar21dev/southstar21-patches): people share their Liquid Glass bar builds, others try them, add them and rate them. It also takes the bug reports and suggestions sent from the apps and turns them into GitHub issues, keeping each one in step with its issue. It runs at https://patches.southstar21.dev.

## Themes

A theme is a glass bar look as its build code, and the code says whose it is: `SS21-G1-` Instagram, `SS21-RG1-` Reddit, `SS21-XG1-` X, `SS21-YG1-` YouTube, `SS21-PG1-` Pinterest, `SS21-MG1-` YouTube Music. Released Instagram versions read only Instagram's, so the themes collection, `/api/community/top` and `/api/community/creators` give other apps' themes only to a request that names them: `?apps=reddit,x`. `tests/look-codes.tsv` holds codes written by the patches' own Java; `pb_hooks/buildcode.js` has to read and write them the same.

## Reports

`POST /api/community/bugs` takes `app` (`instagram`, `youtubemusic`, `reddit`, `x`, `youtube` or `pinterest`; `instagram` when left out) and `kind` (`bug` or `suggestion`; `bug` when left out). A suggestion needn't name a patch, and keeps no phone details beyond the app's and the patches' version. The lists (`GET /api/community/bugs`, `/bugs/open`, `/bugs/known`) take `?app=` and `&kind=` (`all` too), and show Instagram's bugs without them.

## Status

`GET /api/community/review/status`, with the review key in `X-Review-Key`, says how the server is doing: how much waits for review, reports stuck on their way to GitHub, the last webhook and the last run of each scheduled job, database and disk size, and the themes people reported with their reasons. It only reads, and names no accounts or installs.

## Tests

```sh
scripts/pocketbase.sh
node --test tests/*.test.js
```

## License

Free software under the [GNU Affero General Public License v3.0](LICENSE): anyone may use, change and share it, and anyone who runs a changed copy as a service must publish their changes too. The privacy policy is in [PRIVACY.md](PRIVACY.md).

# Account export

A runner can take all data out of Leveret. Three endpoints do this. Each one needs a full session: a watch session gets 403, and an MCP token gets 401.

| Endpoint | Answer |
|---|---|
| `GET /account/export` | One JSON document with all data, the files of each run, and the list of archives |
| `GET /account/export/archives` | Only the list of archives, for the settings page |
| `GET /account/export/files?archive=<index>` | One ZIP archive with the files of a part of the runs |

## Archives

- An archive holds the original recording and the samples of each run, the oldest run first. `README.txt` in the first archive describes the two Leveret formats.
- The list of objects in R2 decides which files exist. A file that is gone is not in the document and not in the archive.
- When R2 fails during the download, the Worker breaks the connection and the file has no ZIP directory. The browser reports a failed download, and no reader takes the part for a complete archive.
- The list of archives gives the exact size of each archive. The download itself has no `Content-Length`, because the Workers runtime sends a stream in chunks.
- The Worker reads the files one after the other, at the speed of the download. It never holds a full archive.
- An import or a delete between two downloads can move a run to another archive. Each archive names its own files.

`ARCHIVE_LIMITS` in `apps/api/src/account/exportFiles.ts` sets the size of an archive. The [limits of Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/) decide the number of runs. One request can make 1,000 calls to Cloudflare services on the Free plan and 10,000 on the Paid plan. A run needs two reads.

## Tables of the user store

| Table | In the export |
|---|---|
| `runs`, `run_best_powers`, `run_step_results`, `best_efforts` | `runs`, with the check-in (shoe, effort, note), the race choice, the trim and the summary before the trim |
| `cp_history` | `criticalPowerHistory` |
| `cp_settings` | `criticalPowerSettings` |
| `predictions` | `predictions` |
| `user_settings` | `settings`, with the power zones |
| `training_plan` | `plan` |
| `workouts` | `workouts`, also the deleted ones |
| `scheduled_runs` | `scheduledRuns` |
| `shoes` | `shoes` |
| `routes` | `routes` |
| `stretches`, `stretch_attempts` | `stretches` |
| `fitness_daily`, `race_predictions`, `prediction_state` | No. The server computes them from the runs and the settings. |
| `deleted_runs`, `deleted_scheduled_runs` | No. They hold only identifiers and hashes, which stop a late upload. |
| `run_files` | No. It holds the place, the size and the hash of each file, which `runs` names. |
| `account_deletion`, `store_meta` | No. They hold the state of the server. |

A row that does not read is not in its list. `unreadable` names its table and its identifier, and the export holds each other row. Settings that do not read appear as the default settings.

## Tables of the accounts database

No table of the accounts database is in the export. `users`, `passkeys`, `sessions`, `devices`, `webauthn_challenges`, `watch_link_codes` and `mcp_tokens` hold how a person signs in, and some rows are secrets. `security_events`, `mcp_audit`, `rate_limits`, `account_deletion_queue` and `account_purges` are records of the server.

A test in `apps/api/test/accountExport.test.ts` fails for a new table without a decision.

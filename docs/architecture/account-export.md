# Account export

A runner can take all data out of Leveret. Three endpoints do this. Each one needs a full session: a watch session gets 403, and an MCP token gets 401. The JSON document and each archive also need a passkey check of the last 10 minutes ([0009](decisions/0009-auth.md)). The API answers `PasskeyCheckRequired` (403) without one. The list of the archives needs no check.

| Endpoint | Answer |
|---|---|
| `GET /account/export` | One JSON document with all data, the files of each run, and the list of archives |
| `GET /account/export/archives` | Only the list of archives, for the settings page |
| `GET /account/export/files?archive=<index>` | One ZIP archive with the files of a part of the runs |

## Download links

The settings page downloads through the `/api` proxy of the web Worker. All tabs of a browser share one session cookie, so a page can still show one account while the cookie belongs to another. Each download link therefore names the account of its page in `page-user`. The proxy strips `page-user` from the URL, refuses empty or conflicting values with 401, and forwards the account in `x-leveret-user` for the API to verify against the session.

The phone sends the token of its session and no `page-user`. It writes the answer to a file, shows the progress and offers the share sheet:

- The answer of an archive has no length, so the phone uses the `bytes` of the list. It accepts an archive only when the file ends with the last ZIP record.
- A cancel or a sign-out stops a running download and removes the part that arrived.
- A complete file stays for one hour after the account ends, also through a new start of the app. AirDrop can read it after the share sheet closed. No screen offers it any more.
- The screen stays on during a download. iOS stops the download when the runner leaves the app for a longer time, and the runner then starts it again.

`GET /runs/:runId/export` gives the original recording of one run with its filename.

## Archives

An archive is a ZIP file with the original recording and the samples of each run, the oldest run first.

- The first archive has `README.txt`, which describes the two Leveret formats.
- The last file of each archive is `files-1.json`, `files-2.json` and so on. It names the run of each folder, and gives the size, the SHA-256 and the status of each file.
- The user store has the size and the hash of each file. The object store lists its files only for a run from before version 13 of the user store.

### Status of a file

The Worker reads a whole file and compares its size and its SHA-256 with the stored values. The first byte of the file goes out after that check. So bytes under the name of a good file are always good.

| Status | What the archive holds |
|---|---|
| `intact` | The file under its own name |
| `damaged` | The bytes as they are, under a name that ends with `.damaged` |
| `missing` | Nothing. The object store does not have the file. |

- The list names both files of each run, also of a run that lost them all. `runCount` counts that run.
- A `missing` file has no `bytes` when the user store does not have its size. That is so for a run from before version 13.
- A run has no `startedAt` in the list when the stored start is no date.
- The JSON document does not read the files, so it does not know the status. When the size of a file is not known either, the document names the file in `unreadable` with the table `run_files`.
- When R2 fails during the download, the Worker breaks the connection and the file has no ZIP directory. The browser reports a failed download, and no reader takes the part for a complete archive.

### Folders

A folder has the identifier of its run when that name is safe on each disk: lower-case letters, digits, `_` and `-`, at most 64 characters, and no reserved name of Windows. Each other identifier gives a readable part, `~` and a part of its SHA-256. Two runs never share a folder, also not on a disk that ignores case.

### Limits

`ARCHIVE_LIMITS` in `apps/api/src/account/exportFiles.ts` sets the size of an archive.

- An archive has at most 400 runs. The [limits of Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/) decide this number. One request can make 1,000 calls to Cloudflare services on the Free plan and 10,000 on the Paid plan. A run needs two reads.
- An archive has at most 1 GiB. This counts all bytes of the ZIP file: the files, their names and headers, the text file and the list of files.
- A run above 1 GiB gets its own archive. A ZIP file without the ZIP64 extension has at most 4 GiB. No archive holds a run above that, and `oversizedRuns` names it. The settings page shows the number and the size of these runs.

The list of archives gives the size of each archive. The size differs only when a file is damaged or missing. The download has no `Content-Length`, because the Workers runtime sends a stream in chunks. The Worker reads the files one after the other, at the speed of the download, and never holds a full archive.

An import or a delete between two downloads can move a run to another archive. Each archive names its own files.

## Tables of the user store

| Table | In the export |
|---|---|
| `runs`, `run_best_powers`, `run_step_results`, `best_efforts` | `runs`, with the check-in (shoe, effort, note), the race choice, the power source, the critical power, the basis of the load, the trim and the summary before the trim |
| `cp_history` | `criticalPowerHistory` |
| `cp_settings` | `criticalPowerSettings`, with the power source of a manual value |
| `predictions` | `predictions` |
| `user_settings` | `settings`, with the power zones, the choice of the power source, and the source of a manual critical power |
| `training_plan` | `plan` |
| `workouts` | `workouts`, also the deleted ones |
| `scheduled_runs` | `scheduledRuns` |
| `removed_scheduled_runs` | `removedScheduledRuns`: the scheduled runs that the runner deleted in the last days, with the time of the delete |
| `shoes` | `shoes` |
| `routes` | `routes` |
| `stretches`, `stretch_attempts` | `stretches`, with the line, the elevation profile, the source and the time of the archive of a stretch that has them |
| `fitness_daily`, `race_predictions`, `prediction_state` | No. The server computes them from the runs and the settings. |
| `deleted_runs` | `trashedRuns`: the runs that a restore can bring back, with the time and the change number of the delete, and the time of the permanent removal. A run that is gone for good is not in the export. |
| `deleted_scheduled_runs` | No. It holds only identifiers, which stop a late write. |
| `run_files` | No. It holds the place, the size and the hash of each file, which `runs` names. |
| `run_boxes`, `stretch_matches` | No. The first holds the area of each run, which the samples give. The second holds the runs that wait for the search for attempts. |
| `account_deletion`, `store_meta` | No. They hold the state of the server. |

Some columns of an exported table stay out:

| Column | Why |
|---|---|
| `runs.original_object_key`, `runs.sample_object_key` | The place of a file in the object store. `files` names the file in the archive. |
| `deleted_runs.original_object_key`, `deleted_runs.sample_object_key` | The place of a file in the object store. The archives hold no file of a run in the trash. Restore the run to export its files. |
| `deleted_runs.original_sha256` | A hash that stops a late upload. |
| `deleted_runs.scheduled_revision`, `deleted_runs.duplicate_ids_json` | The revision of the scheduled run and the runs of the same activity at the delete. A restore compares them with the store. |
| `cp_history.id`, `cp_history.change_seq` | A key and a counter of the server. The date and the run name the row. |
| `removed_scheduled_runs.day_run_ids` | The identifiers of the other scheduled runs of that day. A restore uses them. |
| `stretches.start_lat`, `stretches.start_lon`, `stretches.end_lat`, `stretches.end_lon` | The two ends of the line. `line` holds them. |
| `stretch_attempts.change_seq` | A counter of the server. The stretch has its own. |
| `user_settings.id`, `training_plan.id` | Always 1, because the table has one row. |

Each row of an exported table is in the document or in `unreadable`, which gives its table and its identifier. A row is in `unreadable` when it does not read, or when the run or the stretch that shows it does not read. The export holds each other row. Settings that do not read appear as the default settings.

The lists of runs, routes, stretches, shoes, workouts and scheduled runs do the same for a client. They leave out a row that does not read and name it in `unreadableIds`. A run whose start is no date does not read. The row is not deleted, so a client keeps what it has for that identifier. The web and the phone do this.

A run stays in the list when only one of its best powers or steps does not read. The run then has no such part, and `incompleteIds` names it. An upload, a trim or a delete of a run leaves out each value that does not read, so one bad value never stops a write of another run. The web and the phone show `Incomplete` with such a run.

A value that comes from more than one row has a mark when one of the rows does not read. The web shows the number of these rows next to the value:

| Answer | Key | Meaning |
| --- | --- | --- |
| `GET /fitness` | `unreadableIds` | The runs whose load or day does not read. |
| `GET /fitness` | `unreadableCpIds` | The runs whose critical power or power curve does not read. The latest critical power and its W' come from the last entry that reads. |
| `GET /records` | `unreadableIds` | The runs with a time that does not read, at each distance. The key of the document names the times at another distance. |
| `GET /stretches` | `incompleteIds` | The stretches with an attempt that does not read, or with a run whose samples the search for attempts could not read. |
| `GET /prediction` | `unreadableCpDates` | The days with a critical power setting that does not read. |
| `POST /plan/generate`, `POST /workouts/today` | `unreadableIds` | The scheduled and recorded runs that do not read ([0011](decisions/0011-workouts-catalogue-and-generation.md)). |

The server computes a day of the fitness history and a prediction again from the runs when the stored row does not read.

## Tables of the accounts database

No table of the accounts database is in the export. `users`, `passkeys`, `sessions`, `devices`, `webauthn_challenges`, `watch_link_codes` and `mcp_tokens` hold how a person signs in, and some rows are secrets. `security_events`, `mcp_audit`, `rate_limits`, `account_deletion_queue` and `account_purges` are records of the server.

A test in `apps/api/test/accountExport.test.ts` fails for a new table or a new column without a decision.

# 0006: Sync and offline

Status: proposed, 2026-12-15.

Labels: "verified" is a fact from a source that this work read. "Inferred" follows from verified facts. "Guess" has no source.

## Context

Two things move between the server and the watch:

1. The prepared run goes to the watch before the run. It must be there when the watch has no connection.
2. The recording comes back after the run. It must arrive one time, also after a retry, a crash or a second path.

## Facts

| Fact                                                                                                                                                   | Source                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| A background `URLSession` on the watch gets a response in the end, but the system can delay it. Small transfers are better.                            | Verified, <https://developer.apple.com/documentation/watchos-apps/keeping-your-watchos-app-s-content-up-to-date> |
| `transferFile` and `transferUserInfo` of WatchConnectivity deliver in order and continue while the application is suspended. The system can slow them. | Verified                                                                                                         |
| `updateApplicationContext` keeps only the newest value.                                                                                                | Verified                                                                                                         |
| An independent watch application must not use WatchConnectivity as its main source of data.                                                            | Verified, <https://developer.apple.com/documentation/watchos-apps/creating-independent-watchos-apps>             |
| A watch application with a complication on the active face gets about 4 background tasks per hour.                                                     | Verified                                                                                                         |
| A Queue delivers at least one time, not exactly one time.                                                                                              | Verified, <https://developers.cloudflare.com/queues/reference/delivery-guarantees/>                              |
| R2 has a conditional write (`onlyIf`).                                                                                                                 | Verified                                                                                                         |

No transport gives "exactly one time". The design gets the same result with delivery of at least one time and an ingest that is safe to repeat.

## Choice

### The recording

- The watch makes the run identifier (a UUID version 7) when the run starts. The identifier never changes.
- At the end, the watch closes the recording file and computes its SHA-256.
- The watch keeps the file until the server confirms that hash.

### Upload: one endpoint, two paths

`PUT /runs/{runId}/recording` with the hash in a header.

1. The watch sends the file with a background `URLSession` over Wi-Fi, cellular or the phone link.
2. The watch also gives the file to the phone with `transferFile`. The phone sends it to the same endpoint.

The first path that arrives wins. The second gets the same answer.

### Ingest that is safe to repeat

| Step                                                                                                       | Why a second run of the step changes nothing                                                           |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| The Worker checks the hash of the body.                                                                    | A damaged body gets a refusal, and the watch sends again.                                              |
| The Worker writes the file to R2 at a new key of this upload, after the user store recorded the key.       | The upload with the first commit keeps its files. The files of the other uploads go.                                                                         |
| The Worker inserts the run row in D1 with the run identifier as the key, `ON CONFLICT DO NOTHING`.         | One row per run.                                                                                       |
| The Worker starts the ingest workflow with the run identifier as the idempotency key.                      | A second start returns the same workflow run. This is the method of the scan workflow in isagentready. |
| The Worker answers with a receipt: the run identifier and the stored hash.                                 | The same receipt each time.                                                                            |
| The watch deletes the file when the receipt has its hash.                                                  | A lost receipt gives one more upload, not a second run.                                                |

The same run identifier with another hash gets a refusal (409). The watch keeps the file, and the phone shows the conflict.

A deleted run stays deleted, also when the watch or the phone sends its recording again:

- A delete of a run leaves a tombstone with the run identifier, the hash of the original, the keys of its objects and the `changeSeq` of the delete.
- For 30 days the run is in the trash. The tombstone holds the rows of the run and `purge_after`, and the objects stay. The run counts in no list, record, fitness value or stretch.
- A restore in these 30 days writes the rows back with the same identifier and computes the models again. A run that came in again after the delete gives 409, also from another file of the same activity. A duplicate from before the delete does not count.
- A restore names the `changeSeq` of the delete in `baseChangeSeq`. `GET /trash/runs` gives it. After a later delete, a late repeat of the first restore gives 409.
- A delete can name the `changeSeq` of the run in `baseChangeSeq`. A restore gives the run a new number, so a late repeat of the delete gives 409. A delete without the number, from an older client, has no such check.
- The scheduled run of a restored run is done again only when it did not change after the delete. Otherwise the run has no scheduled run.
- A scheduled run that is done again gets the workout of before the delete, because that is the workout that the runner ran. The tombstone keeps it.
- A run without a time zone gets the zone of the settings at the restore, unless that zone is UTC. Its load base stays.
- The purge removes each object on its own. An object that R2 keeps waits for the next alarm.
- After `purge_after` the alarm of the user store removes the rows and the objects. The tombstone stays without them.
- No later run gets the identifier of a deleted run. So a late step or a repeat of the old delete cannot reach a newer run.
- A repeated delete gives 200 and the `changeSeq` of the first delete. It writes nothing in the store. An unknown identifier gives 404.
- The same recording gets the normal receipt with `deduplicated: true`, and the server stores nothing. So the watch and the phone remove their file.
- A recording with the identifier of a deleted run and another hash gets 409.
- A file import (FIT, Strava) has no recording identifier, so it can import the run again. It never sets a plan link.
- The identifier of an import is `run_<hash of the source>`. After a delete it is the first of `run_<hash>_2`, `run_<hash>_3` and so on without a tombstone.
- The Worker asks the store for this identifier before it writes the objects. When a delete closes the identifier before the store write, the store refuses the run. The Worker then removes its objects and asks again, 3 attempts at most.
- The purge of the account removes the tombstones.
- Before the purge removes files, it closes the user store for good. A late upload then gets an error, and only the time of the close stays.
- The close checks the deletion in the same transaction. A cancel that reaches the store first keeps the store open, and the account stays.
- For 48 hours after the purge, the hourly cron lists the files of the account again and removes a late one. One run lists at most 100 accounts.

The ingest workflow has these steps:

1. Decode the recording.
2. Write the sample object.
3. Compute the step results.
4. Compute the stored values of the run.
5. Find the canonical run (see 0008).
6. Update fitness, and store the first day whose prediction is old. The next read computes the prediction (see 0010).

Each step writes with a condition, so a replay is safe.

### The recording format

- One file: a header as JSON, then the columns, compressed with zlib. `packages/contract` defines the header.
- The header has the format version, the run identifier, the prepared run identifier, the power source, the device, the start time and the column list.
- The step events of the watch are in the file. The server computes the steps again from the samples and stores both.
- The store keeps the power target of a step. The run detail reads a heart rate or pace target from the original recording, so a client can compute the time in target of a trimmed step.
- The API refuses a recording that it cannot read, and the watch shows the text of the refusal. Damaged bytes, an unknown version or header, and a recording above a size limit each have their own text.
- Not FIT. The Garmin SDK for Swift has a license that Garmin can end (inferred from the license of the JavaScript SDK). FIT is an export format of the server.

### The prepared run on the watch

"Already there" and "send" both work:

- Already there: the server keeps the list "next runs" of the user. The watch gets the list at each start of the application, in each background task, and from the phone through `updateApplicationContext`. The watch stores the next runs with their routes.
- Send: the runner presses "to watch" on the web or the phone. The server marks the run as "next" and sends a push (see 0012). The phone passes the list to the watch. Without a push, the watch gets it at its next start.
- The watch shows the time of the last sync, so the runner can see at home that the run is there.
- A prepared run never changes after the start. An edit on the server makes a new revision.

### The two prepared run documents

| Endpoint             | Reader                       | Content                                                                                           |
| -------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /runs/next`     | Watch builds without routes  | Version 1: the compiled runs. A closed schema, so the document never gets a new key.              |
| `GET /prepared-runs` | Watch builds with routes     | Version 2: the compiled runs, their planned totals, and each route one time. Open to new keys.    |

- Both documents hold the planned runs from today to 6 days later. The day is the calendar day in the time zone of the settings.
- The identifier of a prepared run is `sr.<scheduledRunId>.<revision>`. An edit or a move gives a new identifier.
- A run without a power target needs no critical power.
- Without a critical power, `GET /prepared-runs` sends a run with a relative power target too. Each target in % of CP becomes `none`, and the run has `powerTargetsOff: true`. A target in watts, a heart rate target and a pace target stay. `GET /runs/next` cannot tell this, so it leaves the run out.
- `GET /prepared-runs` gives `display`: the distance unit and the power display of the settings, with the `changeSeq` of the settings.
- `GET /prepared-runs` gives `halfMarathonGoalSec` when the goal race of the plan is a half marathon from today on. The value is the middle of the target time of the plan.
- `GET /prepared-runs` gives `cpWatts` and its power source `cpSource`, from the same read as the targets. `cpSource` is absent when the server does not know it. `GET /runs/next` has no source.
- `GET /prepared-runs` names each scheduled run that the server cannot read in `unreadableIds`, with its `scheduledRunId`. `GET /runs/next` leaves the run out without a name, because its schema is closed.
- A route line has at most 1 500 points. Its hash is the first 16 characters of the SHA-256 of the line.

### From the phone to the watch

- The application context holds the bodies of both documents. The body of version 2 has an empty `routes` array.
- A context has at most 60 000 bytes. When it is too large, the phone first removes version 1, because no version 1 watch build was shipped.
- Then the phone removes the last runs of version 2 until the context fits.
- The limit is in bytes, so the letters of the names decide how many days fit. With 20 steps per run and names of 80 characters, 7 days fit at 1 byte per character. At 3 bytes per character, 5 days fit.
- Each route goes as one file with `transferFile`. Its metadata has the kind `route`, the route identifier and the hash.
- The watch reports the route hashes that it holds. The phone sends a missing hash one time, and again after 10 minutes without a report.
- A watch build that reports no route hashes gets no route file.

- The account settings in the context hold no power source. The settings and the targets can come from different moments, so only the document of the targets names their source.
- A save that changes the power source mode, the critical power mode, the manual value or its source makes the phone read both documents again.
- The phone keeps a run that the server cannot read from the earlier document. When the new document has another `cpSource`, the kept run loses its power targets.

### On the watch

- The watch asks for `GET /prepared-runs`. When the server answers 404, it asks for `GET /runs/next`.
- The watch keeps version 2 without routes in one file, and each route in `routes/<routeId>-<hash>.json`. A route from the API and a route from the phone write the same file.
- The newest document wins. The time of the server (`generatedAt`) decides when both documents have one. Else a context needs a later time than the held document, and an answer counts only when its request started after the last accepted document.
- The watch refuses a route file above 256 KB before it reads the file. A line of 5 000 points, the most that the watch accepts, needs about 140 KB in the worst case. The watch also refuses a route whose line does not match its hash.
- The watch finds a route file by its hash when no file has the identifier of the route. So two routes with the same line need one file.
- The watch removes a route file that no prepared run names, but not the route of the active run or of an interrupted run.
- The watch compares the date of each run with its own calendar day, so the labels are right after midnight without a connection. A run of an earlier day goes to the end of the list.
- A context with a higher `changeSeq` replaces the account settings. A context with an equal `changeSeq` replaces them only when a value changed and the context is not older, because a new fitted critical power does not raise `changeSeq`.
- The display settings of the document and of the context can differ. The higher `changeSeq` wins.
- The live screens and the summary follow the distance unit and the power display. The recording stays in meters and watts. A percentage of the critical power needs a run on the power source of that critical power, else the watch shows watts.
- `halfMarathonGoalSec` sets the goal of the half marathon mode. The runner can set another time on the watch, and that time holds until the goal of the account changes. Without a goal, the watch shows the finish time and no gap.
- A context for another account, or with an empty account, removes the prepared runs, the routes and the account settings from the watch. This rule needs an earlier context for the account of the watch, so a watch that paired with a code keeps its runs. The token and the upload queue stay, so each recording still goes to its owner. For an interrupted run, see [0005](0005-watch-recorder-and-sensors.md).
- A new credential for the same account keeps this state. Only a context for the account shows the prepared runs again.
- The watch loads the prepared runs and sends its recordings when it comes to the front, at most one time per 30 seconds and never during a run. The open home screen does this again each minute, because a list on watchOS has no pull to refresh.
- When the server refuses the token (401), the watch removes the token, the prepared runs and the routes. It keeps the account of the token, so the watch still records, and the recordings wait. The home screen shows `Signed out` with the number of waiting recordings, and `Pair Watch`. A refusal of an older token does not end a newer session.
- Each account has its own upload queue, and an upload uses only the token of that account. So a pairing with another account sends no recording of the first account. The watch counts those recordings and keeps them. Only a receipt of the server removes a recording from a queue.
- The runner can unpair on the watch. The question names the recordings that wait. The watch then asks the phone for no credential, because the phone would pair it again at once. The watch ends its own session on the server, now or at a later start. See [0009](0009-auth.md).
- An error of the server for one recording does not stop the others. The watch goes on with the next recording and tries the failed one again in a later pass. The row shows `Server error`.
- Without an answer the pass stops, because each next recording would wait for the same time limit. A server that hangs then costs one time limit per pass. The row shows `No connection`.
- A 429 answer applies to the account, so the pass stops too. The watch sends nothing for 60 seconds and then starts a new pass.
- The summary after a run shows the way of the recording: waiting, uploading, sent, or the reason of a refusal.
- The recording header holds the time zone of the watch at the start of the run.

### Edits and conflicts

The server owns each document. The web and the phone edit online. The watch does not edit: it reads prepared runs and writes recordings. So no merge of offline edits is necessary.

Each saved workout and each scheduled run has a revision. The client makes the identifier, and each write names the revision that it starts from (`baseRevision`).

| Stored row       | `baseRevision`           | Content of the request | Result                              |
| ---------------- | ------------------------ | ---------------------- | ----------------------------------- |
| None             | Absent                   | Any                    | The server creates revision 1       |
| None             | A number                 | Any                    | 409                                 |
| Present          | Any                      | Equal to the row       | 200, and the server writes nothing  |
| Present          | The stored revision      | Different              | The revision goes up by one         |
| Present          | Absent or another number | Different              | 409                                 |
| Deleted run      | Any                      | Any                    | 409                                 |

- The equal content rule makes a retry safe after a lost answer.
- A batch of scheduled run writes is one transaction. One refused operation refuses the batch.
- A batch names each scheduled run one time at most. A batch that names one run two times gives 400, because a retry of it is not safe.
- The server builds the answer inside the transaction of the write. A write whose answer cannot be built changes nothing.
- A list skips a stored row that does not decode, and the server logs the row. One bad row does not hide the other rows.
- A stored snapshot outside the limits of a workout ([0011](0011-workouts-catalogue-and-generation.md)) is such a bad row.
- One transaction reads all rows of a document (the detail of a run, the export). So the two sides of a link always agree. The read of the samples from R2 comes after it.

The training plan is one row with a revision. `PUT /plan` and the MCP tool `update_plan` take an optional `baseRevision`:

- With the key, the rules of the table above count. A write from an old revision gives 409.
- The value 0 means that no plan exists. When a plan with other content exists, the server gives 409. So the first save needs no read before it.
- Without the key, the write replaces each stored plan. Clients from before the key work in this way.
- A generation ([0011](0011-workouts-catalogue-and-generation.md)) raises the same revision. A plan that changed after the dry run gives 409.

`POST /routes`, `POST /shoes` and `POST /stretches` take an optional `id` from the client:

- A repeat with the same identifier and the same content gives the stored item, and the server writes nothing.
- The same identifier with other content gives 409. A deleted route also gives 409: the delete keeps a mark in `store_meta`.
- The delete of a route or a run also changes the stretches that name it. A repeat of a stretch leaves out the route and the runs that do not exist any more, and gives the stored stretch.
- Without the key, the server makes the identifier. A retry then makes a second item.

`PATCH /routes/:routeId`, `PATCH /stretches/:stretchId` and `DELETE /stretches/:stretchId` take an optional `baseChangeSeq`, the `changeSeq` of the item that the client read. The delete has it in the query:

- Another number gives 409, and the server writes nothing.
- A `PATCH` with the values that the item already has gives 200 from each number, and the server writes nothing.
- A repeated delete of a stretch gives 200 and the `changeSeq` of the first delete. The delete keeps a mark in `store_meta`, so a late create with that identifier gives 409.
- Without the key, the write replaces each stored value.
- A `PATCH` of a stretch takes a `name`, an `archived` flag, or both. The stretch then has `archivedAt`, the time of the archive. `false` removes it, and a repeat keeps the first time.
- An archived stretch keeps its attempts, and the search still adds new ones.
- A `PATCH` of an imported route takes only a name. A `drawing` for a route without control points gives a refusal.

A save of the route builder sends the name and the whole drawing. After a 409 the builder reads the routes again and compares the name and the drawing:

- When the version comes from an earlier save without an answer, the builder sends the save again with the new number.
- When only the name changed, and the runner did not type another name in the builder, the builder sends the drawing with the new name and the new number.
- For each other version, the builder shows `Changed elsewhere`, and the runner can load that version.

A planned run holds the identifier of its route, not a copy. After a route change:

- A new line or a new distance raises the revision of each planned run from today on that uses the route, as an edit of its workout does. The watch then gets a new prepared run and the new line, because the line has a new hash.
- A new name raises no revision, because the line and its hash stay the same.
- The active run and an interrupted run keep the route of their start.
- A done run shows the route as it is now.

`POST /account/mcp-tokens` takes an optional `id` too, but each repeat gives 409. The server holds only the hash of a token, so it cannot give the text again. The page then names the token whose text is lost and reads the list again. The runner revokes that token there, and the next create gets a new identifier.

`PATCH /runs/:runId` takes an optional `baseChangeSeq`, the `changeSeq` of the run that the client read. Another number gives 409. The number also goes up without an edit, for example after a new zone calculation. So after a 409 the client reads the run again and compares the edited fields:

- When each field has the value that the runner started from, or the new value, the client sends the change again with the new number.
- When another client changed a field, the client shows both values and the runner chooses.

`POST /runs/:runId/trim` takes the same `baseChangeSeq` in its body. `POST /runs/:runId/restore` has no body, so it takes the number in the query. Another number gives 409, and the server writes nothing. The client reads the run again:

- When the run already has the wanted range, the write is done.
- When the run has the range that the runner saw, the client sends the write again with the new number.
- When another device chose a range, the client shows the newer run and `Changed elsewhere` (web) or `Changed on another device` (phone).
- Without the number, the write replaces each stored range. The restore of an untrimmed run gives 200 from each number.

The runner can take back the choice of a race with `raceMark: "automatic"`. The goal race then decides again. `raceMark` in the run tells if the mark is a choice.

`GET /fitness` and `GET /records` give the `changeSeq` of the store at the read. When two answers of one refresh have different numbers, the account changed between them, and the client reads them again. The key is absent in an answer from before it.

`PATCH /settings` takes an optional `baseChangeSeq`, the `changeSeq` of the settings that the client read:

- Another number gives 409, unless the settings already hold each value of the patch.
- A repeat of the stored values gives 200, and the server writes nothing.
- The browser sends the time zone by itself. A change of only the time zone keeps the `changeSeq` of the settings, so it makes no later change conflict.
- The number therefore does not protect the time zone. A save with an earlier read can replace a newer zone: the last zone that arrives stays. The next page load of a browser sends its own zone again.
- After a 409 the web reads the settings again. It sends the change again while no other client changed the same value.
- Without the key, the write replaces the stored values.

No other run gets the identifier of a deleted scheduled run:

- A delete leaves a tombstone with the identifier, the time and the `changeSeq` of the delete.
- A write to a deleted identifier gives 409, also in a batch.
- A repeated delete gives 200 and the `changeSeq` of the first delete, and writes nothing.
- A delete of an unknown identifier gives 200 and leaves a tombstone too. A later create with that identifier gives 409.
- A delete with an old revision gives 409.
- The lists do not show the tombstones. The purge of the account removes them.

A `restore` operation of a batch brings a deleted scheduled run back:

- A delete by the runner moves the row to `removed_scheduled_runs`. The next schedule write or upload after 7 days forgets the row, and the tombstone stays. A row that does not decode is not kept, and a generation keeps no run that it removes.
- The operation names the revision that the delete named. The run comes back with its identifier, origin, lock, slot, day, status and workout, and the revision goes up by one.
- A repeat gives 200, and the server writes nothing. After a later delete, a repeat of the first restore gives 409.
- A deleted saved workout does not stop a restore, because the run has its own copy. A planned run of today or later follows its saved workout again.
- A route that is gone leaves the run without a route. A recorded run that is gone makes the run `planned`.
- Another run can take the place of the deleted one: its slot, its recorded run or its day. The restore then gives 409. A run that was already on that day does not count.
- The restored row removes the tombstone. A late repeat of the delete names an old revision and gives 409.

A client does not need this operation. The purge of the account removes the kept rows, and the account export holds them.

A deleted saved workout keeps its row and its revision. A delete names its `baseRevision`, so a repeated delete cannot remove a workout that the runner restored.

### The search for stretch attempts

An attempt is a pass of a run over the line of a stretch ([0010](0010-models.md)). The user store does the search, so it needs no open page:

- `stretch_matches` holds each pair of a run and a stretch that waits. The write that makes the work adds the pairs in its own transaction. These writes are an ingest, a new stretch, a trim and a restore. So a crash loses no pair, and a stretch that the runner creates during an upload finds that run.
- The same transaction sets the alarm of the Durable Object. Each alarm searches 20 runs at most, the newest run first. It sets the next alarm while pairs wait. A run that a failed try holds up goes behind the other runs.
- `run_boxes` holds the bounding box of each searched run. A stretch outside the box makes no pair, so most runs need no read of their samples. A run without a box always waits. Its first search stores the box.
- The search stores its result only when the samples and the trim of the run are still the same. It replaces all attempts of the pair, and an attempt has a fixed identifier. So a repeated search gives no second attempt.
- A trim removes the attempts outside the new range at once, and then searches the run again. A delete of the run removes its attempts, its pairs and its box.
- After 12 failed tries, or for a run whose samples are gone, the pair stays as `unreadable`. `GET /stretches` then names the stretch in `incompleteIds`.
- The search of the source run also stores the elevation profile of the stretch ([0010](0010-models.md)). Migration 20 queues each source run again, so a stretch without a profile gets one. A stretch without a source run has no profile.
- Migration 21 puts each pair in `stretch_matches` again. With a long rest near an end of the stretch, an older search could count a pass two times, leave out a lap, or fail.
- The search does not raise a `changeSeq`, so it never makes an edit of the runner conflict.
- `matching` in the stretch tells the state: `pending` (a run waits), `none` (no line, and no run waits) or `done`. The web reads the list again every 5 seconds while a stretch is `pending`.

Rejected: a search in the request, because 3 000 reads of samples do not fit in the limits of one request. Rejected: a queue or a workflow, because a second system can lose the agreement with the rows of the user store.

### The link of a recording to its scheduled run

The recording header names the prepared run. The ingest reads the scheduled run identifier from it and ignores the revision, so an edit after the start of the run does not break the link.

- The first recording links the scheduled run and makes it `done`. Another recording changes nothing.
- A recording that takes the place of a file import ([0008](0008-integrations.md)) takes the scheduled run of that import. The run stays `done`, with the workout that the runner ran. When the recording takes the place of two imports, the scheduled run of the second one becomes `planned` again.
- A done run accepts only a change of its link. The key `link` of the request sets or removes the link, and an absent key keeps it.
- A recording that names a deleted scheduled run links nothing.
- A delete of the recording makes the scheduled run `planned` again. A run of today or later then takes the current workout ([0011](0011-workouts-catalogue-and-generation.md)). A delete of the scheduled run keeps the recording.
- A delete of a route removes it from the scheduled runs and raises their revisions.

### The day of a run

- The ingest stores the time zone of the settings and the local date with each new run, also for UTC. A later change of the zone does not move the run.
- Rows from before migration 10 have no zone. The first settings write with a time zone fills them.
- The fill replays the ingest in its order. The Worker reads the power samples for the exact loads. After the fill, each value equals a direct ingest in that zone.
- A run without readable samples gets its stored load, scaled to its new critical power.
- The list of the runs to fill has the `changeSeq` of the store. The write compares it in its transaction. After a difference it stores nothing, and the Worker reads the list and the samples again.
- After 3 attempts the request gives 500, which the clients can send again. The settings stay as they were.

## Why

- A fixed identifier, a content hash and conditional writes make each retry harmless.
- Two paths give a short time to the review screen when the phone is near, and still work when the phone is gone.
- A watch that never edits removes the hard part of offline sync.

## Reversal

Easy for the transport paths. Hard for the recording format and the run identifier rule: each watch build in use writes them. Keep a decoder for each format version.

## Tests

- A fake watch client in the stack lane sends one recording 3 times, in parallel and in order. Pass: one run row, one object, one workflow run.
- The same client sends a file with a wrong hash. Pass: a refusal and no row.
- A test stops the workflow after each step and starts it again. Pass: the same final rows.

## Spike

Record a 60-minute run with the phone at home. Measure the time from "run ended" to "receipt" over Wi-Fi at home and over the phone link.

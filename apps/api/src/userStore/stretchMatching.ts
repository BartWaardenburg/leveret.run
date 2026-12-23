/**
 * The search for the attempts of the stretches in the samples of the runs.
 *
 * One batch reads a few runs from the object store and searches each one for
 * all stretches that wait for it. A batch ends inside the limits of one
 * alarm, and the alarm repeats while a pair waits. A result counts only when
 * the run and the stretch are still as the batch read them. If not, the pair
 * waits for the next batch, so each order of the writes gives the same attempts.
 *
 * The search is not an edit: it advances no `change_seq`, so an open edit of
 * a run or a stretch never conflicts with it.
 */
import { type ColumnCodecError, decodeSampleColumns } from "@leveret/ingest/ColumnCodec";
import { StretchElevation } from "@leveret/contract/Stretches";
import {
  isInsideTrim,
  type StretchEffort,
  stretchEfforts,
  type StretchRange,
  stretchTrack,
  type TrackBox,
  trackBox,
} from "@leveret/models/Stretch";
import { stretchProfile } from "@leveret/models/StretchProfile";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  decodeRow,
  LATEST_SCHEMA_VERSION,
  type SqlRow,
  UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import {
  migrateStore,
  readableRows,
  readMetaInteger,
  readTimeZone,
  runDayOf,
  textOf,
} from "./store.ts";
import { saveRunBox } from "./stretchQueue.ts";

/** The runs of one batch. Each run costs one read of the object store. */
const BATCH_RUNS = 20;

/** The tries of a run whose samples cannot be read. Their waits take about 3 hours together. */
const MAX_TRIES = 12;

const NullableFinite = Schema.NullOr(Schema.Finite);

const WaitingRunRow = Schema.Struct({
  id: Schema.String,
  started_at: Schema.Finite,
  local_date: Schema.NullOr(Schema.String),
  sample_object_key: Schema.String,
  trim_start_sec: NullableFinite,
  trim_end_sec: NullableFinite,
});

type WaitingRun = typeof WaitingRunRow.Type;

const WaitingStretchRow = Schema.Struct({
  id: Schema.String,
  line: Schema.NullOr(Schema.String),
  source_run_id: Schema.NullOr(Schema.String),
  source_start_sec: NullableFinite,
  source_end_sec: NullableFinite,
});

/** A range of two stored columns, or `null` when one is empty. */
export const storedRange = (startSec: number | null, endSec: number | null): StretchRange | null =>
  startSec === null || endSec === null ? null : { startSec, endSec };

const trimOf = (run: Pick<WaitingRun, "trim_start_sec" | "trim_end_sec">): StretchRange | null =>
  storedRange(run.trim_start_sec, run.trim_end_sec);

/** The efforts of one run on one stretch. */
interface FoundEfforts {
  readonly stretchId: string;
  /** The profile of the stretch, or `null` when the run is not its source or has no altitude. */
  readonly elevation: StretchElevation | null;
  readonly efforts: ReadonlyArray<StretchEffort>;
}

const ElevationJson = Schema.fromJsonString(StretchElevation);

/** Stores the profile of a stretch. */
export const saveElevation = <R>(
  sql: UserStoreSql<R>,
  stretchId: string,
  elevation: StretchElevation,
): Effect.Effect<unknown, UserStoreError, R> =>
  Schema.encodeEffect(ElevationJson)(elevation).pipe(
    Effect.mapError(
      (error) => new UserStoreError({ operation: "stretches.elevation", message: String(error) }),
    ),
    Effect.flatMap((json) =>
      sql.exec("UPDATE stretches SET elevation_profile = ? WHERE id = ?", [json, stretchId]),
    ),
  );

/** Stores an effort of a run. Its identifier is the same for each search. */
export const insertEffort = <R>(
  sql: UserStoreSql<R>,
  stretchId: string,
  run: { readonly id: string; readonly date: string },
  effort: StretchEffort,
  changeSeq: number,
): Effect.Effect<unknown, UserStoreError, R> =>
  sql.exec(
    `INSERT INTO stretch_attempts (
       id, stretch_id, run_id, date, elapsed_seconds, average_power_w,
       average_heart_rate_bpm, efficiency_w_per_bpm, start_sec, change_seq
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      `${stretchId}_${run.id}_${Math.round(effort.startSec)}`,
      stretchId,
      run.id,
      run.date,
      effort.elapsedSeconds,
      effort.averagePowerW,
      effort.averageHeartRateBpm,
      effort.efficiencyWPerBpm,
      effort.startSec,
      changeSeq,
    ],
  );

/** The runs of the next batch: the ones with the fewest tries, the newest run first. */
const waitingRuns = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ReadonlyArray<SqlRow>, UserStoreError, R> =>
  sql.exec(
    `SELECT r.id, r.started_at, r.local_date, r.sample_object_key, r.trim_start_sec, r.trim_end_sec
     FROM runs r
     WHERE r.id IN (
       SELECT run_id FROM stretch_matches
       WHERE state = 'pending'
         AND tries = (SELECT MIN(tries) FROM stretch_matches WHERE state = 'pending')
     )
     ORDER BY r.started_at DESC, r.id LIMIT ?`,
    [BATCH_RUNS],
  );

/** Ends the search of a run whose samples cannot be read. `GET /stretches` names the stretches. */
const giveUp = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  reason: string,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.andThen(
    Effect.logError("The search for stretch attempts cannot read a run", { runId, reason }),
    Effect.asVoid(
      sql.exec(
        "UPDATE stretch_matches SET state = 'unreadable' WHERE run_id = ? AND state = 'pending'",
        [runId],
      ),
    ),
  );

/** Searches the samples of a run for each stretch that waits for it. */
const searchRun = <R>(
  sql: UserStoreSql<R>,
  run: WaitingRun,
  bytes: Uint8Array,
): Effect.Effect<
  { readonly box: TrackBox | null; readonly found: ReadonlyArray<FoundEfforts> },
  ColumnCodecError | UserStoreError,
  R
> =>
  Effect.gen(function* () {
    const columns = yield* decodeSampleColumns(bytes);
    const rows = yield* sql.exec(
      `SELECT s.id, s.line, s.source_run_id, s.source_start_sec, s.source_end_sec
       FROM stretch_matches m JOIN stretches s ON s.id = m.stretch_id
       WHERE m.run_id = ? AND m.state = 'pending'`,
      [run.id],
    );
    const trim = trimOf(run);
    const track = stretchTrack(columns);
    const kept = trim === null ? track : stretchTrack(columns, trim);
    // A stretch that does not read waits on, and its last try ends the search for it.
    const stretches = yield* readableRows(rows, (raw) =>
      decodeRow(WaitingStretchRow, "searchRun.stretch", raw),
    );
    const found = Arr.map(stretches, (stretch) => {
      const range = storedRange(stretch.source_start_sec, stretch.source_end_sec);
      const ground = range !== null && stretch.source_run_id === run.id ? range : null;
      const source = ground !== null && isInsideTrim(ground, trim) ? ground : null;
      return {
        stretchId: stretch.id,
        // A trim changes the attempts of a run and not the ground.
        elevation: ground === null ? null : stretchProfile(columns, ground),
        efforts: stretchEfforts(columns, kept, stretch.line, source),
      };
    });
    return { box: trackBox(track), found };
  });

/** Stores the result of a search, unless the run changed after the read. */
const saveSearch = <R>(
  sql: UserStoreSql<R>,
  run: WaitingRun,
  box: TrackBox | null,
  found: ReadonlyArray<FoundEfforts>,
): Effect.Effect<void, UserStoreError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const same = yield* sql.exec(
        `SELECT id FROM runs
         WHERE id = ? AND sample_object_key = ? AND trim_start_sec IS ? AND trim_end_sec IS ?`,
        [run.id, run.sample_object_key, run.trim_start_sec, run.trim_end_sec],
      );
      if (same.length === 0) {
        return;
      }
      yield* saveRunBox(sql, run.id, box);
      const date = runDayOf(run, yield* readTimeZone(sql));
      const changeSeq = yield* readMetaInteger(sql, "change_seq");
      for (const { efforts, elevation, stretchId } of found) {
        const waiting = yield* sql.exec(
          "DELETE FROM stretch_matches WHERE run_id = ? AND stretch_id = ? RETURNING run_id",
          [run.id, stretchId],
        );
        if (waiting.length > 0) {
          if (elevation !== null) {
            yield* saveElevation(sql, stretchId, elevation);
          }
          yield* sql.exec("DELETE FROM stretch_attempts WHERE run_id = ? AND stretch_id = ?", [
            run.id,
            stretchId,
          ]);
          yield* Effect.forEach(
            efforts,
            (effort) => insertEffort(sql, stretchId, { id: run.id, date }, effort, changeSeq),
            { discard: true },
          );
        }
      }
    }),
  );

const TriesRow = Schema.Struct({ tries: Schema.Finite });

/**
 * Searches one run. The try counts before the work, so a run that stops the
 * whole object goes behind the other runs and has a last try.
 */
const matchRun = <E, R>(
  sql: UserStoreSql<R>,
  readObject: (key: string) => Effect.Effect<Uint8Array | null, E, R>,
  raw: SqlRow,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const runId = textOf(raw["id"]);
    const claimed = yield* sql.exec(
      `UPDATE stretch_matches SET tries = tries + 1
       WHERE run_id = ? AND state = 'pending' RETURNING tries`,
      [runId],
    );
    const tries = yield* Effect.forEach(claimed, (row) =>
      Effect.map(decodeRow(TriesRow, "matchRun.tries", row), (decoded) => decoded.tries),
    );
    if (tries.length === 0) {
      return;
    }
    if (Arr.every(tries, (count) => count > MAX_TRIES)) {
      return yield* giveUp(sql, runId, "Each try failed.");
    }
    const run = yield* Effect.option(decodeRow(WaitingRunRow, "matchRun.run", raw));
    if (run._tag === "None") {
      return yield* giveUp(sql, runId, "The run does not read.");
    }
    const bytes = yield* Effect.result(readObject(run.value.sample_object_key));
    if (bytes._tag === "Failure") {
      return yield* Effect.logWarning("The samples of a run cannot be read now", { runId });
    }
    if (bytes.success === null) {
      return yield* giveUp(sql, runId, "The samples are absent.");
    }
    yield* searchRun(sql, run.value, bytes.success).pipe(
      Effect.flatMap(({ box, found }) => saveSearch(sql, run.value, box, found)),
      Effect.catchTag("@leveret/ingest/ColumnCodecError", (error) =>
        giveUp(sql, runId, error.message),
      ),
    );
  });

/** Searches the next runs. A run that cannot be read never stops the other ones. */
export const matchNextRuns = <E, R>(
  sql: UserStoreSql<R>,
  readObject: (key: string) => Effect.Effect<Uint8Array | null, E, R>,
): Effect.Effect<void, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    yield* Effect.forEach(yield* waitingRuns(sql), (raw) => matchRun(sql, readObject, raw), {
      discard: true,
    });
  });

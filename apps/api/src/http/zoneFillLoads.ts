/**
 * The loads of the zone fill. The user store holds no power samples, so the
 * Worker reads them from R2 and computes each load as the ingest does.
 */
import { InternalError } from "@leveret/contract/Errors";
import { decodeSampleColumns, type RunSampleColumns } from "@leveret/ingest/ColumnCodec";
import { sliceSampleColumns } from "@leveret/models/Trim";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { computeStoredRunLoad } from "../userStore/store.ts";
import {
  StaleZoneFillError,
  type StoredSettings,
  type StoredUpdateSettingsInput,
} from "../userStore/schema.ts";
import type { ZoneFill, ZoneFillLoad, ZoneFillPlan, ZoneFillRun } from "../userStore/zoneFill.ts";

/** The number of sample objects that the Worker reads at the same time. */
const READ_CONCURRENCY = 4;

/** The number of times that the Worker reads the runs again after a change of the store. */
const STALE_FILL_RETRIES = 2;

/** The power samples that the load counts: all of them, or the part inside the trim. */
const powerOf = (run: ZoneFillRun, columns: RunSampleColumns): ReadonlyArray<number | null> =>
  run.trimStartSec === null || run.trimEndSec === null
    ? columns.powerW
    : sliceSampleColumns(columns, { startSec: run.trimStartSec, endSec: run.trimEndSec }).powerW;

/**
 * Computes the load of each run from its samples. A run whose samples cannot
 * be read is absent, and the store scales its stored load.
 */
export const zoneFillLoads = (
  runs: ReadonlyArray<ZoneFillRun>,
  getRunObject: (key: string) => Effect.Effect<Uint8Array | null, InternalError>,
): Effect.Effect<ReadonlyArray<ZoneFillLoad>> =>
  Effect.map(
    Effect.forEach(
      runs,
      (run) =>
        Effect.gen(function* () {
          const bytes = yield* getRunObject(run.sampleObjectKey);
          if (bytes === null) {
            yield* Effect.logWarning("The samples of a run are absent", { runId: run.runId });
            return Option.none<ZoneFillLoad>();
          }
          const powerW = powerOf(run, yield* decodeSampleColumns(bytes));
          return Option.some({
            runId: run.runId,
            load: computeStoredRunLoad({ ...run, powerW }, run.leveretCpWatts),
          });
        }).pipe(
          Effect.catch(() =>
            Effect.as(
              Effect.logWarning("The samples of a run cannot be read", { runId: run.runId }),
              Option.none<ZoneFillLoad>(),
            ),
          ),
        ),
      { concurrency: READ_CONCURRENCY },
    ),
    Arr.getSomes,
  );

/** The storage that a write of the settings uses. */
interface SettingsBackend {
  readonly getRunObject: (key: string) => Effect.Effect<Uint8Array | null, InternalError>;
  readonly listZoneFillRuns: (
    userId: string,
    timeZone: string,
  ) => Effect.Effect<ZoneFillPlan, InternalError>;
  readonly updateSettings: (
    userId: string,
    patch: StoredUpdateSettingsInput,
    fill: ZoneFill | null,
  ) => Effect.Effect<StoredSettings, StaleZoneFillError | InternalError>;
}

/**
 * Writes the settings. A time zone also fills the runs without one. A run
 * that changes between the read of the samples and the write makes the loads
 * stale: the store then writes nothing, and the Worker reads all of it again.
 */
export const saveSettings = (
  backend: SettingsBackend,
  userId: string,
  patch: StoredUpdateSettingsInput,
): Effect.Effect<StoredSettings, InternalError> =>
  Effect.gen(function* () {
    if (patch.timeZone === undefined) {
      return yield* backend.updateSettings(userId, patch, null);
    }
    const { changeSeq, runs } = yield* backend.listZoneFillRuns(userId, patch.timeZone);
    const loads = yield* zoneFillLoads(runs, backend.getRunObject);
    return yield* backend.updateSettings(userId, patch, { changeSeq, loads });
  }).pipe(
    Effect.retry({ times: STALE_FILL_RETRIES, while: Schema.is(StaleZoneFillError) }),
    Effect.mapError((error) =>
      Schema.is(StaleZoneFillError)(error)
        ? new InternalError({ message: "The runs changed during this request. Try again." })
        : error,
    ),
  );

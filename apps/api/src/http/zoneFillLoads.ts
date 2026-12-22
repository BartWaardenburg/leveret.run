/**
 * The loads of the zone fill. The user store holds no power samples, so the
 * Worker reads them from R2 and computes each load as the ingest does.
 */
import type { InternalError } from "@leveret/contract/Errors";
import { decodeSampleColumns, type RunSampleColumns } from "@leveret/ingest/ColumnCodec";
import { sliceSampleColumns } from "@leveret/models/Trim";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { computeStoredRunLoad } from "../userStore/store.ts";
import type { ZoneFillLoad, ZoneFillRun } from "../userStore/zoneFill.ts";

/** The number of sample objects that the Worker reads at the same time. */
const READ_CONCURRENCY = 4;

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
            leveretCpWatts: run.leveretCpWatts,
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

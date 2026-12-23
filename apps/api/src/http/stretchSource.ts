/**
 * The ground and the first attempt of a new stretch, from the samples of the
 * run that the runner takes it from.
 */
import { BadRequestError, InternalError } from "@leveret/contract/Errors";
import type { StretchSource } from "@leveret/contract/Stretches";
import { decodeSampleColumns } from "@leveret/ingest/ColumnCodec";
import { stretchEffort, stretchLine, stretchTrack } from "@leveret/models/Stretch";
import * as Effect from "effect/Effect";
import type { StoredRun, StretchMeasurement } from "../userStore/schema.ts";

/** The shortest source, in seconds. */
const MIN_SOURCE_SEC = 1;

interface SourceBackend {
  readonly getRun: (
    userId: string,
    runId: string,
  ) => Effect.Effect<StoredRun | null, InternalError>;
  readonly getRunObject: (key: string) => Effect.Effect<Uint8Array | null, InternalError>;
}

/**
 * Reads what the samples of a source give. A run that does not exist gives
 * `null`: the store then answers a repeat of an earlier create and refuses a
 * new one.
 */
export const measureSource = (
  backend: SourceBackend,
  userId: string,
  source: StretchSource,
): Effect.Effect<StretchMeasurement | null, BadRequestError | InternalError> =>
  Effect.gen(function* () {
    if (source.endSec - source.startSec < MIN_SOURCE_SEC) {
      return yield* new BadRequestError({ message: "The range must be 1 second or longer." });
    }
    const run = yield* backend.getRun(userId, source.runId);
    if (run === null) {
      return null;
    }
    const bytes = yield* backend.getRunObject(run.sampleObjectKey);
    if (bytes === null) {
      return yield* new InternalError({
        message: `Sample object missing for run ${source.runId}.`,
      });
    }
    const columns = yield* decodeSampleColumns(bytes).pipe(
      Effect.mapError((error) => new InternalError({ message: error.message })),
    );
    if (source.endSec > (columns.elapsedSec[columns.elapsedSec.length - 1] ?? 0)) {
      return yield* new BadRequestError({ message: "The range is outside the recording." });
    }
    return {
      line: stretchLine(stretchTrack(columns), source),
      effort: stretchEffort(columns, source),
    };
  });

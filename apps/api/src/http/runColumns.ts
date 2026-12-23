/** The read of the samples of a stored run. */
import type { InternalError } from "@leveret/contract/Errors";
import {
  type ColumnCodecError,
  decodeSampleColumns,
  type RunSampleColumns,
} from "@leveret/ingest/ColumnCodec";
import * as Effect from "effect/Effect";
import { failInternal, orInternal } from "../errors/internalError.ts";
import type { StoredRun } from "../userStore/schema.ts";

/** Reads the samples of a run. Each stored run has them, so an absent object is an internal error. */
export const readRunColumns = (
  backend: {
    readonly getRunObject: (key: string) => Effect.Effect<Uint8Array | null, InternalError>;
  },
  run: StoredRun,
): Effect.Effect<RunSampleColumns, InternalError> =>
  backend.getRunObject(run.sampleObjectKey).pipe(
    Effect.flatMap((bytes): Effect.Effect<RunSampleColumns, InternalError | ColumnCodecError> =>
      bytes === null
        ? failInternal("run.readColumns", `The samples of run ${run.id} are absent.`)
        : decodeSampleColumns(bytes),
    ),
    orInternal("run.readColumns"),
  );

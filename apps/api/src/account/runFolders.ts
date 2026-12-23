/**
 * The folder of a run in an export archive. An archive can go to a disk that
 * ignores case, and to Windows, which reserves some names. A run identifier
 * that is not safe there gets a safe name with a part of its hash.
 */
import type { InternalError } from "@leveret/contract/Errors";
import { sha256Hex } from "@leveret/ingest/ColumnCodec";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { orInternal } from "../errors/internalError.ts";

/** A name that is the same on each disk. It has no `~`, so it never equals a name with a hash. */
const SAFE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/u;

/** The device names of Windows. A file cannot have one of them, also not with an ending. */
const RESERVED_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)$/u;

const READABLE_LENGTH = 40;
const HASH_LENGTH = 16;

/** The folder name of a run. Two identifiers never share one, also not on a disk that ignores case. */
export const runFolder = (runId: string): Effect.Effect<string, InternalError> => {
  if (SAFE_NAME.test(runId) && !RESERVED_NAME.test(runId)) {
    return Effect.succeed(runId);
  }
  const readable = Str.slice(
    0,
    READABLE_LENGTH,
  )(Str.replace(/[^a-z0-9_-]+/gu, "-")(Str.toLowerCase(runId)));
  return sha256Hex(new TextEncoder().encode(runId)).pipe(
    Effect.map((hash) => `${readable}~${Str.slice(0, HASH_LENGTH)(hash)}`),
    orInternal("export.runFolder"),
  );
};

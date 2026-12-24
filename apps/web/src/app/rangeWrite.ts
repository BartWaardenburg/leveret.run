/**
 * The trim and the restore of a run from the range that the runner saw. The
 * change number of a run also goes up without a change of its range, so a
 * conflict first reads the run again. The write then goes again by itself
 * while no other device changed the range.
 */
import { BadRequestError, ConflictError } from "@leveret/contract/Errors";
import { type RunDetailDocument, RunTrimRange } from "@leveret/contract/Runs";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { isConflict } from "./leveret.ts";

/**
 * The run that the runner saw: its change number, and its kept range or `null`
 * without a trim. Both come from one read. The change number in the answer of
 * an edit can belong to a range that another device chose.
 */
export const RangeBase = Schema.Struct({
  changeSeq: Schema.Int,
  trim: Schema.NullOr(RunTrimRange),
});

/**
 * The text of a refused range write. The API names its own fields and seconds
 * in a refusal of the range, so the page shows its own text for that.
 */
export const rangeRefusal = (reason: string, error: unknown): string =>
  Schema.is(BadRequestError)(error) ? "Range not valid for this run" : reason;

/**
 * Sends `write` until the run has the range `wanted`. Fails with a conflict
 * when another device chose a range. `read` gives the run of the server.
 */
export const saveRange = <E1, E2, R>(
  read: Effect.Effect<RunDetailDocument, E1, R>,
  seen: typeof RangeBase.Type,
  wanted: RunTrimRange | null,
  write: (baseChangeSeq: number) => Effect.Effect<RunDetailDocument, E2, R>,
): Effect.Effect<RunDetailDocument, E1 | E2 | ConflictError, R> => {
  const writeAgain = Effect.gen(function* () {
    const detail = yield* read;
    const stored = detail.trim ?? null;
    if (Equal.equals(stored, wanted)) {
      return detail;
    }
    return Equal.equals(stored, seen.trim)
      ? yield* write(detail.run.changeSeq)
      : yield* new ConflictError({ message: "Another device changed the range of the run." });
  });
  return write(seen.changeSeq).pipe(Effect.catchIf(isConflict, () => writeAgain));
};

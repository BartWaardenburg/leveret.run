/**
 * The one way in which a page changes data on the server.
 *
 * - `send` has a time limit, so no page waits forever.
 * - Each request of a write first checks that the browser still has the
 *   session in which the runner clicked. A request without a `Writer` never
 *   leaves the browser.
 * - A 409 is a conflict and not a failure, so a page can show both versions.
 * - The server can store a write whose answer is lost. A create therefore
 *   keeps its identifier in an `Attempt`, and an edit names the version that
 *   it starts from. A repeat then changes nothing or conflicts.
 */
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Duration from "effect/Duration";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import {
  type ApiUnavailable,
  isConflict,
  isMissing,
  withAnswerLimit,
  writeFailureText,
} from "./leveret.ts";
import { asWriter, isSameSession, Writer } from "./pageUser.ts";
import { readMarker } from "./sessionMarker.ts";

/** The writer of a click: the user of the page and the session of the browser at this moment. */
export const writerOf = (userId: string): Writer => ({ userId, session: readMarker() });

/** The reason of a write that another device made impossible, on a page without a choice. */
export const CHANGED_ELSEWHERE = "Changed elsewhere";

/** The reason of a write whose answer did not reach the page. */
export const NO_ANSWER = "No answer";

const SIGNED_OUT = "Signed out.";

/** The message of each end of a write. */
export interface Ends<A, E, Stored, Refused, Conflicted, Missing> {
  readonly stored: (answer: A) => Stored;
  /** `error` tells the reasons apart that a page shows in its own way. */
  readonly refused: (reason: string, error: E | ApiUnavailable) => Refused;
  /** Another device was first. Absent: a refusal with `CHANGED_ELSEWHERE`. */
  readonly conflicted?: () => Conflicted;
  /** The item is not there any more, which a delete wants. Absent: a refusal. */
  readonly missing?: () => Missing;
}

const failedEnd = <A, E, Stored, Refused, Conflicted, Missing>(
  writer: Writer,
  error: E | ApiUnavailable,
  { refused, conflicted, missing }: Ends<A, E, Stored, Refused, Conflicted, Missing>,
): Refused | Conflicted | Missing => {
  if (!isSameSession(writer)) {
    return refused(SIGNED_OUT, error);
  }
  if (isConflict(error)) {
    return conflicted === undefined ? refused(CHANGED_ELSEWHERE, error) : conflicted();
  }
  return isMissing(error) && missing !== undefined
    ? missing()
    : refused(writeFailureText(error), error);
};

/**
 * Runs the requests of a write and gives the message of its end. The requests
 * have their own time limits, because the write also waits for the runner.
 */
export const sendUnlimited = <A, E, R, Stored, Refused, Conflicted = never, Missing = never>(
  writer: Writer,
  request: Effect.Effect<A, E | ApiUnavailable, R>,
  ends: Ends<A, E, Stored, Refused, Conflicted, Missing>,
): Effect.Effect<Stored | Refused | Conflicted | Missing, never, R> =>
  request.pipe(
    Effect.match({
      onSuccess: ends.stored,
      onFailure: (error) => failedEnd(writer, error, ends),
    }),
    asWriter(writer),
  );

/** Runs the requests of a write and gives the message of its end. `limit` holds for all requests together. */
export const send = <A, E, R, Stored, Refused, Conflicted = never, Missing = never>(
  writer: Writer,
  request: Effect.Effect<A, E, R>,
  ends: Ends<A, E, Stored, Refused, Conflicted, Missing>,
  limit?: Duration.Input,
): Effect.Effect<Stored | Refused | Conflicted | Missing, never, R> =>
  sendUnlimited(writer, withAnswerLimit(limit)(request), ends);

/**
 * The state of a write with a submission `S`: what the runner sent, with its
 * identifiers and its base. A component sends one submission at a time.
 */
type WriteState<S> =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Sending"; readonly submission: S }
  | { readonly _tag: "Failed"; readonly submission: S; readonly reason: string }
  /** Another device was first, so the same submission cannot succeed. */
  | { readonly _tag: "Conflicted"; readonly submission: S };

/** The answer of a submission. */
type WriteAnswer =
  | { readonly _tag: "Written" }
  | { readonly _tag: "Conflicted" }
  | { readonly _tag: "Refused"; readonly reason: string };

/** The state after the answer of a submission, or the same state for the answer of another one. */
export const afterAnswer = <S extends { readonly id: number }>(
  write: WriteState<S>,
  submissionId: number,
  answer: WriteAnswer,
): WriteState<S> => {
  if (write._tag !== "Sending" || write.submission.id !== submissionId) {
    return write;
  }
  const { submission } = write;
  switch (answer._tag) {
    case "Written":
      return { _tag: "Idle" };
    case "Conflicted":
      return { _tag: "Conflicted", submission };
    case "Refused":
      return { _tag: "Failed", submission, reason: answer.reason };
  }
};

/**
 * The write that the history keeps when the runner leaves the page. No command
 * waits for its answer after Back or Forward, so it is a failure with a retry.
 */
export const keptWrite = <S>(write: WriteState<S>): WriteState<S> =>
  write._tag === "Sending"
    ? { _tag: "Failed", submission: write.submission, reason: NO_ANSWER }
    : write;

/** The text of a write that did not succeed, or `null`. */
export const writeFailure = <S>(write: WriteState<S>): string | null => {
  switch (write._tag) {
    case "Failed":
      return write.reason;
    case "Conflicted":
      return CHANGED_ELSEWHERE;
    default:
      return null;
  }
};

/** A new identifier for an item. */
export const newId: Effect.Effect<string> = Effect.sync(() => SecureRandom.uuidV4Unsafe());

/**
 * Makes the identifier of an item before its first write. A second write
 * after a lost answer uses the same identifier, so the server holds the item
 * one time.
 */
export const MakeId = Command.make("leveret/MakeId", {}, () => newId);

/** A create that the runner sent: the identifier of the item and its content. */
export interface Attempt<A> {
  readonly id: string;
  readonly content: A;
}

/** The schema of an attempt, for the model of a component. */
export const attemptOf = <S extends Schema.Top>(
  content: S,
): Schema.Struct<{ readonly id: typeof Schema.String; readonly content: S }> =>
  Schema.Struct({ id: Schema.String, content });

/**
 * The attempt that a failed create leaves for its retry. A conflict means
 * that the identifier is in use or that the item is deleted, so the next
 * create gets a new one.
 */
export const attemptAfter = <A>(attempt: Attempt<A> | null, reason: string): Attempt<A> | null =>
  reason === CHANGED_ELSEWHERE ? null : attempt;

/**
 * Tells if a create sends the content of the last attempt again. It then
 * keeps the identifier of that attempt. Other content is a new item.
 */
export const isRepeat = <A>(last: Attempt<A> | null, content: A): last is Attempt<A> =>
  last !== null && Equal.equals(last.content, content);

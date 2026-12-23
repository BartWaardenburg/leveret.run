/**
 * The boundary between an internal failure and the client. The client gets one
 * neutral sentence, and the log gets the operation and the cause. A raw error
 * text can hold SQL, a bucket key or a URL with a position, so no answer holds one.
 */
import { InternalError } from "@leveret/contract/Errors";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { pipe } from "effect/Function";
import * as Match from "effect/Match";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const isInternalError = Schema.is(InternalError);

/** The most causes that a description follows. An error can be its own cause. */
const MAX_CAUSES = 5;

/** The most errors that a description names on each level. */
const MAX_ERRORS = 3;

/** The URL of a weather request holds the position of a run. */
const URL_TEXT = /\bhttps?:\/\/[^\s)"']+/gu;

/** The query of a URL without a scheme. The `?` of an SQL parameter follows no letter and no slash. */
const QUERY_TEXT = /(?<=[\w/])\?[^\s)"']+/gu;

const textOf = (error: object, key: string): string | null => {
  if (!Predicate.hasProperty(error, key)) {
    return null;
  }
  const value = error[key];
  return Predicate.isString(value) && value !== "" ? value : null;
};

/** The message of an error, or `null` for one that is empty or that repeats the message of the cause. */
const ownMessage = (error: object, cause: unknown): string | null => {
  const message = textOf(error, "message");
  const repeated = Predicate.isObject(cause) ? textOf(cause, "message") : null;
  return message !== null && repeated !== null && Str.includes(repeated)(message) ? null : message;
};

/** The names under which an error tells its operation: ours, and `method` of a remote call. */
const operationOf = (error: object): string | null =>
  textOf(error, "operation") ?? textOf(error, "method");

const titleOf = (error: object, name: string, message: string | null): string => {
  const operation = operationOf(error);
  const title = operation === null ? name : `${name} (${operation})`;
  return message === null ? title : `${title}: ${message}`;
};

/** The errors directly below an error: its cause, and the errors of an `AggregateError`. */
const causesOf = (error: object): ReadonlyArray<unknown> => {
  const cause = Predicate.hasProperty(error, "cause") ? error.cause : null;
  const errors = Predicate.hasProperty(error, "errors") ? error.errors : null;
  return [...(Predicate.isNullish(cause) ? [] : [cause]), ...(Arr.isArray(errors) ? errors : [])];
};

const reasonOf = (reason: Cause.Reason<unknown>): unknown =>
  Match.value(reason).pipe(
    Match.tag("Fail", ({ error }) => error),
    Match.tag("Die", ({ defect }) => defect),
    Match.tag("Interrupt", () => "Interrupt"),
    Match.exhaustive,
  );

const describeAll = (errors: ReadonlyArray<unknown>, causesLeft: number): string => {
  const texts = Arr.map(Arr.take(errors, MAX_ERRORS), (error) => describe(error, causesLeft));
  const more = errors.length - texts.length;
  return texts.length === 1
    ? Arr.join(texts, "")
    : `[${Arr.join(more > 0 ? [...texts, `${more} more`] : texts, ", ")}]`;
};

const describe = (error: unknown, causesLeft: number): string => {
  if (Cause.isCause(error)) {
    return describeAll(Arr.map(error.reasons, reasonOf), causesLeft);
  }
  if (!Predicate.isObject(error)) {
    return String(error);
  }
  const name = textOf(error, "_tag") ?? textOf(error, "name") ?? "Unknown error";
  if (name === "SyntaxError") {
    // The message quotes a part of the text that does not parse.
    return name;
  }
  const causes = causesOf(error);
  const own = titleOf(error, name, ownMessage(error, causes[0]));
  return causes.length === 0 || causesLeft === 0
    ? own
    : `${own}; ${causes.length === 1 ? "cause" : "causes"}: ${describeAll(causes, causesLeft - 1)}`;
};

/**
 * The text of an error and its causes for the log: the names, the operations
 * and the messages. It leaves out each URL, each query and the quote of a text
 * that does not parse, because these can hold health data.
 */
export const describeError = (error: unknown): string =>
  pipe(
    describe(error, MAX_CAUSES),
    Str.replace(URL_TEXT, "<url>"),
    Str.replace(QUERY_TEXT, "?<query>"),
  );

/** Logs the cause of a failed operation, and fails with the neutral text for the client. */
export const failInternal = (
  operation: string,
  cause: unknown,
): Effect.Effect<never, InternalError> =>
  Effect.andThen(
    Effect.logError("Internal error", { operation, cause: describeError(cause) }),
    Effect.fail(
      new InternalError({ message: "Something went wrong in Leveret. Try again later." }),
    ),
  );

/**
 * Turns each failure into an internal error with the neutral text, except the
 * errors that `keep` accepts. An `InternalError` stays as it is: its text is
 * neutral, or a text for the runner.
 */
export const orInternalExcept =
  <K>(keep: (error: unknown) => error is K, operation: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, K | InternalError, R> =>
    Effect.catchIf(
      effect,
      (error): error is E & (K | InternalError) => keep(error) || isInternalError(error),
      (error): Effect.Effect<never, K | InternalError> => Effect.fail(error),
      (error) => failInternal(operation, error),
    );

const isNever = (_error: unknown): _error is never => false;

/** Turns each failure into an internal error with the neutral text. See `orInternalExcept`. */
export const orInternal = (
  operation: string,
): (<A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, InternalError, R>) =>
  orInternalExcept(isNever, operation);

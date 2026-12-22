/**
 * The writes of the week plan. The plan page and the workout builder send
 * each change of a scheduled run as one batch, so a change of two days is
 * stored in full or not at all.
 */
import {
  type PutScheduledRunRequest,
  type ScheduledRun,
  ScheduledRunOperation,
} from "@leveret/contract/ScheduledRuns";
import type { SettingsDocument } from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { Command, UiSchema } from "effect/ui";
import { dayIn, timeZoneOf } from "./days.ts";
import {
  isConflict,
  LeveretClient,
  ScheduleTag,
  shownSettings,
  withAnswerLimit,
  writeFailureText,
} from "./leveret.ts";
import { asUser } from "./pageUser.ts";

/** The answer of a write of the week plan. */
export const ScheduleAnswer = UiSchema.TaggedEnum({
  Written: {},
  /** Another device changed one of the runs first. */
  Conflicted: {},
  Refused: { reason: Schema.String },
});

/** Writes scheduled runs with `POST /scheduled-runs/batch`. Each answer makes the shown week stale. */
export class WriteSchedule extends Command.Service<WriteSchedule>()("leveret/WriteSchedule", {
  args: { userId: Schema.String, operations: Schema.Array(ScheduledRunOperation) },
  success: ScheduleAnswer,
  mode: "queue",
  invalidates: () => [ScheduleTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, operations }) =>
        client.scheduledRuns.batch({ payload: { operations } }).pipe(
          withAnswerLimit,
          Effect.match({
            onSuccess: () => ScheduleAnswer.Written(),
            onFailure: (error) =>
              isConflict(error)
                ? ScheduleAnswer.Conflicted()
                : ScheduleAnswer.Refused({ reason: writeFailureText(error) }),
          }),
          asUser(userId),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** One write of the week plan as the runner sent it. A retry sends the same operations again. */
export const Submission = Schema.Struct({
  /** The number of the submission. Only the answer with this number settles it. */
  id: Schema.Int,
  /** The visit to the sheet that sent it, or `null` for a write without a sheet. */
  visit: Schema.NullOr(Schema.Int),
  /** The operations with the revisions that the runner saw. */
  operations: Schema.Array(ScheduledRunOperation),
});

type Submission = typeof Submission.Type;

/** The state of the write of a component. A component sends one submission at a time. */
export const ScheduleWrite = UiSchema.TaggedEnum({
  Idle: {},
  Sending: { submission: Submission },
  Failed: { submission: Submission, reason: Schema.String },
  /** Another device changed one of the runs first, so the same submission cannot succeed. */
  Conflicted: {},
});

export type ScheduleWrite = typeof ScheduleWrite.Type;

/** The time that an answer waits for the reads that the write made stale. */
export const REFETCH_BUDGET = "5 seconds";

/** Sends a submission. Its answer arrives after the shown week is fresh again. */
export const sendSubmission = <M>(
  userId: string,
  submission: Submission,
  answered: (submissionId: number, answer: typeof ScheduleAnswer.Type) => M,
): Command.Mapped<ReturnType<typeof WriteSchedule.make>, M> =>
  WriteSchedule.make({ userId, operations: submission.operations }).pipe(
    Command.map((answer) => answered(submission.id, answer)),
    Command.afterRefetch(REFETCH_BUDGET),
  );

/** The state after the answer of a submission, or the same state for the answer of another one. */
export const afterAnswer = (
  write: ScheduleWrite,
  submissionId: number,
  answer: typeof ScheduleAnswer.Type,
): ScheduleWrite => {
  if (write._tag !== "Sending" || write.submission.id !== submissionId) {
    return write;
  }
  switch (answer._tag) {
    case "Written":
      return ScheduleWrite.Idle();
    case "Conflicted":
      return ScheduleWrite.Conflicted();
    case "Refused":
      return ScheduleWrite.Failed({ submission: write.submission, reason: answer.reason });
  }
};

/** The reason of a write whose answer did not reach the page. */
export const NO_ANSWER = "No answer";

/**
 * The write that the history keeps when the runner leaves the page. No command
 * waits for its answer after Back or Forward, so it is a failure with a retry.
 */
export const keptWrite = (write: ScheduleWrite): ScheduleWrite =>
  write._tag === "Sending"
    ? ScheduleWrite.Failed({ submission: write.submission, reason: NO_ANSWER })
    : write;

/** The text of a write that did not succeed, or `null`. */
export const writeFailure = (write: ScheduleWrite): string | null => {
  switch (write._tag) {
    case "Failed":
      return write.reason;
    case "Conflicted":
      return "Changed elsewhere";
    default:
      return null;
  }
};

/** Tells if a stored run has the lock and the link or the status of a put. */
const hasState = (stored: ScheduledRun, { status, link, locked }: PutScheduledRunRequest) =>
  (locked === undefined || (stored.locked ?? false) === locked) &&
  (link?.type === "run" ? stored.runId === link.runId : stored.status === status);

/** Tells if a read of the week holds the result of one operation. */
const isStoredOperation = (
  operation: ScheduledRunOperation,
  runs: ReadonlyArray<ScheduledRun>,
): boolean => {
  const stored = runWith(runs, operation.id);
  if (operation.type === "delete") {
    return stored === null;
  }
  const { date, source, routeId } = operation.run;
  return (
    stored !== null &&
    stored.date === date &&
    stored.routeId === routeId &&
    Equal.equals(stored.source, source) &&
    hasState(stored, operation.run)
  );
};

/** Tells if a read of the week holds the result of a failed write: then only its answer was lost. */
export const isStored = (write: ScheduleWrite, runs: ReadonlyArray<ScheduledRun>): boolean =>
  write._tag === "Failed" &&
  Arr.every(write.submission.operations, (operation) => isStoredOperation(operation, runs));

/** The scheduled run with an identifier, or `null`. */
export const runWith = (runs: ReadonlyArray<ScheduledRun>, id: string): ScheduledRun | null =>
  Option.getOrNull(Arr.findFirst(runs, (run) => run.id === id));

/** The day of the runner, or `null` until the clock and the settings answer. */
export const todayOf = (
  now: number | null,
  settings: AsyncResult.AsyncResult<Pick<SettingsDocument, "settings">, unknown>,
): string | null =>
  now === null || (shownSettings(settings) === null && !AsyncResult.isFailure(settings))
    ? null
    : dayIn(now, timeZoneOf(shownSettings(settings)));

/**
 * Makes the identifier of a scheduled run or of a workout before its first
 * write. A second write after a lost answer uses the same identifier, so the
 * server holds the document one time.
 */
export const MakeId = Command.make("leveret/MakeId", {}, () =>
  Effect.sync(() => SecureRandom.uuidV4Unsafe()),
);

/** What a change of a scheduled run replaces. */
interface RunChange {
  readonly date?: string;
  readonly source?: ScheduledRun["source"];
  /** The new route, or `null` for no route. */
  readonly routeId?: string | null;
  readonly status?: "planned" | "skipped";
  /** The recorded run that did the workout. */
  readonly recordingId?: string;
  /** `false` lets the next generation of the plan change the run again. */
  readonly locked?: boolean;
}

/** The operation that changes a scheduled run and keeps its other values. */
export const changeRun = (run: ScheduledRun, change: RunChange): ScheduledRunOperation => {
  const routeId = change.routeId === undefined ? (run.routeId ?? null) : change.routeId;
  return {
    type: "put",
    id: run.id,
    run: {
      date: change.date ?? run.date,
      source: change.source ?? run.source,
      ...(routeId === null ? {} : { routeId }),
      status: change.status ?? (run.status === "skipped" ? "skipped" : "planned"),
      ...(change.recordingId === undefined
        ? {}
        : { link: { type: "run" as const, runId: change.recordingId } }),
      ...(change.locked === undefined ? {} : { locked: change.locked }),
      baseRevision: run.revision,
    },
  };
};

/** The planned runs of a day. */
const plannedOn = (runs: ReadonlyArray<ScheduledRun>, date: string): ReadonlyArray<ScheduledRun> =>
  Arr.filter(runs, (run) => run.date === date && run.status === "planned");

/** The planned run of a day that a new run replaces, or `null` when the day has none or more than one. */
export const replacedRun = (
  runs: ReadonlyArray<ScheduledRun>,
  date: string,
): ScheduledRun | null => {
  const [first, ...others] = plannedOn(runs, date);
  return first === undefined || others.length > 0 ? null : first;
};

/** A new run of the week. */
interface NewRun {
  readonly id: string;
  readonly date: string;
  readonly source: ScheduledRun["source"];
  /** The route, or `null` for no route. */
  readonly routeId: string | null;
}

/** The operation that plans a run on a day. The run takes the place of the one planned run of that day. */
export const planRun = (
  runs: ReadonlyArray<ScheduledRun>,
  { id, date, source, routeId }: NewRun,
): ScheduledRunOperation => {
  const replaced = replacedRun(runs, date);
  return replaced === null
    ? {
        type: "put",
        id,
        run: { date, source, ...(routeId === null ? {} : { routeId }), status: "planned" },
      }
    : changeRun(replaced, { source, routeId });
};

/** The planned run of a day that a move to that day swaps with, or `null` for a free day. */
export const swapPartner = (
  runs: ReadonlyArray<ScheduledRun>,
  moved: ScheduledRun,
  date: string,
): ScheduledRun | null =>
  date === moved.date
    ? null
    : (Arr.filter(plannedOn(runs, date), (run) => run.id !== moved.id)[0] ?? null);

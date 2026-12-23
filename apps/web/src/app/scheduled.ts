/**
 * The writes of the week plan. The plan page and the workout builder send
 * each change of a scheduled run as one batch, so a change of two days is
 * stored in full or not at all.
 */
import {
  type PutScheduledRunRequest,
  type ScheduledRun,
  type ScheduledRunListDocument,
  ScheduledRunOperation,
} from "@leveret/contract/ScheduledRuns";
import type { SettingsDocument } from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { Command, UiSchema } from "effect/ui";
import { dayIn, timeZoneOf } from "./days.ts";
import { LeveretClient, ScheduleTag, shownSettings, shownValue } from "./leveret.ts";
import { Writer } from "./pageUser.ts";
import { type PowerDisplay, powerDisplayOf } from "./units.ts";
import { send, writerOf } from "./write.ts";

/** The answer of a write of the week plan. */
export const ScheduleAnswer = UiSchema.TaggedEnum({
  Written: {},
  /** Another device changed one of the runs first. */
  Conflicted: {},
  Refused: { reason: Schema.String },
});

/** Writes scheduled runs with `POST /scheduled-runs/batch`. Each answer makes the shown week stale. */
export class WriteSchedule extends Command.Service<WriteSchedule>()("leveret/WriteSchedule", {
  args: { writer: Writer, operations: Schema.Array(ScheduledRunOperation) },
  success: ScheduleAnswer,
  mode: "queue",
  invalidates: () => [ScheduleTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, operations }) =>
        send(writer, client.scheduledRuns.batch({ payload: { operations } }), {
          stored: () => ScheduleAnswer.Written(),
          conflicted: () => ScheduleAnswer.Conflicted(),
          refused: (reason) => ScheduleAnswer.Refused({ reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** How the targets of scheduled runs show: with the critical power that the server used for them. */
export const targetDisplay = (
  settings: AsyncResult.AsyncResult<SettingsDocument, unknown>,
  week: AsyncResult.AsyncResult<ScheduledRunListDocument, unknown>,
): PowerDisplay => powerDisplayOf(shownSettings(settings), shownValue(week)?.cpWatts ?? null);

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
  Conflicted: { submission: Submission },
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
  WriteSchedule.make({ writer: writerOf(userId), operations: submission.operations }).pipe(
    Command.map((answer) => answered(submission.id, answer)),
    Command.afterRefetch(REFETCH_BUDGET),
  );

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
  if (operation.type !== "put") {
    return (stored === null) === (operation.type === "delete");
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

/** The load of the runs that the runner did not skip. */
export const plannedLoadOf = (runs: ReadonlyArray<ScheduledRun>): number =>
  Arr.reduce(runs, 0, (sum, { status, totals }) =>
    status === "skipped" ? sum : sum + (totals.load ?? 0),
  );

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

/** A planned run at the revision that the runner saw. */
export const SeenRun = Schema.Struct({ id: Schema.String, revision: Schema.Int });

type SeenRun = typeof SeenRun.Type;

/** The run that a new run on a day replaces, as the runner sees it now. */
export const seenOn = (runs: ReadonlyArray<ScheduledRun>, date: string): SeenRun | null => {
  const run = replacedRun(runs, date);
  return run === null ? null : { id: run.id, revision: run.revision };
};

/** Tells if a new run on a day replaces a run that the runner did not see. */
export const replacesUnseen = (
  runs: ReadonlyArray<ScheduledRun>,
  date: string,
  seen: SeenRun | null,
): boolean => {
  const now = seenOn(runs, date);
  return now !== null && (now.id !== seen?.id || now.revision !== seen.revision);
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

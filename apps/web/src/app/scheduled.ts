/**
 * The writes of the week plan. The plan page and the workout builder send
 * each change of a scheduled run as one batch, so a change of two days is
 * stored in full or not at all.
 */
import { ScheduledRunOperation, type ScheduledRun } from "@leveret/contract/ScheduledRuns";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Command, UiSchema } from "effect/ui";
import { isConflict, LeveretClient, ScheduleTag, writeFailureText } from "./leveret.ts";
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

/**
 * Makes the identifier of a scheduled run before its first write, and gives
 * the moment of the click. A second
 * write after a lost answer uses the same identifier, so the week holds the
 * run one time.
 */
export const NameNewRun = Command.make("leveret/NameNewRun", {}, () =>
  Effect.map(Clock.currentTimeMillis, (now) => ({ id: SecureRandom.uuidV4Unsafe(), now })),
);

/** What a change of a scheduled run replaces. */
interface RunChange {
  readonly date?: string;
  readonly source?: ScheduledRun["source"];
  /** The new route, or `null` for no route. */
  readonly routeId?: string | null;
  readonly status?: "planned" | "skipped";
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
      baseRevision: run.revision,
    },
  };
};

/** The operation that adds a run to a day. */
export const addRun = (
  id: string,
  date: string,
  source: ScheduledRun["source"],
  routeId: string | null,
): ScheduledRunOperation => ({
  type: "put",
  id,
  run: { date, source, ...(routeId === null ? {} : { routeId }), status: "planned" },
});

/** The planned run of a day that a move to that day swaps with, or `null` for a free day. */
export const swapPartner = (
  runs: ReadonlyArray<ScheduledRun>,
  moved: ScheduledRun,
  date: string,
): ScheduledRun | null =>
  date === moved.date
    ? null
    : (Arr.filter(
        runs,
        (run) => run.date === date && run.status === "planned" && run.id !== moved.id,
      )[0] ?? null);

/** The operations that move a run to a day. A planned run of that day takes the day of the moved run. */
export const moveRun = (
  runs: ReadonlyArray<ScheduledRun>,
  moved: ScheduledRun,
  date: string,
): ReadonlyArray<ScheduledRunOperation> => {
  const partner = swapPartner(runs, moved, date);
  return [
    changeRun(moved, { date }),
    ...(partner === null ? [] : [changeRun(partner, { date: moved.date })]),
  ];
};

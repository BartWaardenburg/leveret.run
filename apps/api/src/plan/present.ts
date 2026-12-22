/**
 * A scheduled run with its steps and totals for the runner of today. The
 * store builds it inside the transaction of a write, so a write never lands
 * without its answer.
 */
import type { PreparedStep } from "@leveret/contract/PreparedRun";
import type {
  PlannedForRun,
  ScheduledRun,
  StoredScheduledRun,
} from "@leveret/contract/ScheduledRuns";
import type { Workout } from "@leveret/contract/Workout";
import { plannedTotals } from "@leveret/workouts/Totals";
import * as Effect from "effect/Effect";
import type { PlanContext, PlannedSource } from "../userStore/schema.ts";
import { compileForRunner } from "./compile.ts";

/** The steps for the runner of today. A workout that does not compile gives no steps. */
export const stepsOf = (
  workout: Workout,
  context: PlanContext,
): Effect.Effect<ReadonlyArray<PreparedStep>> =>
  compileForRunner(workout, {
    cpWatts: context.cpWatts,
    runId: workout.id,
    date: context.today,
  }).pipe(
    Effect.map((run) => run?.steps ?? []),
    Effect.catch((error) =>
      Effect.as(
        Effect.logWarning("A workout does not compile", {
          workoutId: workout.id,
          code: error.code,
        }),
        [],
      ),
    ),
  );

/** Adds the steps and the totals of the runner to a scheduled run. */
export const toScheduledRun = (
  run: StoredScheduledRun,
  context: PlanContext,
): Effect.Effect<ScheduledRun> =>
  Effect.map(stepsOf(run.workout, context), (steps) => ({
    ...run,
    steps,
    totals: plannedTotals(run.workout, context.cpWatts, context.speedMps),
  }));

/** The plan of a recorded run for its review. */
export const toPlannedForRun = ({ context, route, run }: PlannedSource): PlannedForRun => ({
  scheduledRunId: run.id,
  date: run.date,
  workout: run.workout,
  totals: plannedTotals(run.workout, context.cpWatts, context.speedMps),
  ...(route === null
    ? {}
    : {
        route: {
          id: route.id,
          name: route.name,
          distanceM: route.distanceM,
          polyline: route.polyline,
        },
      }),
});

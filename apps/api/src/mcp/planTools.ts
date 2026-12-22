/**
 * The MCP tools for saved workouts, the catalogue and scheduled runs. Each
 * tool decodes its arguments with the contract schema and calls the function
 * that the HTTP endpoint calls.
 */
import type { InternalError } from "@leveret/contract/Errors";
import { PutScheduledRunRequest } from "@leveret/contract/ScheduledRuns";
import { EntityId, IsoDate, PutWorkoutRequest, Revision } from "@leveret/contract/Workouts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  type PlanBackend,
  removeScheduledRun,
  removeWorkout,
  saveWorkout,
  scheduledRunList,
  scheduleRun,
  workoutCatalogue,
  workoutList,
} from "../plan/service.ts";
import { PlanWriteError } from "../userStore/schema.ts";
import { decodeArguments, NoArguments, type ToolDefinition, type ToolOutcome } from "./tool.ts";

const ListScheduledRunsArguments = Schema.Struct({ from: IsoDate, to: IsoDate });

const SaveWorkoutArguments = Schema.Struct({ workoutId: EntityId, ...PutWorkoutRequest.fields });

const DeleteWorkoutArguments = Schema.Struct({ workoutId: EntityId, baseRevision: Revision });

const ScheduleRunArguments = Schema.Struct({
  scheduledRunId: EntityId,
  ...PutScheduledRunRequest.fields,
});

const DeleteScheduledRunArguments = Schema.Struct({
  scheduledRunId: EntityId,
  baseRevision: Revision,
});

/** The JSON Schema of the arguments, with the shared parts under `$defs`. */
const inputSchemaOf = (schema: Schema.Top): Readonly<Record<string, unknown>> => {
  const document = Schema.toJsonSchemaDocument(schema);
  return { ...document.schema, $defs: document.definitions };
};

/** Gives the client the reason of a refused write. */
const toOutcome = <A>(
  effect: Effect.Effect<A, PlanWriteError | InternalError>,
): Effect.Effect<ToolOutcome, InternalError> =>
  effect.pipe(
    Effect.map((data): ToolOutcome => ({ ok: true, data })),
    Effect.catchIf(Schema.is(PlanWriteError), ({ message }) =>
      Effect.succeed<ToolOutcome>({ ok: false, message }),
    ),
  );

const REVISION_RULE =
  "Leave baseRevision out to create, or send the revision that you read to change it.";

export const PLAN_TOOLS: ReadonlyArray<ToolDefinition<{ readonly plan: PlanBackend }>> = [
  {
    name: "list_workouts",
    title: "List workouts",
    description: "Lists the saved workouts with their steps and revisions.",
    scopes: ["read_plan"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: ({ plan }, userId, args) =>
      decodeArguments(NoArguments, args, () => toOutcome(workoutList(plan, userId))),
  },
  {
    name: "list_catalogue",
    title: "List catalogue",
    description:
      "Lists the workout templates with their parameters, default steps, and planned time, distance, and load.",
    scopes: ["read_plan"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: ({ plan }, userId, args) =>
      decodeArguments(NoArguments, args, () => toOutcome(workoutCatalogue(plan, userId))),
  },
  {
    name: "list_scheduled_runs",
    title: "List scheduled runs",
    description: "Lists the scheduled runs from one day to another, with both days included.",
    scopes: ["read_plan"],
    inputSchema: inputSchemaOf(ListScheduledRunsArguments),
    run: ({ plan }, userId, args) =>
      decodeArguments(ListScheduledRunsArguments, args, (range) =>
        toOutcome(scheduledRunList(plan, userId, range)),
      ),
  },
  {
    name: "save_workout",
    title: "Save workout",
    description: `Creates or changes a saved workout. ${REVISION_RULE} Scheduled runs of today and later take the change.`,
    scopes: ["write_plan"],
    inputSchema: inputSchemaOf(SaveWorkoutArguments),
    run: ({ plan }, userId, args) =>
      decodeArguments(SaveWorkoutArguments, args, ({ workoutId, ...request }) =>
        toOutcome(saveWorkout(plan, userId, workoutId, request)),
      ),
  },
  {
    name: "delete_workout",
    title: "Delete workout",
    description:
      "Deletes a saved workout. Send the revision that you read as baseRevision. Scheduled runs keep their copy of it.",
    scopes: ["write_plan"],
    inputSchema: inputSchemaOf(DeleteWorkoutArguments),
    run: ({ plan }, userId, args) =>
      decodeArguments(DeleteWorkoutArguments, args, ({ baseRevision, workoutId }) =>
        Effect.map(
          toOutcome(removeWorkout(plan, userId, workoutId, baseRevision)),
          (outcome): ToolOutcome =>
            outcome.ok && outcome.data === null
              ? { ok: false, message: `Workout ${workoutId} not found.` }
              : outcome,
        ),
      ),
  },
  {
    name: "schedule_run",
    title: "Schedule run",
    description: `Puts a saved workout or a catalogue template on a day, or changes a scheduled run. ${REVISION_RULE}`,
    scopes: ["write_plan"],
    inputSchema: inputSchemaOf(ScheduleRunArguments),
    run: ({ plan }, userId, args) =>
      decodeArguments(ScheduleRunArguments, args, ({ scheduledRunId, ...run }) =>
        toOutcome(scheduleRun(plan, userId, scheduledRunId, run)),
      ),
  },
  {
    name: "delete_scheduled_run",
    title: "Delete scheduled run",
    description: "Deletes a scheduled run. Send the revision that you read as baseRevision.",
    scopes: ["write_plan"],
    inputSchema: inputSchemaOf(DeleteScheduledRunArguments),
    run: ({ plan }, userId, args) =>
      decodeArguments(DeleteScheduledRunArguments, args, ({ baseRevision, scheduledRunId }) =>
        toOutcome(removeScheduledRun(plan, userId, scheduledRunId, baseRevision)),
      ),
  },
];

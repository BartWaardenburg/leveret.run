import { PreparedRunSet } from "@leveret/contract/PreparedRunV2";
import { PlannedForRun } from "@leveret/contract/ScheduledRuns";
import {
  DeleteScheduledRunResponse,
  PutScheduledRunRequest,
  ScheduledRunBatchRequest,
  ScheduledRunBatchResponse,
  ScheduledRunListDocument,
  ScheduledRunResponse,
} from "@leveret/contract/ScheduledRuns";
import {
  DeleteWorkoutResponse,
  PutWorkoutRequest,
  WorkoutCatalogueDocument,
  WorkoutListDocument,
  WorkoutResponse,
} from "@leveret/contract/Workouts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import vector from "../../../packages/contract/vectors/plan-api.json" with { type: "json" };
import { toPlannedForRun } from "../src/plan/present.ts";
import { createRoute, updateSettings } from "../src/userStore/entities.ts";
import { getPlannedForRun } from "../src/userStore/scheduledRuns.ts";
import { recordRun } from "../src/userStore/store.ts";
import { openPlanApiAt, repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { runInput } from "./support/runs.ts";

const NOW = Date.parse("2026-12-21T09:00:00.000Z");

/** The calls of the vector in their order, with the schema of the request and the answer. */
const CALLS = [
  {
    name: "createWorkout",
    method: "PUT",
    path: "/workouts/w-1",
    body: { ...workoutRequest(repeatWorkout("w-1", 2), null, true), templateId: "reps-threshold" },
    request: PutWorkoutRequest,
    response: WorkoutResponse,
  },
  {
    name: "createWorkoutWithoutTemplate",
    method: "PUT",
    path: "/workouts/w-2",
    body: workoutRequest(repeatWorkout("w-2", 1), null),
    request: PutWorkoutRequest,
    response: WorkoutResponse,
  },
  {
    name: "scheduleRun",
    method: "PUT",
    path: "/scheduled-runs/s-1",
    body: runRequest("2026-12-22", null, { routeId: "route_1" }),
    request: PutScheduledRunRequest,
    response: ScheduledRunResponse,
  },
  {
    name: "scheduleTemplate",
    method: "PUT",
    path: "/scheduled-runs/s-2",
    body: runRequest("2026-12-21", null, {
      source: { type: "template", templateId: "easy", values: { minutes: 40 } },
    }),
    request: PutScheduledRunRequest,
    response: ScheduledRunResponse,
  },
  {
    name: "changeWorkout",
    method: "PUT",
    path: "/workouts/w-1",
    body: workoutRequest(repeatWorkout("w-1", 3), 1, true),
    request: PutWorkoutRequest,
    response: WorkoutResponse,
  },
  {
    name: "linkRun",
    method: "PUT",
    path: "/scheduled-runs/s-2",
    body: runRequest("2026-12-21", 1, {
      source: { type: "template", templateId: "easy", values: { minutes: 40 } },
      link: { type: "run", runId: "run-1" },
    }),
    request: PutScheduledRunRequest,
    response: ScheduledRunResponse,
  },
  {
    name: "writeBatch",
    method: "POST",
    path: "/scheduled-runs/batch",
    body: {
      operations: [
        { type: "put", id: "s-3", run: runRequest("2026-12-23", null) },
        {
          type: "put",
          id: "s-1",
          run: runRequest("2026-12-24", 2, { routeId: "route_1", link: { type: "none" } }),
        },
        { type: "delete", id: "s-4", baseRevision: 1 },
      ],
    },
    request: ScheduledRunBatchRequest,
    response: ScheduledRunBatchResponse,
  },
  { name: "listWorkouts", method: "GET", path: "/workouts", response: WorkoutListDocument },
  {
    name: "listCatalogue",
    method: "GET",
    path: "/workouts/catalogue",
    response: WorkoutCatalogueDocument,
  },
  {
    name: "listScheduledRuns",
    method: "GET",
    path: "/scheduled-runs?from=2026-12-21&to=2026-12-31",
    response: ScheduledRunListDocument,
  },
  { name: "listPreparedRuns", method: "GET", path: "/prepared-runs", response: PreparedRunSet },
  {
    name: "deleteScheduledRun",
    method: "DELETE",
    path: "/scheduled-runs/s-3?baseRevision=1",
    response: DeleteScheduledRunResponse,
  },
  {
    name: "deleteWorkout",
    method: "DELETE",
    path: "/workouts/w-2?baseRevision=1",
    response: DeleteWorkoutResponse,
  },
] as const;

const Vector = Schema.Record(
  Schema.String,
  Schema.Struct({ request: Schema.optionalKey(Schema.Unknown), response: Schema.Unknown }),
);

const encode = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

describe("the vector of the plan endpoints", () => {
  it.effect("holds the requests and the answers of the API", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApiAt(NOW);
      yield* updateSettings(sql, {
        timeZone: "Europe/Amsterdam",
        cpMode: "manual",
        manualCpWatts: 300,
      });
      yield* createRoute(sql, "route_1", {
        name: "Loop",
        distanceM: 5000,
        elevationGainM: 10,
        shape: "loop",
        polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
      });
      yield* recordRun(sql, runInput("run-1", "2026-12-21T07:00:00Z"));

      const exchanges: Record<string, (typeof Vector.Type)[string]> = {};
      for (const { method, name, path, response, ...rest } of CALLS) {
        const body = "body" in rest ? rest.body : undefined;
        if ("request" in rest) {
          yield* Schema.decodeUnknownEffect(rest.request, { onExcessProperty: "error" })(body);
        }
        const reply = yield* call("full-token", method, path, body);
        expect(reply.status, name).toBe(200);
        yield* Schema.decodeUnknownEffect(response, { onExcessProperty: "error" })(reply.body);
        exchanges[name] = {
          ...(body === undefined ? {} : { request: body }),
          response: reply.body,
        };
      }
      const source = yield* getPlannedForRun(sql, "run-1", NOW);
      exchanges["plannedForRun"] = {
        response: yield* Schema.encodeUnknownEffect(PlannedForRun)(
          source === null ? null : toPlannedForRun(source),
        ),
      };

      expect(yield* encode(exchanges)).not.toContain("null");
      expect(yield* Schema.decodeEffect(Vector)(vector)).toEqual(exchanges);
      expect(Rec.keys(exchanges)).toEqual(Rec.keys(vector));
    }).pipe(Effect.scoped),
  );
});

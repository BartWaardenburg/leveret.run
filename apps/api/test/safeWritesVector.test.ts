import { PutTrainingPlanRequest, TrainingPlanDocument } from "@leveret/contract/Plan";
import { CreateRouteRequest, RouteResponse } from "@leveret/contract/Routes";
import { UpdateRunRequest, UpdateRunResponse } from "@leveret/contract/Runs";
import { SettingsDocument, UpdateSettingsRequest } from "@leveret/contract/Settings";
import { CreateShoeRequest, ShoeResponse } from "@leveret/contract/Shoes";
import { CreateStretchRequest, StretchResponse } from "@leveret/contract/Stretches";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import vector from "../../../packages/contract/vectors/safe-writes.json" with { type: "json" };
import { recordRun } from "../src/userStore/store.ts";
import { openPlanApiAt } from "./support/plan.ts";
import { runInput } from "./support/runs.ts";

const NOW = Date.parse("2026-12-21T09:00:00.000Z");

/** The calls of the vector in their order. A 409 of each write follows the write that it lost to. */
const CALLS = {
  createPlan: { method: "PUT", path: "/plan", request: PutTrainingPlanRequest },
  createPlanAgain: { method: "PUT", path: "/plan", request: PutTrainingPlanRequest },
  createRoute: { method: "POST", path: "/routes", request: CreateRouteRequest },
  createOtherRoute: { method: "POST", path: "/routes", request: CreateRouteRequest },
  createShoe: { method: "POST", path: "/shoes", request: CreateShoeRequest },
  createOtherShoe: { method: "POST", path: "/shoes", request: CreateShoeRequest },
  createStretch: { method: "POST", path: "/stretches", request: CreateStretchRequest },
  createOtherStretch: { method: "POST", path: "/stretches", request: CreateStretchRequest },
  editSettings: { method: "PATCH", path: "/settings", request: UpdateSettingsRequest },
  editSettingsFromOldNumber: {
    method: "PATCH",
    path: "/settings",
    request: UpdateSettingsRequest,
  },
  editRun: { method: "PATCH", path: "/runs/run-1", request: UpdateRunRequest },
  editRunFromOldNumber: { method: "PATCH", path: "/runs/run-1", request: UpdateRunRequest },
  automaticRaceMark: { method: "PATCH", path: "/runs/run-1", request: UpdateRunRequest },
} as const;

const RESPONSES = {
  createPlan: TrainingPlanDocument,
  createRoute: RouteResponse,
  createShoe: ShoeResponse,
  createStretch: StretchResponse,
  editSettings: SettingsDocument,
  editRun: UpdateRunResponse,
  automaticRaceMark: UpdateRunResponse,
} as const;

const strict = { onExcessProperty: "error" } as const;

describe("the vector of the writes that a client can repeat", () => {
  it.effect("holds the requests and the answers of the API", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApiAt(NOW);
      yield* recordRun(sql, runInput("run-1", "2026-12-21T07:00:00Z"));
      expect(Rec.keys(vector)).toEqual(Rec.keys(CALLS));
      for (const [name, { method, path, request }] of Rec.toEntries(CALLS)) {
        const { request: body, status, response } = vector[name];
        yield* Schema.decodeUnknownEffect(request, strict)(body);
        const reply = yield* call("full-token", method, path, body);
        expect({ name, ...reply }).toEqual({ name, status, body: response });
      }
      yield* Effect.forEach(
        Rec.toEntries(RESPONSES),
        ([name, response]) => Schema.decodeUnknownEffect(response, strict)(vector[name].response),
        { discard: true },
      );
    }).pipe(Effect.scoped),
  );
});

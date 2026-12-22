import { describe, expect, it } from "@effect/vitest";
import { BadRequestError } from "@leveret/contract/Errors";
import {
  GeneratePlanRequest,
  GeneratePlanResponse,
  TodaySuggestionDocument,
  TodaySuggestionRequest,
} from "@leveret/contract/Generation";
import { PutTrainingPlanRequest, TrainingPlanDocument } from "@leveret/contract/Plan";
import { PreparedRunSet } from "@leveret/contract/PreparedRunV2";
import {
  PutScheduledRunRequest,
  ScheduledRunListDocument,
  ScheduledRunResponse,
} from "@leveret/contract/ScheduledRuns";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import vector from "../../../packages/contract/vectors/generation-api.json" with { type: "json" };
import { updateSettings } from "../src/userStore/entities.ts";
import { HALF_MARATHON, MONDAY, NOW, recordHistory, setPlan, TODAY } from "./support/generation.ts";
import { openPlanApiAt } from "./support/plan.ts";

const Vector = Schema.Record(
  Schema.String,
  Schema.Struct({ request: Schema.optionalKey(Schema.Unknown), response: Schema.Unknown }),
);

const encode = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

/** Two weeks to a race, so the vector stays short. */
const PLAN_REQUEST = {
  goalRace: {
    name: "City 10",
    date: "2027-01-03",
    distanceKm: 10,
    targetMinSec: 2700,
    targetMaxSec: 2820,
  },
  blockWeeks: [],
  adaptations: [],
};

describe("the vector of the generation endpoints", () => {
  it.effect("holds the requests and the answers of the API", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApiAt(NOW);
      const exchanges: Record<string, (typeof Vector.Type)[string]> = {};
      const exchange = <A>(
        name: string,
        [method, path]: readonly [string, string],
        body: unknown,
        request: Schema.ConstraintDecoder<unknown> | null,
        response: Schema.ConstraintDecoder<A>,
      ) =>
        Effect.gen(function* () {
          if (request !== null) {
            yield* Schema.decodeUnknownEffect(request, { onExcessProperty: "error" })(body);
          }
          const reply = yield* call("full-token", method, path, body);
          expect(reply.status, name).toBe(200);
          exchanges[name] = {
            ...(body === undefined ? {} : { request: body }),
            response: reply.body,
          };
          return yield* Schema.decodeUnknownEffect(response, { onExcessProperty: "error" })(
            reply.body,
          );
        });

      yield* exchange(
        "suggestForNewRunner",
        ["POST", "/workouts/today"],
        {},
        TodaySuggestionRequest,
        TodaySuggestionDocument,
      );
      yield* recordHistory(sql);
      yield* exchange(
        "suggestForToday",
        ["POST", "/workouts/today"],
        { date: TODAY },
        TodaySuggestionRequest,
        TodaySuggestionDocument,
      );
      yield* exchange(
        "savePlan",
        ["PUT", "/plan"],
        PLAN_REQUEST,
        PutTrainingPlanRequest,
        TrainingPlanDocument,
      );
      const { applyToken } = yield* exchange(
        "previewPlan",
        ["POST", "/plan/generate"],
        {},
        GeneratePlanRequest,
        GeneratePlanResponse,
      );
      const { added, plan } = yield* exchange(
        "applyPlan",
        ["POST", "/plan/generate"],
        { applyToken },
        GeneratePlanRequest,
        GeneratePlanResponse,
      );
      yield* exchange(
        "savePlanWithRevision",
        ["PUT", "/plan"],
        {
          ...PLAN_REQUEST,
          goalRace: { ...PLAN_REQUEST.goalRace, distanceKm: 5 },
          // A vacation gives the next answer an added, a changed and a removed run.
          adaptations: [
            {
              id: "trip",
              kind: "vacation",
              startDate: "2026-12-24",
              endDate: "2026-12-27",
              capacityPct: 70,
            },
          ],
          blockWeeks: plan.blockWeeks,
          baseRevision: plan.revision,
        },
        PutTrainingPlanRequest,
        TrainingPlanDocument,
      );
      const [first] = added;
      yield* exchange(
        "lockRun",
        ["PUT", `/scheduled-runs/${first?.id}`],
        {
          date: first?.date,
          source: first?.source,
          status: "planned",
          locked: true,
          baseRevision: 1,
        },
        PutScheduledRunRequest,
        ScheduledRunResponse,
      );
      yield* exchange(
        "previewNextPlan",
        ["POST", "/plan/generate"],
        {},
        GeneratePlanRequest,
        GeneratePlanResponse,
      );
      yield* exchange("readPlan", ["GET", "/plan"], undefined, null, TrainingPlanDocument);
      yield* exchange(
        "listScheduledRuns",
        ["GET", `/scheduled-runs?from=${MONDAY}&to=2027-01-10`],
        undefined,
        null,
        ScheduledRunListDocument,
      );

      expect(yield* encode(exchanges)).not.toContain("null");
      expect(yield* Schema.decodeEffect(Vector)(vector)).toEqual(exchanges);
      expect(Rec.keys(exchanges)).toEqual(Rec.keys(vector));
    }).pipe(Effect.scoped),
  );
});

describe("the generation endpoints", () => {
  it.effect("write a plan that the watch gets", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApiAt(NOW);
      yield* recordHistory(sql);
      yield* call("full-token", "PUT", "/plan", {
        goalRace: HALF_MARATHON,
        blockWeeks: [],
        adaptations: [],
      });
      const preview = yield* call("full-token", "POST", "/plan/generate", {});
      const { applyToken } = yield* Schema.decodeUnknownEffect(GeneratePlanResponse)(preview.body);
      expect((yield* call("full-token", "POST", "/plan/generate", { applyToken })).status).toBe(
        200,
      );
      const again = yield* call("full-token", "POST", "/plan/generate", { applyToken });
      expect(again.status).toBe(409);

      const { runs } = yield* Schema.decodeUnknownEffect(ScheduledRunListDocument)(
        (yield* call("full-token", "GET", `/scheduled-runs?from=${TODAY}&to=2026-12-29`)).body,
      );
      const watch = yield* call("watch-token", "GET", "/prepared-runs");
      const prepared = yield* Schema.decodeUnknownEffect(PreparedRunSet)(watch.body);
      expect(Arr.map(prepared.runs, (run) => run.scheduledRunId)).toEqual(
        Arr.map(runs, (run) => run.id),
      );
      expect(runs.length).toBeGreaterThan(0);
    }).pipe(Effect.scoped),
  );

  it.effect("name the reason of a refusal, and answer 409 to a stale plan", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApiAt(NOW);
      const refusal = yield* call("full-token", "POST", "/plan/generate", {});
      expect([refusal.status, refusal.body]).toEqual([
        400,
        expect.objectContaining({ reason: "no-goal" }),
      ]);
      yield* updateSettings(sql, { cpMode: "manual", manualCpWatts: 250 });
      const save = (baseRevision: number, name: string) =>
        call("full-token", "PUT", "/plan", {
          goalRace: { ...HALF_MARATHON, name },
          blockWeeks: [],
          adaptations: [],
          baseRevision,
        });
      yield* call("full-token", "PUT", "/plan", PLAN_REQUEST);
      expect((yield* save(1, "A")).status).toBe(200);
      expect((yield* save(1, "B")).status).toBe(409);
      const past = yield* call("full-token", "POST", "/workouts/today", { date: "2026-12-22" });
      expect(past.status).toBe(400);
    }).pipe(Effect.scoped),
  );

  it.effect("answer a request that does not decode with the declared error", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApiAt(NOW);
      const requests = [
        ["POST", "/plan/generate", { applyToken: null }, "payload.applyToken"],
        ["POST", "/plan/generate", { applyToken: "" }, "payload.applyToken"],
        ["POST", "/workouts/today", { date: null }, "payload.date"],
        ["PUT", "/plan", { goalRace: 3 }, "payload.goalRace"],
        ["GET", "/scheduled-runs?from=soon&to=2027-01-01", undefined, "query.from"],
      ] as const;
      for (const [method, path, body, part] of requests) {
        const reply = yield* call("full-token", method, path, body);
        expect(reply.status, path).toBe(400);
        const { message } = yield* Schema.decodeUnknownEffect(BadRequestError)(reply.body);
        expect(message).toContain(part);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("refuse a plan with a day that does not exist", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApiAt(NOW);
      const illness = { id: "a-1", kind: "illness", capacityPct: 0 };
      const week = {
        weekNumber: 1,
        phase: "base",
        loadBudget: 100,
        longRunKm: 0,
        isDeload: false,
        isBRace: false,
      };
      const bad = [
        { goalRace: { ...HALF_MARATHON, date: "2027-02-29" } },
        { adaptations: [{ ...illness, startDate: "2027-02-29", endDate: "2027-03-07" }] },
        { adaptations: [{ ...illness, startDate: "2027-02-01", endDate: "2027-02-30" }] },
        { blockWeeks: [{ ...week, startDate: "2027-02-29" }] },
      ];
      for (const [index, changes] of bad.entries()) {
        const reply = yield* call("full-token", "PUT", "/plan", { ...PLAN_REQUEST, ...changes });
        expect(reply.status, `${index}`).toBe(400);
        const { message } = yield* Schema.decodeUnknownEffect(BadRequestError)(reply.body);
        expect(message).toContain("must be a day of the calendar");
      }
      yield* setPlan(sql, { ...HALF_MARATHON, date: "2027-02-29" });
      expect((yield* call("full-token", "GET", "/plan")).status).toBe(200);
      expect((yield* call("full-token", "PUT", "/plan", PLAN_REQUEST)).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("stay closed to the watch and to another user", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApiAt(NOW);
      yield* recordHistory(sql);
      yield* call("full-token", "PUT", "/plan", PLAN_REQUEST);
      for (const path of ["/plan/generate", "/workouts/today"]) {
        expect((yield* call("watch-token", "POST", path, {})).status, path).toBe(403);
      }
      const other = yield* call("other-token", "POST", "/plan/generate", {});
      expect(other.body).toMatchObject({ reason: "no-goal" });
    }).pipe(Effect.scoped),
  );
});

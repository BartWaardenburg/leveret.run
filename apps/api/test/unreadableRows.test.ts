/** The lists of the API with a stored row that does not read. */
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { openPlanApi } from "./support/plan.ts";
import { recordAll, seasonRun } from "./support/prediction.ts";

const FULL = "full-token";

/** The API with three runs, two routes, two shoes and two stretches. */
const openLists = Effect.gen(function* () {
  const api = yield* openPlanApi;
  yield* recordAll(
    api.sql,
    Arr.map([100, 101, 102], (index) => seasonRun(index)),
  );
  for (const name of ["One", "Two"]) {
    const writes = [
      [
        "/routes",
        {
          name,
          distanceM: 5000,
          elevationGainM: 10,
          shape: "loop",
          polyline: "_p~iF~ps|U_ulLnnqC",
        },
      ],
      ["/shoes", { brand: "Made", model: name }],
      [
        "/stretches",
        {
          name,
          distanceM: 400,
          elevationGainM: 5,
          avgGradePct: 1,
          attempts: Arr.map([90, 95], (elapsedSeconds) => ({
            runId: "run-100",
            date: "2026-12-18",
            elapsedSeconds,
            averagePowerW: null,
            averageHeartRateBpm: null,
          })),
        },
      ],
    ] as const;
    for (const [path, body] of writes) {
      expect((yield* api.call(FULL, "POST", path, body)).status, path).toBe(200);
    }
  }
  return api;
});

/** One statement that breaks the item of a list with the identifier or the name in it. */
const BROKEN = [
  ["/runs", "runs", "UPDATE runs SET effort = 99 WHERE id = 'run-101'"],
  ["/runs", "runs", "UPDATE runs SET signature_64 = '{' WHERE id = 'run-101'"],
  ["/routes", "routes", "UPDATE routes SET name = '' WHERE name = 'One'"],
  ["/routes", "routes", "UPDATE routes SET control_points = '{' WHERE name = 'One'"],
  ["/shoes", "shoes", "UPDATE shoes SET limit_km = -1 WHERE model = 'One'"],
  ["/stretches", "stretches", "UPDATE stretches SET distance_m = -1 WHERE name = 'One'"],
] as const;

describe("a list with a stored row that does not read", () => {
  for (const [path, key, statement] of BROKEN) {
    it.effect(`holds the other items and names the row: ${statement}`, () =>
      Effect.gen(function* () {
        const { call, sql } = yield* openLists;
        const idsOf = (body: unknown): ReadonlyArray<unknown> => {
          expect(body).toMatchObject({ [key]: expect.any(Array) });
          return Arr.map(Object(body)[key], (item) => Object(item).id);
        };
        const { body: before } = yield* call(FULL, "GET", path);
        expect(before).not.toHaveProperty("unreadableIds");
        yield* Effect.orDie(sql.exec(statement));

        const { body, status } = yield* call(FULL, "GET", path);
        expect(status).toBe(200);
        const lost = Arr.difference(idsOf(before), idsOf(body));
        expect(lost).toHaveLength(1);
        expect(body).toMatchObject({ unreadableIds: lost });
      }).pipe(Effect.scoped),
    );
  }

  it.effect("keeps a stretch with the attempts that read", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openLists;
      yield* Effect.orDie(
        sql.exec("UPDATE stretch_attempts SET elapsed_seconds = 0 WHERE elapsed_seconds = 90"),
      );
      const { body } = yield* call(FULL, "GET", "/stretches");
      expect(body).toMatchObject({
        stretches: [{ attempts: [{ elapsedSeconds: 95 }] }, { attempts: [{ elapsedSeconds: 95 }] }],
      });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a run whose best power or step does not read", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openLists;
      yield* Effect.orDie(
        sql.exec(
          "UPDATE run_best_powers SET watts = 9e999 WHERE run_id = 'run-101' AND duration_sec = 300",
        ),
      );
      const { body, status } = yield* call(FULL, "GET", "/runs");
      expect(status).toBe(200);
      expect(body).not.toHaveProperty("unreadableIds");
      expect(body).toMatchObject({
        runs: [
          { id: "run-102" },
          {
            id: "run-101",
            bestPowers: [{ durationSec: 120 }, { durationSec: 600 }, { durationSec: 900 }],
          },
          { id: "run-100" },
        ],
      });
    }).pipe(Effect.scoped),
  );
});

describe("the prediction with stored rows that do not read", () => {
  for (const statement of [
    "UPDATE predictions SET range_source = 'moon' WHERE rowid = (SELECT min(rowid) FROM predictions)",
    "UPDATE predictions SET seconds = 9e999 WHERE rowid = (SELECT min(rowid) FROM predictions)",
    "UPDATE prediction_state SET cp_source = 'moon'",
    "UPDATE runs SET race_choice = 'maybe' WHERE id = 'run-101'",
  ]) {
    it.effect(`answers from the other rows: ${statement}`, () =>
      Effect.gen(function* () {
        const { call, sql } = yield* openPlanApi;
        yield* recordAll(
          sql,
          Arr.map(Arr.range(100, 107), (index) => seasonRun(index)),
        );
        expect((yield* call(FULL, "GET", "/prediction")).status).toBe(200);
        yield* Effect.orDie(sql.exec(statement));
        const { body, status } = yield* call(FULL, "GET", "/prediction");
        expect(status).toBe(200);
        expect(body).toMatchObject({
          cpWatts: expect.any(Number),
          standard: expect.arrayContaining([expect.anything()]),
        });
      }).pipe(Effect.scoped),
    );
  }
});

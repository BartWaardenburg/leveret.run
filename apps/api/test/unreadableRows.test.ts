/** The lists of the API with a stored row that does not read. */
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { importRequests } from "./support/activities.ts";
import { openPlanApi, openPlanApiWith } from "./support/plan.ts";
import { recordAll, seasonRace, seasonRun } from "./support/prediction.ts";
import { recordingUpload } from "./support/runs.ts";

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
  ["/runs", "runs", "UPDATE runs SET started_at = 9000000000000000 WHERE id = 'run-101'"],
  [
    "/runs",
    "runs",
    "UPDATE runs SET started_at = 9000000000000000, local_date = NULL WHERE id = 'run-101'",
  ],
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
        incompleteIds: ["run-101"],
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

/** The answer of a path after a statement breaks a row of a store with three runs. */
const answerAfter = Effect.fnUntraced(function* (
  path: string,
  statement: string,
  setUp = "SELECT 1",
) {
  const { call, sql } = yield* openLists;
  yield* Effect.orDie(sql.exec(setUp));
  const { body: before } = yield* call(FULL, "GET", path);
  yield* Effect.orDie(sql.exec(statement));
  const { body, status } = yield* call(FULL, "GET", path);
  expect(status, statement).toBe(200);
  return { before, body };
});

describe("a value that comes from other rows when one does not read", () => {
  for (const [statement, key] of [
    ["UPDATE cp_history SET leveret_cp_watts = 9e999 WHERE run_id = 'run-102'", "unreadableCpIds"],
    [
      "UPDATE run_best_powers SET watts = 9e999 WHERE run_id = 'run-102' AND duration_sec = 300",
      "unreadableCpIds",
    ],
    ["UPDATE runs SET load = 9e999 WHERE id = 'run-102'", "unreadableIds"],
    ["UPDATE runs SET power_source = 'bike' WHERE id = 'run-102'", "unreadableIds"],
    ["UPDATE runs SET average_power_w = 9e999 WHERE id = 'run-102'", "unreadableIds"],
    ["UPDATE runs SET load_basis = 'none' WHERE id = 'run-102'", "unreadableIds"],
  ] as const) {
    it.effect(`has a mark in the fitness: ${statement}`, () =>
      Effect.gen(function* () {
        const { before, body } = yield* answerAfter("/fitness", statement);
        expect(before).not.toHaveProperty("unreadableIds");
        expect(before).not.toHaveProperty("unreadableCpIds");
        expect(body).toMatchObject({ [key]: ["run-102"] });
      }).pipe(Effect.scoped),
    );
  }

  it.effect("has a mark at the distance of a record", () =>
    Effect.gen(function* () {
      const { before, body } = yield* answerAfter(
        "/records",
        "UPDATE best_efforts SET elapsed_seconds = 9e999 WHERE run_id = 'run-102'",
        "UPDATE best_efforts SET distance_m = 5000",
      );
      expect(before).not.toHaveProperty("unreadableIds");
      const marksOf = (document: unknown): ReadonlyArray<unknown> =>
        Arr.flatMap(Object(document).distances, ({ distanceM, unreadableIds }) =>
          unreadableIds === undefined ? [] : [{ distanceM, unreadableIds }],
        );
      expect(marksOf(before)).toEqual([]);
      expect(marksOf(body)).toEqual([{ distanceM: 5000, unreadableIds: ["run-102"] }]);
      expect(body).not.toHaveProperty("unreadableIds");
    }).pipe(Effect.scoped),
  );

  it.effect("has a mark in the records for a distance that is not in the report", () =>
    Effect.gen(function* () {
      const { body } = yield* answerAfter(
        "/records",
        "UPDATE best_efforts SET elapsed_seconds = 9e999 WHERE run_id = 'run-102'",
      );
      expect(body).toMatchObject({ unreadableIds: ["run-102"] });
    }).pipe(Effect.scoped),
  );

  it.effect("has a mark at a stretch without one of its attempts", () =>
    Effect.gen(function* () {
      const { before, body } = yield* answerAfter(
        "/stretches",
        "UPDATE stretch_attempts SET elapsed_seconds = 0 WHERE elapsed_seconds = 90 AND stretch_id = (SELECT id FROM stretches WHERE name = 'One')",
      );
      expect(before).not.toHaveProperty("incompleteIds");
      const ids = Arr.flatMap(Object(before).stretches, ({ id, name }) =>
        name === "One" ? [id] : [],
      );
      expect(ids).toHaveLength(1);
      expect(body).toMatchObject({ incompleteIds: ids });
    }).pipe(Effect.scoped),
  );

  it.effect("has a mark in the prediction for a setting of the critical power", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openLists;
      yield* call(FULL, "PATCH", "/settings", { cpMode: "manual", manualCpWatts: 300 });
      expect((yield* call(FULL, "GET", "/prediction")).body).not.toHaveProperty(
        "unreadableCpDates",
      );
      const [row] = yield* Effect.orDie(sql.exec("SELECT max(date) AS date FROM cp_settings"));
      yield* Effect.orDie(sql.exec("UPDATE cp_settings SET manual_cp_watts = 9e999"));
      expect((yield* call(FULL, "GET", "/prediction")).body).toMatchObject({
        unreadableCpDates: expect.arrayContaining([row?.["date"]]),
      });
      yield* Effect.orDie(
        sql.exec("UPDATE cp_settings SET manual_cp_watts = 300, manual_cp_source = 'bike'"),
      );
      expect((yield* call(FULL, "GET", "/prediction")).body).toMatchObject({
        unreadableCpDates: expect.arrayContaining([row?.["date"]]),
      });
    }).pipe(Effect.scoped),
  );

  it.effect("is computed again for a day of the fitness", () =>
    Effect.gen(function* () {
      for (const value of ["load", "fitness", "fatigue", "form"]) {
        const { before, body } = yield* answerAfter(
          "/fitness",
          `UPDATE fitness_daily SET ${value} = 9e999 WHERE date = (SELECT max(date) FROM fitness_daily)`,
        );
        expect(Object(before).series.length).toBeGreaterThan(2);
        expect(body).toEqual(before);
      }
    }).pipe(Effect.scoped),
  );

  for (const [table, column] of [
    ["predictions", "seconds"],
    ["race_predictions", "actual_seconds"],
  ]) {
    it.effect(`is computed again for a row of ${table}`, () =>
      Effect.gen(function* () {
        const { call, sql } = yield* openPlanApi;
        yield* recordAll(sql, [
          ...Arr.map(Arr.range(90, 100), (index) => seasonRun(index)),
          seasonRace(102, 2700),
        ]);
        yield* call(FULL, "PATCH", "/runs/run-102", { isRace: true });
        const { body: before } = yield* call(FULL, "GET", "/prediction");
        expect(yield* Effect.orDie(sql.exec(`SELECT * FROM ${table}`))).not.toEqual([]);
        yield* Effect.orDie(sql.exec(`UPDATE ${table} SET ${column} = 9e999`));
        const { body, status } = yield* call(FULL, "GET", "/prediction");
        expect(status).toBe(200);
        const { computedAt: _first, ...expected } = Object(before);
        expect(body).toMatchObject(expected);
      }).pipe(Effect.scoped),
    );
  }
});

describe("the shoes", () => {
  it.effect("show the distance of the other runs when one distance does not read", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openLists;
      yield* Effect.orDie(
        sql.exec("UPDATE runs SET shoe_id = (SELECT id FROM shoes WHERE model = 'One')"),
      );
      yield* Effect.orDie(sql.exec("UPDATE runs SET distance_m = 9e999 WHERE id = 'run-101'"));
      const { body, status } = yield* call(FULL, "GET", "/shoes");
      expect(status).toBe(200);
      expect(body).toMatchObject({
        shoes: expect.arrayContaining([
          expect.objectContaining({ model: "One", loggedKm: expect.toSatisfy((km) => km > 0) }),
        ]),
      });
    }).pipe(Effect.scoped),
  );
});

describe("the writes of a store with a value that does not read", () => {
  for (const statement of [
    "UPDATE run_best_powers SET watts = 9e999 WHERE run_id = 'run-101' AND duration_sec = 300",
    "UPDATE runs SET load = 9e999 WHERE id = 'run-101'",
    "UPDATE runs SET started_at = 9000000000000000, local_date = NULL WHERE id = 'run-101'",
  ]) {
    it.effect(`go on, and the list names the run: ${statement}`, () =>
      Effect.gen(function* () {
        const { call, sql } = yield* openPlanApiWith({ objects: new Map() });
        const startedAt = Date.parse("2026-12-18T07:00:00Z");
        const send = (method: string, path: string, body?: unknown) =>
          Effect.map(call(FULL, method, path, body), ({ status }) =>
            expect(status, `${method} ${path}`).toBe(200),
          );
        const upload = (id: string, at: number) =>
          Effect.gen(function* () {
            const body = yield* recordingUpload(id, `sr.none.${id}`, at);
            const { status } = yield* call("watch-token", "PUT", `/runs/${id}/recording`, body);
            expect(status, id).toBe(200);
          });
        yield* recordAll(
          sql,
          Arr.map([100, 101, 102], (index) => seasonRun(index)),
        );
        yield* upload("run-1", startedAt);
        yield* Effect.orDie(sql.exec(statement));

        const { body } = yield* call(FULL, "GET", "/runs");
        const { incompleteIds = [], unreadableIds = [] } = Object(body);
        expect([...incompleteIds, ...unreadableIds]).toEqual(["run-101"]);

        yield* upload("run-2", startedAt + 86_400_000);
        yield* send("POST", "/runs/run-1/trim", { startSec: 5, endSec: 55 });
        yield* send("PATCH", "/settings", { timeZone: "Europe/Amsterdam" });
        yield* send("DELETE", "/runs/run-100");
        yield* send("DELETE", "/runs/run-101");
        const { body: after } = yield* call(FULL, "GET", "/runs");
        expect(after).not.toHaveProperty("incompleteIds");
        expect(after).not.toHaveProperty("unreadableIds");
        expect(Object(after).runs).toHaveLength(3);
      }).pipe(Effect.scoped),
    );
  }
});

describe("the prediction with stored rows that do not read", () => {
  for (const statement of [
    "UPDATE predictions SET range_source = 'moon' WHERE rowid = (SELECT min(rowid) FROM predictions)",
    "UPDATE predictions SET seconds = 9e999 WHERE rowid = (SELECT min(rowid) FROM predictions)",
    "UPDATE prediction_state SET cp_source = 'moon'",
    "UPDATE runs SET race_choice = 'maybe' WHERE id = 'run-101'",
    "UPDATE runs SET started_at = 9000000000000000, local_date = NULL WHERE id = 'run-101'",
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
        yield* Effect.orDie(sql.exec("UPDATE prediction_state SET stale_from = '0001-01-01'"));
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

for (const { body, name, path } of importRequests(Date.parse("2026-12-21T07:00:00Z"))) {
  describe(`a second import of ${name}`, () => {
    for (const statement of [
      "UPDATE runs SET effort = 99",
      "UPDATE runs SET started_at = 9000000000000000, local_date = NULL",
      "UPDATE runs SET signature_64 = '{'",
    ]) {
      it.effect(`finds the stored run that does not read: ${statement}`, () =>
        Effect.gen(function* () {
          const { call, sql } = yield* openPlanApiWith({ objects: new Map() });
          const send = Effect.flatMap(body, (request) => call(FULL, "POST", path, request));
          expect((yield* send).status).toBe(200);
          const { body: list } = yield* call(FULL, "GET", "/runs");
          const runId: string = Object(list).runs[0].id;
          yield* Effect.orDie(sql.exec(statement));

          const repeat = yield* send;
          expect(repeat.status).toBe(200);
          expect(repeat.body).toMatchObject(
            path === "/imports/fit"
              ? { runId: runId, deduplicated: true }
              : { results: [{ status: "duplicate", runId }] },
          );
          expect(yield* Effect.orDie(sql.exec("SELECT id FROM runs"))).toHaveLength(1);

          expect((yield* call(FULL, "DELETE", `/runs/${runId}`)).status).toBe(200);
          expect(yield* send).toMatchObject({
            status: 200,
            body:
              path === "/imports/fit"
                ? { deduplicated: false }
                : { results: [{ status: "imported" }] },
          });
          expect((yield* call(FULL, "GET", "/fitness")).status).toBe(200);
        }).pipe(Effect.scoped),
      );
    }
  });
}

describe("a run with a day that no recording can have", () => {
  for (const [day, name] of [
    ["1990-02-01", "a FIT file"],
    ["1990-02-01", "a FIT file of a Strava export"],
    ["0050-02-01", "a GPX file of a Strava export"],
    ["9998-02-01", "a GPX file of a Strava export"],
  ] as const) {
    it.effect(`is refused: ${name} of ${day}`, () =>
      Effect.gen(function* () {
        const { call } = yield* openPlanApi;
        for (const request of importRequests(Date.parse(`${day}T07:00:00Z`))) {
          if (request.name === name) {
            const answer = yield* call(FULL, "POST", request.path, yield* request.body);
            expect(answer).toMatchObject(
              request.path === "/imports/fit"
                ? { status: 400, body: { message: expect.stringContaining("2000-01-01") } }
                : {
                    status: 200,
                    body: {
                      results: [
                        { status: "failed", reason: expect.stringContaining("2000-01-01") },
                      ],
                    },
                  },
            );
          }
        }
        expect(yield* call(FULL, "GET", "/runs")).toMatchObject({
          status: 200,
          body: { runs: [] },
        });
      }).pipe(Effect.scoped),
    );
  }

  it.effect("is refused: a watch recording", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      const body = yield* recordingUpload("run-1", "sr.none.1", Date.parse("1990-02-01T07:00:00Z"));
      const answer = yield* call("watch-token", "PUT", "/runs/run-1/recording", body);
      expect(answer).toMatchObject({
        status: 400,
        body: { message: expect.stringContaining("2000-01-01") },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("stays in the list and out of the daily series when it is stored", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApi;
      yield* recordAll(sql, [
        { ...seasonRun(100), startedAt: Date.parse("0150-02-01T07:00:00Z") },
        seasonRun(101),
      ]);
      const { body } = yield* call(FULL, "GET", "/fitness");
      expect(Object(body).series).toHaveLength(1);
      expect(Object((yield* call(FULL, "GET", "/runs")).body).runs).toHaveLength(2);
    }).pipe(Effect.scoped),
  );
});

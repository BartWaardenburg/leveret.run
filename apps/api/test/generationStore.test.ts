import { describe, expect, it } from "@effect/vitest";
import { PlanRefusedError } from "@leveret/contract/Errors";
import type { GeneratePlanResponse } from "@leveret/contract/Generation";
import type { PlanAdaptation } from "@leveret/contract/Plan";
import type { PutScheduledRunRequest, StoredScheduledRun } from "@leveret/contract/ScheduledRuns";
import { plannedTotals } from "@leveret/workouts/Totals";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { addDays } from "../src/time/localDate.ts";
import { createRoute, updateSettings } from "../src/userStore/entities.ts";
import { generatePlan, suggestForDay } from "../src/userStore/generation.ts";
import { getPlan, putPlan, readPlan } from "../src/userStore/plan.ts";
import { preparedRunIdOf } from "../src/userStore/runLink.ts";
import {
  applyScheduledRuns,
  getPlanContext,
  getPlannedForRun,
  getPreparedSource,
} from "../src/userStore/scheduledRuns.ts";
import {
  type PlanContext,
  type DeletedRunIdError,
  PlanWriteError,
  type UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "../src/userStore/schema.ts";
import {
  migrateStore,
  readSnapshot,
  recordRun,
  recordWatchRecording,
} from "../src/userStore/store.ts";
import {
  allRuns,
  dryRun,
  easyRun,
  generate,
  HALF_MARATHON,
  MONDAY,
  NOW,
  openTrainedStore,
  recordHistory,
  runsOfDay,
  setPlan,
  sizeOf,
  TODAY,
} from "./support/generation.ts";
import { clockAt } from "./support/plan.ts";
import { interruptAfter, openMemoryStore, setTimeZone } from "./support/userStore.ts";

const ROUTE = {
  name: "Loop",
  distanceM: 8000,
  elevationGainM: 10,
  shape: "loop",
  polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
} as const;

const TABLES = ["scheduled_runs", "deleted_scheduled_runs", "training_plan", "store_meta"];

const dump = (sql: UserStoreSql) =>
  Effect.forEach(TABLES, (table) => sql.exec(`SELECT * FROM ${table} ORDER BY 1`));

const put = (sql: UserStoreSql, id: string, run: PutScheduledRunRequest, nowMs = NOW) =>
  applyScheduledRuns(sql, [{ type: "put", id, run }], nowMs);

/** The request that leaves a stored run as it is, with some changes. */
const editOf = (
  run: StoredScheduledRun,
  changes: Partial<PutScheduledRunRequest>,
): PutScheduledRunRequest => ({
  date: run.date,
  source: run.source,
  status: "planned",
  baseRevision: run.revision,
  ...changes,
});

/** `written`, or the code of the refusal. */
const outcomeOf = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<string> =>
  effect.pipe(
    Effect.match({
      onSuccess: () => "written",
      onFailure: (error) => {
        if (Schema.is(PlanWriteError)(error)) {
          return error.code;
        }
        return Schema.is(PlanRefusedError)(error) ? error.reason : String(error);
      },
    }),
  );

/** The runs of the plan after today that no other rule protects. */
const openRuns = (runs: ReadonlyArray<StoredScheduledRun>): ReadonlyArray<StoredScheduledRun> =>
  Arr.filter(runs, (run) => run.origin === "plan" && run.date > TODAY);

type StoreFailure = DeletedRunIdError | PlanWriteError | UserStoreError | UserStoreMigrationError;

const at = Effect.provideService(Clock.Clock, clockAt(NOW));

const DAY_MS = 24 * 60 * 60 * 1000;

const slotsLike = (sql: UserStoreSql, start: string) =>
  sql.exec("SELECT id, plan_slot FROM scheduled_runs WHERE plan_slot LIKE ? ORDER BY id", [
    `${start}%`,
  ]);

const illness: PlanAdaptation = {
  id: "a-1",
  kind: "illness",
  startDate: "2026-12-28",
  endDate: "2027-01-03",
  capacityPct: 0,
};

/** The history of a runner whose power sources have an own critical power. */
const planOfSources = (sourceOf: (index: number) => "pod" | "watch") =>
  Effect.gen(function* () {
    const sql = yield* openMemoryStore;
    yield* updateSettings(sql, { powerSourceMode: "pod" });
    yield* Effect.forEach(Arr.range(0, 26), (index) => {
      const powerSource = sourceOf(index);
      const cpWatts = powerSource === "pod" ? 270 : 310;
      const day = addDays(MONDAY, 2 * index - 56);
      return recordRun(
        sql,
        easyRun(day, 60, {
          powerSource,
          averagePowerW: cpWatts * 0.7,
          powerW: Arr.makeBy(3600, () => cpWatts * 0.7),
          bestPowers: Arr.map([120, 300, 600, 900], (durationSec) => ({
            durationSec,
            watts: cpWatts + 15_000 / durationSec,
          })),
        }),
      );
    });
    yield* setPlan(sql, HALF_MARATHON);
    const { plan, weeks } = yield* dryRun(sql);
    return { blockWeeks: plan.blockWeeks, weeks };
  });

describe("a plan from the runs of a pod and a watch", () => {
  it.effect("is the plan of the same training with one source", () =>
    Effect.gen(function* () {
      const mixed = yield* planOfSources((index) => (index % 2 === 0 ? "pod" : "watch"));
      expect(mixed.blockWeeks).toHaveLength(16);
      expect(mixed).toEqual(yield* planOfSources(() => "pod"));
    }).pipe(at),
  );
});

describe("a dry run", () => {
  it.effect("writes nothing", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const before = yield* dump(sql);
      const { applied, plan } = yield* dryRun(sql);
      expect(applied).toBe(false);
      expect(plan.blockWeeks).toHaveLength(16);
      expect(yield* dump(sql)).toEqual(before);
    }).pipe(at),
  );

  it.effect("gives the same answer two times, and shows each run that it would add", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const first = yield* dryRun(sql);
      expect(yield* dryRun(sql)).toEqual(first);
      const runsAfter = Arr.reduce(first.weeks, 0, (sum, week) => sum + week.runsAfter);
      expect(sizeOf(first)).toEqual([runsAfter, 0, 0]);
      expect(Arr.every(first.added, (run) => run.date >= TODAY)).toBe(true);
    }).pipe(at),
  );
});

describe("an apply", () => {
  it.effect("writes the runs of its dry run, and a second dry run has no difference", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const applied = yield* generate(sql);
      const runs = yield* allRuns(sql);
      expect(new Set(Arr.map(runs, (run) => run.id))).toEqual(
        new Set(Arr.map(applied.added, (run) => run.id)),
      );
      expect(Arr.every(runs, (run) => run.origin === "plan" && run.locked === false)).toBe(true);
      expect(sizeOf(yield* dryRun(sql))).toEqual([0, 0, 0]);
      const plan = yield* getPlan(sql);
      expect(plan).toEqual(applied.plan);
      expect(plan?.generation).toEqual({
        generatedAt: NOW,
        rulesVersion: "rules-v5",
        revision: 1,
        stale: false,
      });
    }).pipe(at),
  );

  it.effect("gives one set of runs when a client sends it two times", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const { applyToken } = yield* dryRun(sql);
      yield* generatePlan(sql, applyToken, NOW);
      const before = yield* dump(sql);
      expect(yield* outcomeOf(generatePlan(sql, applyToken, NOW))).toBe("conflict");
      expect(yield* dump(sql)).toEqual(before);
    }).pipe(at),
  );

  it.effect("writes nothing when the plan already fits, also for a repeat", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const { plan } = yield* generate(sql);
      const before = yield* dump(sql);
      const preview = yield* dryRun(sql);
      expect(preview.plan).toEqual(plan);
      for (let time = 0; time < 2; time += 1) {
        const applied = yield* generatePlan(sql, preview.applyToken, NOW);
        expect([applied.applied, applied.plan]).toEqual([true, plan]);
      }
      expect(yield* dump(sql)).toEqual(before);
    }).pipe(at),
  );

  it.effect("conflicts after each change that alters the result", () =>
    Effect.gen(function* () {
      const changes: ReadonlyArray<(sql: UserStoreSql) => Effect.Effect<void, StoreFailure>> = [
        (sql) => Effect.asVoid(recordRun(sql, easyRun("2026-12-22", 90))),
        (sql) => Effect.asVoid(setPlan(sql, { ...HALF_MARATHON, date: "2027-04-18" })),
        (sql) => Effect.asVoid(setPlan(sql, HALF_MARATHON, [illness])),
        (sql) =>
          Effect.asVoid(
            put(sql, "mine", {
              date: "2026-12-26",
              source: { type: "template", templateId: "tempo", values: {} },
              status: "planned",
            }),
          ),
      ];
      for (const [index, change] of changes.entries()) {
        const sql = yield* openTrainedStore;
        const { applyToken } = yield* dryRun(sql);
        yield* change(sql);
        const before = yield* dump(sql);
        expect(yield* outcomeOf(generatePlan(sql, applyToken, NOW)), `${index}`).toBe("conflict");
        expect(yield* dump(sql)).toEqual(before);
      }
    }).pipe(at),
  );

  it.effect("conflicts when only the shown totals change", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const moment = Date.parse(`${MONDAY}T00:00:00.000Z`);
      yield* updateSettings(sql, { cpMode: "manual", manualCpWatts: 270 }, null);
      yield* setPlan(sql, { ...HALF_MARATHON, date: "2026-12-27" });
      const first = yield* dryRun(sql, moment);
      // One old run gives the speed that turns a time into a distance.
      yield* recordRun(sql, easyRun(addDays(MONDAY, -80), 10));
      const second = yield* dryRun(sql, moment);
      expect(Arr.map(second.added, (run) => [run.date, run.source])).toEqual(
        Arr.map(first.added, (run) => [run.date, run.source]),
      );
      expect(second.added[0]?.totals).not.toEqual(first.added[0]?.totals);
      expect(yield* outcomeOf(generatePlan(sql, first.applyToken, moment))).toBe("conflict");
    }).pipe(at),
  );

  it.effect("follows a change that does not alter the result", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const { added, applyToken } = yield* dryRun(sql);
      // The workouts are in percent of critical power.
      yield* updateSettings(sql, { cpMode: "manual", manualCpWatts: 271 }, null);
      expect((yield* generatePlan(sql, applyToken, NOW)).applied).toBe(true);
      expect(yield* allRuns(sql)).toHaveLength(added.length);
    }).pipe(at),
  );

  it.effect("gives one result with two applies at the same time", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const { added, applyToken } = yield* dryRun(sql);
      // The second apply lands after the first one compared its token and before it writes.
      const interrupted = interruptAfter(sql, /FROM deleted_scheduled_runs/u);
      let other = "";
      interrupted.arm(
        Effect.tap(outcomeOf(generatePlan(sql, applyToken, NOW)), (outcome) =>
          Effect.sync(() => {
            other = outcome;
          }),
        ),
      );
      const first = yield* outcomeOf(generatePlan(interrupted.sql, applyToken, NOW));
      expect([first, other]).toEqual(["conflict", "written"]);
      expect(yield* allRuns(sql)).toHaveLength(added.length);
      expect((yield* getPlan(sql))?.generation?.revision).toBe(1);
    }).pipe(at),
  );

  it.effect("takes all writes back when one fails", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const { applyToken } = yield* dryRun(sql);
      const before = yield* dump(sql);
      const broken: UserStoreSql = {
        ...sql,
        exec: (query, params) =>
          Str.includes("INSERT INTO training_plan")(query)
            ? sql.exec("SELECT broken")
            : sql.exec(query, params),
      };
      expect(Exit.isFailure(yield* Effect.exit(generatePlan(broken, applyToken, NOW)))).toBe(true);
      expect(yield* dump(sql)).toEqual(before);
    }).pipe(at),
  );
});

describe("a new generation", () => {
  it.effect("keeps the runs that the runner made, moved, skipped, did or gave a route", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      const [moved, skipped, done, edited, withRoute] = openRuns(yield* allRuns(sql));
      if (!moved || !skipped || !done || !edited || !withRoute) {
        return expect.unreachable();
      }
      yield* createRoute(sql, "route-1", ROUTE);
      yield* put(sql, withRoute.id, editOf(withRoute, { routeId: "route-1" }));
      yield* put(sql, moved.id, editOf(moved, { date: addDays(moved.date, 1) }));
      yield* put(sql, skipped.id, editOf(skipped, { status: "skipped" }));
      yield* put(
        sql,
        edited.id,
        editOf(edited, {
          source: { type: "template", templateId: "tempo", values: { minutes: 25 } },
        }),
      );
      yield* put(sql, "mine", {
        date: "2027-01-06",
        source: { type: "template", templateId: "long", values: { km: 12 } },
        status: "planned",
      });
      yield* recordWatchRecording(
        sql,
        easyRun(TODAY, 40, { preparedRunId: preparedRunIdOf(done.id, done.revision) }),
      );
      const protectedIds = [moved.id, skipped.id, edited.id, withRoute.id, "mine", done.id];
      const pick = Effect.map(allRuns(sql), (runs) =>
        Arr.filter(runs, (run) => Arr.contains(protectedIds, run.id)),
      );
      const before = yield* pick;
      expect(
        new Set(
          Arr.map(
            Arr.filter(before, (run) => run.locked === true),
            (run) => run.id,
          ),
        ),
      ).toEqual(new Set([moved.id, edited.id, withRoute.id]));
      // A shorter race changes most of the plan.
      yield* setPlan(sql, { ...HALF_MARATHON, distanceKm: 10 });
      const next = yield* generate(sql);
      expect(next.changed.length + next.removed.length).toBeGreaterThan(0);
      expect(yield* pick).toEqual(before);

      const runs = yield* allRuns(sql);
      for (const run of before) {
        expect(runsOfDay(runs, run.date), run.id).toHaveLength(1);
      }
      // No long run of the plan lies near the long run of the runner.
      const long = Arr.filter(
        runs,
        (run) => run.id !== "mine" && run.workout.family === "long" && run.status === "planned",
      );
      expect(Arr.filter(long, (run) => run.date > "2027-01-01" && run.date < "2027-01-11")).toEqual(
        [],
      );
    }).pipe(at),
  );

  it.effect("does not replace a long run that the runner made short, moved or did", () =>
    Effect.gen(function* () {
      const longSlot = "plan.1.2026-12-28.long";
      const later = NOW + 5 * 24 * 60 * 60 * 1000;
      const changes: ReadonlyArray<
        (sql: UserStoreSql, run: StoredScheduledRun) => Effect.Effect<void, StoreFailure>
      > = [
        (sql, run) =>
          Effect.asVoid(
            put(
              sql,
              run.id,
              editOf(run, {
                source: { type: "template", templateId: "easy", values: { minutes: 30 } },
              }),
            ),
          ),
        (sql, run) => Effect.asVoid(put(sql, run.id, editOf(run, { date: addDays(run.date, 1) }))),
        (sql, run) =>
          Effect.asVoid(
            recordWatchRecording(
              sql,
              easyRun("2026-12-28", 40, { preparedRunId: preparedRunIdOf(run.id, run.revision) }),
            ),
          ),
      ];
      for (const [index, change] of changes.entries()) {
        const sql = yield* openTrainedStore;
        yield* generate(sql);
        const [long] = Arr.filter(yield* allRuns(sql), (run) => run.id === longSlot);
        if (long === undefined) {
          return expect.unreachable();
        }
        yield* change(sql, long);
        const { added } = yield* generate(sql, later);
        expect(
          Arr.filter(added, (run) => Str.includes("2026-12-28.long")(run.id)),
          `${index}`,
        ).toEqual([]);
      }
    }).pipe(at),
  );

  it.effect("gives a slot no second run after a move to the week before", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      const [long] = Arr.filter(yield* allRuns(sql), (run) => run.id === "plan.1.2026-12-28.long");
      if (long === undefined) {
        return expect.unreachable();
      }
      yield* put(sql, long.id, editOf(long, { date: "2026-12-25" }));
      for (const day of [0, 3, 5, 12]) {
        yield* generate(sql, NOW + day * DAY_MS);
        expect(yield* slotsLike(sql, "2026-12-28:long"), `day ${day}`).toEqual([
          { id: long.id, plan_slot: "2026-12-28:long" },
        ]);
      }
    }).pipe(at),
  );

  it.effect("does not replace a long or a hard run that the runner did in the week before", () =>
    Effect.gen(function* () {
      for (const name of ["long", "q1"]) {
        const sql = yield* openTrainedStore;
        const { added } = yield* generate(sql);
        // The first full week with this slot.
        const [planned] = Arr.filter(
          added,
          (run) => run.date > "2026-12-28" && Str.endsWith(`.${name}`)(run.id),
        );
        const monday = Str.slice(7, 17)(planned?.id ?? "");
        const sunday = addDays(monday, -1);
        const [run] = Arr.filter(yield* allRuns(sql), (each) => each.id === planned?.id);
        if (run === undefined) {
          return expect.unreachable();
        }
        const countIn = (runs: ReadonlyArray<{ readonly plan_slot?: unknown }>) => runs.length;
        const like = `${monday}:${name === "long" ? "long" : "q"}`;
        const before = countIn(yield* slotsLike(sql, like));
        yield* recordWatchRecording(
          sql,
          easyRun(sunday, 40, { preparedRunId: preparedRunIdOf(run.id, run.revision) }),
        );
        yield* generate(sql, Date.parse(`${monday}T12:00:00.000Z`));
        expect(countIn(yield* slotsLike(sql, like)), name).toBeLessThanOrEqual(before);
        expect(yield* slotsLike(sql, like)).toContainEqual({
          id: run.id,
          plan_slot: `${monday}:${name}`,
        });
      }
    }).pipe(at),
  );

  it.effect("changes the days of two slots in one apply", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      const before = yield* allRuns(sql);
      const [first, second] = openRuns(before);
      if (!first || !second) {
        return expect.unreachable();
      }
      for (const [run, date] of [
        [first, second.date],
        [second, first.date],
      ] as const) {
        yield* put(sql, run.id, editOf(run, { date, locked: false }));
        yield* put(
          sql,
          run.id,
          editOf(run, { date, locked: false, baseRevision: run.revision + 1 }),
        );
      }
      expect(sizeOf(yield* generate(sql))).toEqual([0, 2, 0]);
      expect(Arr.map(yield* allRuns(sql), (run) => [run.id, run.date])).toEqual(
        Arr.map(before, (run) => [run.id, run.date]),
      );
    }).pipe(at),
  );

  it.effect("cannot give one slot to two runs in the store", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      const copy = sql.exec(
        `INSERT INTO scheduled_runs (id, date, source_json, workout_json, status, origin, locked,
           plan_slot, revision, created_at, updated_at, change_seq)
         SELECT 'copy', date, source_json, workout_json, status, origin, locked,
           plan_slot, revision, created_at, updated_at, change_seq
         FROM scheduled_runs WHERE plan_slot IS NOT NULL LIMIT 1`,
      );
      expect(Exit.isFailure(yield* Effect.exit(copy))).toBe(true);
    }).pipe(at),
  );

  it.effect("starts again from the real training after a change of the rules", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const first = yield* generate(sql);
      // A course of another version has another shape.
      yield* sql.exec(
        `UPDATE training_plan SET generation = json_set(generation,
           '$.rulesVersion', 'rules-v1', '$.course', json('{"normalLoad": 516.7, "weeks": []}'))`,
      );
      expect((yield* readPlan(sql))?.generation?.course).toBeUndefined();
      const next = yield* generate(sql);
      expect(next.rulesVersion).toBe("rules-v5");
      expect(next.plan.blockWeeks).toEqual(first.plan.blockWeeks);
      expect((yield* readPlan(sql))?.generation?.course).toBeDefined();
    }).pipe(at),
  );

  it.effect("keeps the weeks after a week without room", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* updateSettings(sql, { cpMode: "manual", manualCpWatts: 270 }, null);
      // An old run, and 3 weeks with a run on each day after a long rest.
      for (const day of [-180, ...Arr.range(-21, -1)]) {
        yield* recordRun(sql, easyRun(addDays(MONDAY, day), 90));
      }
      yield* setPlan(sql, HALF_MARATHON);
      const { weeks } = yield* dryRun(sql, Date.parse(`${MONDAY}T08:00:00.000Z`));
      expect(weeks[0]?.loadAfter).toBe(0);
      expect(Arr.map(weeks.slice(6, 12), (week) => week.runsAfter)).not.toContain(0);
      expect(Math.max(...Arr.map(weeks, (week) => week.loadAfter))).toBeGreaterThan(200);
    }).pipe(at),
  );

  it.effect("keeps the week of a locked run inside its budget", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      const [run] = Arr.filter(openRuns(yield* allRuns(sql)), (each) => each.date > "2026-12-28");
      if (run === undefined) {
        return expect.unreachable();
      }
      yield* put(
        sql,
        run.id,
        editOf(run, { source: { type: "template", templateId: "easy", values: { minutes: 90 } } }),
      );
      const { plan } = yield* generate(sql);
      const { cpWatts, speedMps } = (yield* getPreparedSource(sql, NOW)).context;
      for (const week of plan.blockWeeks.slice(1)) {
        const runs = Arr.filter(
          yield* allRuns(sql),
          (each) => each.date >= week.startDate && each.date < addDays(week.startDate, 7),
        );
        const load = Arr.reduce(
          runs,
          0,
          (sum, each) => sum + (plannedTotals(each.workout, cpWatts, speedMps).load ?? 0),
        );
        expect(load, week.startDate).toBeLessThanOrEqual(week.loadBudget + 0.01);
      }
    }).pipe(at),
  );

  it.effect("gives a slot that comes back a new identifier, and keeps the others", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const first = yield* generate(sql);
      const inIllness = (runs: ReadonlyArray<{ readonly date: string; readonly id: string }>) =>
        Arr.map(
          Arr.filter(runs, (run) => run.date >= illness.startDate && run.date <= illness.endDate),
          (run) => run.id,
        );
      yield* setPlan(sql, HALF_MARATHON, [illness]);
      const ill = yield* generate(sql);
      expect(Arr.map(ill.removed, (run) => run.id)).toEqual(
        expect.arrayContaining([...inIllness(first.added)]),
      );
      expect(inIllness(yield* allRuns(sql))).toEqual([]);

      yield* setPlan(sql, HALF_MARATHON);
      const back = yield* generate(sql);
      const added = inIllness(back.added);
      expect(added.length).toBe(inIllness(first.added).length);
      expect(Arr.every(added, (id) => Str.startsWith("plan.3.")(id))).toBe(true);
      const ids = Arr.map(yield* allRuns(sql), (run) => run.id);
      const last = Arr.map(first.added, (run) => run.id).at(-1);
      expect(ids).toContain(last);
    }).pipe(at),
  );

  it.effect("steps over an identifier that a client already used", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const [planned] = (yield* dryRun(sql)).added;
      yield* put(sql, planned?.id ?? "", {
        date: "2028-01-01",
        source: { type: "template", templateId: "easy", values: {} },
        status: "planned",
      });
      const { added } = yield* generate(sql);
      expect(added[0]?.id).toBe(`${planned?.id}.2`);
      expect(runsOfDay(yield* allRuns(sql), "2028-01-01")).toHaveLength(1);
    }).pipe(at),
  );

  it.effect("keeps its week numbers and deload weeks one week later", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const first = yield* generate(sql);
      const next = yield* generate(sql, NOW + 7 * 24 * 60 * 60 * 1000);
      const shapeOf = (weeks: typeof first.plan.blockWeeks) =>
        Arr.map(weeks, ({ isDeload, phase, startDate, weekNumber }) => [
          weekNumber,
          startDate,
          phase,
          isDeload,
        ]);
      expect(shapeOf(next.plan.blockWeeks)).toEqual(shapeOf(first.plan.blockWeeks));
      expect(next.weeks[0]?.weekStart).toBe("2026-12-28");
    }).pipe(at),
  );
});

describe("a run of the plan", () => {
  it.effect("goes to the watch, and its recording links to it", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      const [prepared] = (yield* getPreparedSource(sql, NOW)).runs;
      if (prepared === undefined) {
        return expect.unreachable();
      }
      expect(prepared.origin).toBe("plan");
      yield* recordWatchRecording(
        sql,
        easyRun(prepared.date, 45, {
          preparedRunId: preparedRunIdOf(prepared.id, prepared.revision),
        }),
      );
      const linked = yield* getPlannedForRun(sql, `run-${prepared.date}`, NOW);
      expect(linked?.run.id).toBe(prepared.id);
      expect(linked?.run.status).toBe("done");
    }).pipe(at),
  );

  it.effect("goes back to the plan when the runner unlocks it", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      const [run] = openRuns(yield* allRuns(sql));
      if (run === undefined) {
        return expect.unreachable();
      }
      const moved = editOf(run, { date: addDays(run.date, 1) });
      const [locked] = (yield* put(sql, run.id, moved)).runs;
      expect([locked?.locked, locked?.revision]).toEqual([true, 2]);
      const [same] = (yield* put(sql, run.id, { ...moved, baseRevision: 2 })).runs;
      expect(same?.revision).toBe(2);
      const [open] = (yield* put(sql, run.id, { ...moved, baseRevision: 2, locked: false })).runs;
      expect([open?.locked, open?.revision]).toEqual([false, 3]);
      const { changed } = yield* generate(sql);
      expect(Arr.map(changed, ({ after }) => [after.id, after.date])).toContainEqual([
        run.id,
        run.date,
      ]);
    }).pipe(at),
  );

  it.effect("has the lock of before a skip after its restore", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      const [open, other] = openRuns(yield* allRuns(sql));
      if (open === undefined || other === undefined) {
        return expect.unreachable();
      }
      const [locked] = (yield* put(sql, other.id, editOf(other, { locked: true }))).runs;
      if (locked === undefined) {
        return expect.unreachable();
      }
      for (const run of [open, locked]) {
        const [skipped] = (yield* put(sql, run.id, editOf(run, { status: "skipped" }))).runs;
        const restore = editOf(run, { status: "planned", baseRevision: run.revision + 1 });
        const [restored] = (yield* put(sql, run.id, restore)).runs;
        expect([skipped?.status, restored?.status]).toEqual(["skipped", "planned"]);
        expect(restored?.locked).toBe(run.locked);
      }
    }).pipe(at),
  );

  it.effect("has a lock only when the plan made it", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const request: PutScheduledRunRequest = {
        date: "2027-01-06",
        source: { type: "template", templateId: "easy", values: {} },
        status: "planned",
        locked: true,
      };
      const [run] = (yield* put(sql, "mine", request)).runs;
      expect([run?.origin, run?.locked]).toEqual(["user", false]);
    }).pipe(at),
  );
});

describe("the day of a generation", () => {
  it.effect("is the day in the zone of the runner, on both sides of midnight", () =>
    Effect.gen(function* () {
      // Sunday 23:30 in UTC is Monday 00:30 in Amsterdam.
      const moment = Date.parse("2026-12-27T23:30:00.000Z");
      const sql = yield* openTrainedStore;
      expect((yield* dryRun(sql, moment)).weeks[0]?.weekStart).toBe(MONDAY);
      yield* setTimeZone(sql, "Europe/Amsterdam");
      expect((yield* dryRun(sql, moment)).weeks[0]?.weekStart).toBe("2026-12-28");
      const earlier = yield* dryRun(sql, moment - 60 * 60 * 1000);
      expect(earlier.weeks[0]?.weekStart).toBe(MONDAY);
    }).pipe(at),
  );

  it.effect("follows the clock of the runner over the change to summer time", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* setTimeZone(sql, "Europe/Amsterdam");
      const firstWeekAt = (moment: string) =>
        Effect.map(dryRun(sql, Date.parse(moment)), ({ weeks }) => weeks[0]?.weekStart);
      // The clock goes from 2:00 to 3:00 on Sunday 2027-03-28, so Monday starts at 22:00 in UTC.
      expect(yield* firstWeekAt("2027-03-28T21:59:00.000Z")).toBe("2027-03-22");
      expect(yield* firstWeekAt("2027-03-28T22:01:00.000Z")).toBe("2027-03-29");
    }).pipe(at),
  );
});

describe("a refusal", () => {
  it.effect("names its reason and writes nothing", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const refusalFor = (goal: Parameters<typeof setPlan>[1]) =>
        Effect.andThen(setPlan(sql, goal), outcomeOf(dryRun(sql)));
      expect(yield* refusalFor(null)).toBe("no-goal");
      expect(yield* refusalFor({ ...HALF_MARATHON, date: "2026-12-22" })).toBe("race-in-past");
      expect(yield* refusalFor({ ...HALF_MARATHON, date: "2028-02-01" })).toBe("race-too-far");
      const empty = yield* openMemoryStore;
      expect(yield* outcomeOf(dryRun(empty))).toBe("no-goal");
      yield* setPlan(empty, HALF_MARATHON);
      expect(yield* outcomeOf(dryRun(empty))).toBe("no-cp");
      expect(yield* allRuns(empty)).toEqual([]);
    }).pipe(at),
  );

  it.effect("names a date of a stored plan that does not exist, and a new plan replaces it", () =>
    Effect.gen(function* () {
      const plans = [
        [{ ...HALF_MARATHON, date: "2027-02-29" }, []],
        [HALF_MARATHON, [{ ...illness, startDate: "2027-02-29", endDate: "2027-03-07" }]],
        [HALF_MARATHON, [{ ...illness, startDate: "2027-02-01", endDate: "2027-02-30" }]],
        [HALF_MARATHON, [{ ...illness, startDate: "2027-02-07", endDate: "2027-02-01" }]],
      ] as const;
      for (const [goal, adaptations] of plans) {
        const sql = yield* openTrainedStore;
        yield* setPlan(sql, goal, adaptations);
        expect((yield* getPlan(sql))?.goalRace?.date).toBe(goal.date);
        expect(yield* outcomeOf(dryRun(sql))).toBe("invalid-date");
        yield* setPlan(sql, HALF_MARATHON);
        expect(yield* outcomeOf(dryRun(sql))).toBe("written");
      }
    }).pipe(at),
  );

  it.effect("does not meet a new runner with a manual critical power", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* updateSettings(sql, { cpMode: "manual", manualCpWatts: 220 }, null);
      yield* setPlan(sql, HALF_MARATHON);
      const { added } = yield* generate(sql);
      expect(added.length).toBeGreaterThan(20);
      expect(Arr.every(added, (run) => run.family === "easy")).toBe(true);
    }).pipe(at),
  );
});

describe("the history before a plan", () => {
  /** Easy runs on Tuesday, Thursday, Saturday and Sunday, with a load of about 300 a week. */
  const recordWeeks = (sql: UserStoreSql, weeksBack: ReadonlyArray<number>) =>
    Effect.forEach(
      Arr.flatMap(weeksBack, (back) =>
        Arr.map([1, 3, 5, 6], (weekday) => addDays(MONDAY, weekday - 7 * back)),
      ),
      (date) => recordRun(sql, easyRun(date, 92)),
    );
  const storeWith = Effect.fnUntraced(function* (weeksBack: ReadonlyArray<number>) {
    const sql = yield* openMemoryStore;
    yield* updateSettings(sql, { cpMode: "manual", manualCpWatts: 270 }, null);
    yield* recordWeeks(sql, weeksBack);
    yield* setPlan(sql, HALF_MARATHON);
    return sql;
  });
  /** The budget and the number of run days of the first full week. */
  const nextWeekOf = Effect.fnUntraced(function* (sql: UserStoreSql) {
    const { added, plan } = yield* generate(sql);
    const nextWeek = Arr.filter(
      added,
      ({ date }) => date >= addDays(MONDAY, 7) && date < addDays(MONDAY, 14),
    );
    return { budget: plan.blockWeeks[1]?.loadBudget ?? 0, runs: nextWeek.length };
  });

  it.effect("starts at the mean load of 3 weeks, with the usual run days", () =>
    Effect.gen(function* () {
      const { budget, runs } = yield* nextWeekOf(yield* storeWith([1, 2, 3]));
      expect(budget).toBeGreaterThan(270);
      expect(budget).toBeLessThanOrEqual(320);
      expect(runs).toBe(4);
    }).pipe(at),
  );

  it.effect("starts low with 10 days of data", () =>
    Effect.gen(function* () {
      const sql = yield* storeWith([1]);
      yield* recordRun(sql, easyRun(addDays(MONDAY, -10), 92));
      const { budget } = yield* nextWeekOf(sql);
      expect(budget).toBeLessThan(120);
    }).pipe(at),
  );

  it.effect("is not short after a gap of months", () =>
    Effect.gen(function* () {
      const { budget } = yield* nextWeekOf(yield* storeWith([1, 2, 3, 30, 31]));
      expect(budget).toBeLessThan(270);
    }).pipe(at),
  );

  it.effect("gives a suggestion without a plan the mean load as its budget", () =>
    Effect.gen(function* () {
      const loadLeftOf = (sql: UserStoreSql) =>
        Effect.map(suggestForDay(sql, null, NOW), (answer) => answer?.weekLoadLeft);
      expect(yield* loadLeftOf(yield* storeWith([1, 2, 3]))).toBeGreaterThan(290);
      expect(yield* loadLeftOf(yield* storeWith([1]))).toBeLessThan(120);
    }).pipe(at),
  );
});

describe("the weeks of the difference", () => {
  /** The planned runs of a week that the runner did not skip, as the calendar shows them. */
  const calendarWeek = (
    runs: ReadonlyArray<StoredScheduledRun>,
    { cpWatts, speedMps }: PlanContext,
    weekStart: string,
  ) => {
    const totals = Arr.map(
      Arr.filter(
        runs,
        ({ date, status }) =>
          status !== "skipped" && date >= weekStart && date < addDays(weekStart, 7),
      ),
      ({ workout }) => plannedTotals(workout, cpWatts, speedMps),
    );
    return {
      load: Arr.reduce(totals, 0, (sum, { load }) => sum + (load ?? 0)),
      longKm: Math.max(0, ...Arr.map(totals, ({ distanceM }) => (distanceM ?? 0) / 1000)),
      runs: totals.length,
    };
  };

  it.effect("are the runs of the calendar before and after the apply", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      const [first] = Arr.filter(yield* allRuns(sql), ({ date }) => date > addDays(TODAY, 7));
      const { id, date } = Option.getOrThrow(Option.fromNullishOr(first));
      yield* sql.exec("UPDATE scheduled_runs SET status = 'skipped' WHERE id = ?", [id]);
      yield* setPlan(sql, { ...HALF_MARATHON, date: addDays(HALF_MARATHON.date, -14) });
      const context = yield* getPlanContext(sql, NOW);
      const before = yield* allRuns(sql);
      const { weeks } = yield* generate(sql);
      const after = yield* allRuns(sql);
      expect(Arr.some(weeks, ({ weekStart }) => weekStart <= date)).toBe(true);
      for (const week of weeks) {
        const old = calendarWeek(before, context, week.weekStart);
        const next = calendarWeek(after, context, week.weekStart);
        expect(week.loadBefore, week.weekStart).toBeCloseTo(old.load, 6);
        expect(week.loadAfter, week.weekStart).toBeCloseTo(next.load, 6);
        expect(week.longKmBefore, week.weekStart).toBeCloseTo(old.longKm, 6);
        expect(week.longKmAfter, week.weekStart).toBeCloseTo(next.longKm, 6);
        expect([week.runsBefore, week.runsAfter], week.weekStart).toEqual([old.runs, next.runs]);
        expect(week.kept, week.weekStart).toBeLessThanOrEqual(week.runsAfter);
      }
    }).pipe(at),
  );
});

describe("the race week in the difference", () => {
  const raceWeekOf = ({ weeks }: GeneratePlanResponse) =>
    Option.getOrThrow(Arr.findFirst(weeks, ({ phase }) => phase === "race"));

  it.effect("shows the load of the runs that exist", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const first = raceWeekOf(yield* generate(sql));
      const runs = Arr.filter(yield* allRuns(sql), ({ date }) => date >= first.weekStart);
      const { cpWatts, speedMps } = yield* getPlanContext(sql, NOW);
      const load = Arr.reduce(
        runs,
        0,
        (sum, { workout }) => sum + (plannedTotals(workout, cpWatts, speedMps).load ?? 0),
      );
      expect(load).toBeGreaterThan(0);
      expect(first).toMatchObject({ loadBefore: 0, runsAfter: runs.length });
      expect(first.loadAfter).toBeCloseTo(load, 6);
      expect(raceWeekOf(yield* dryRun(sql)).loadBefore).toBeCloseTo(load, 6);
    }).pipe(at),
  );

  it.effect("does not count a run that the runner skipped", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const first = raceWeekOf(yield* generate(sql));
      const { cpWatts, speedMps } = yield* getPlanContext(sql, NOW);
      const [skipped] = Arr.filter(yield* allRuns(sql), ({ date }) => date >= first.weekStart);
      const { id, workout } = Option.getOrThrow(Option.fromNullishOr(skipped));
      const load = plannedTotals(workout, cpWatts, speedMps).load ?? 0;
      expect(load).toBeGreaterThan(0);
      yield* sql.exec("UPDATE scheduled_runs SET status = 'skipped' WHERE id = ?", [id]);
      const week = raceWeekOf(yield* dryRun(sql));
      expect(week.loadBefore).toBeCloseTo(first.loadAfter - load, 6);
      expect(week.loadAfter).toBeCloseTo(first.loadAfter - load, 6);
    }).pipe(at),
  );

  it.effect("shows no load without a run", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* setPlan(sql, { ...HALF_MARATHON, date: addDays(TODAY, 1) });
      const week = raceWeekOf(yield* dryRun(sql));
      expect(week).toMatchObject({ runsBefore: 0, runsAfter: 0, loadBefore: 0, loadAfter: 0 });
    }).pipe(at),
  );
});

describe("a stale plan", () => {
  const staleOf = (sql: UserStoreSql, nowMs = NOW) =>
    Effect.map(
      Effect.provideService(getPlan(sql), Clock.Clock, clockAt(nowMs)),
      (plan) => plan?.generation?.stale,
    );

  it.effect("follows a change of the race or of an adaptation, and not a new name", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      expect(yield* staleOf(sql)).toBe(false);
      yield* setPlan(sql, { ...HALF_MARATHON, name: "Other" });
      expect(yield* staleOf(sql)).toBe(false);
      yield* setPlan(sql, HALF_MARATHON, [illness]);
      expect(yield* staleOf(sql)).toBe(true);
      yield* setPlan(sql, { ...HALF_MARATHON, distanceKm: 10 });
      expect(yield* staleOf(sql)).toBe(true);
      yield* generate(sql);
      expect(yield* staleOf(sql)).toBe(false);
    }).pipe(at),
  );

  it.effect("does not follow the target time, which changes no generated run", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      yield* setPlan(sql, { ...HALF_MARATHON, targetMinSec: 4500, targetMaxSec: 4800 });
      const plan = yield* getPlan(sql);
      yield* putPlan(
        sql,
        { goalRace: plan?.goalRace ?? null, blockWeeks: plan?.blockWeeks ?? [], adaptations: [] },
        NOW,
      );
      expect(yield* staleOf(sql)).toBe(false);
      const next = yield* dryRun(sql);
      expect(sizeOf(next)).toEqual([0, 0, 0]);
      const kept = yield* openTrainedStore;
      yield* generate(kept);
      expect(next.plan.blockWeeks).toEqual((yield* dryRun(kept)).plan.blockWeeks);
    }).pipe(at),
  );

  it.effect("follows a full week that ends far below its budget", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      const secondMonday = Date.parse("2027-01-04T12:00:00.000Z");
      expect(yield* staleOf(sql, secondMonday - 24 * 60 * 60 * 1000)).toBe(false);
      expect(yield* staleOf(sql, secondMonday)).toBe(true);
    }).pipe(at),
  );

  it.effect("does not follow the week that the generation starts in", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql);
      expect(yield* staleOf(sql, Date.parse("2026-12-28T12:00:00.000Z"))).toBe(false);
    }).pipe(at),
  );

  it.effect("judges the first week of a generation on a Monday", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* generate(sql, Date.parse("2026-12-21T12:00:00.000Z"));
      expect(yield* staleOf(sql, Date.parse("2026-12-27T12:00:00.000Z"))).toBe(false);
      expect(yield* staleOf(sql, Date.parse("2026-12-28T12:00:00.000Z"))).toBe(true);
    }).pipe(at),
  );

  it.effect("judges a week below 60 and above 130 percent of its load", () =>
    Effect.gen(function* () {
      const staleAt = (share: number) =>
        Effect.gen(function* () {
          const sql = yield* openTrainedStore;
          yield* generate(sql);
          const { blockWeeks } = (yield* getPlan(sql)) ?? { blockWeeks: [] };
          const budget = blockWeeks[1]?.loadBudget ?? 0;
          yield* sql.exec(
            "INSERT OR REPLACE INTO fitness_daily (date, load, fitness, fatigue, form, change_seq) VALUES (?, ?, 0, 0, 0, 1)",
            ["2026-12-30", budget * share],
          );
          return yield* staleOf(sql, Date.parse("2027-01-04T12:00:00.000Z"));
        });
      expect(yield* Effect.forEach([0.59, 0.61, 1.29, 1.31], staleAt)).toEqual([
        true,
        false,
        false,
        true,
      ]);
    }).pipe(at),
  );
});

describe("a write of the whole plan (issue 53)", () => {
  const write = (sql: UserStoreSql, name: string, baseRevision?: number) =>
    putPlan(
      sql,
      {
        goalRace: { ...HALF_MARATHON, name },
        blockWeeks: [],
        adaptations: [],
        ...(baseRevision === undefined ? {} : { baseRevision }),
      },
      NOW,
    );

  it.effect("conflicts with an old revision, and replaces the plan without one", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      expect(yield* outcomeOf(write(sql, "A", 1))).toBe("conflict");
      expect((yield* write(sql, "A")).revision).toBe(1);
      expect((yield* write(sql, "B", 1)).revision).toBe(2);
      expect(yield* outcomeOf(write(sql, "C", 1))).toBe("conflict");
      expect((yield* getPlan(sql))?.goalRace?.name).toBe("B");
      expect((yield* write(sql, "D")).revision).toBe(3);
    }).pipe(at),
  );

  it.effect("writes nothing for a repeat of a write that landed", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* write(sql, "A");
      const landed = yield* write(sql, "B", 1);
      const { changeSeq } = yield* readSnapshot(sql);
      expect(yield* write(sql, "B", 1)).toEqual(landed);
      expect((yield* readSnapshot(sql)).changeSeq).toBe(changeSeq);
    }).pipe(at),
  );

  it.effect("keeps the generation, and conflicts after one", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const { plan } = yield* generate(sql);
      expect(yield* outcomeOf(write(sql, "A", 1))).toBe("conflict");
      expect((yield* write(sql, "A", plan.revision)).generation).toEqual(plan.generation);
    }).pipe(at),
  );
});

describe("a store from before the generation", () => {
  it.effect("keeps its runs as runs of the runner and its plan at revision 1", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* migrateStore(sql, 11);
      yield* sql.exec(
        `INSERT INTO training_plan (id, goal_race, updated_at, change_seq) VALUES (1, NULL, 5, 1)`,
      );
      yield* sql.exec(
        `INSERT INTO scheduled_runs (id, date, source_json, workout_json, status, revision,
           created_at, updated_at, change_seq)
         VALUES ('old', '2027-01-06', '{"type":"template","templateId":"easy","values":{}}',
           '{"version":1,"id":"easy","name":"Easy","family":"easy","elements":[{"type":"step","kind":"work","name":"Easy","end":{"type":"seconds","seconds":2700},"target":{"type":"none"}}]}',
           'planned', 1, 1, 1, 1)`,
      );
      const [run] = yield* allRuns(sql);
      expect([run?.id, run?.origin, run?.locked]).toEqual(["old", "user", false]);
      const plan = yield* getPlan(sql);
      expect(plan?.revision).toBe(1);
      expect(plan).not.toHaveProperty("generation");
    }).pipe(at),
  );
});

describe("a plan of 40 weeks", () => {
  it.effect("writes one row for each run, one plan and one change number", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordHistory(sql);
      yield* setPlan(sql, { ...HALF_MARATHON, date: "2027-09-26", distanceKm: 42.195 });
      const { applyToken } = yield* dryRun(sql);
      const writes: Array<string> = [];
      const counted: UserStoreSql = {
        ...sql,
        exec: (query, params) => {
          if (/^\s*(INSERT|UPDATE|DELETE)/u.test(query)) {
            writes.push(query);
          }
          return sql.exec(query, params);
        },
      };
      const { added, plan } = yield* generatePlan(counted, applyToken, NOW);
      expect(plan.blockWeeks).toHaveLength(40);
      expect(writes).toHaveLength(added.length + 2);
    }).pipe(at),
  );
});

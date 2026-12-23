/** The plan and the suggestion of a day with a scheduled run that does not read. */
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { suggestForDay } from "../src/userStore/generation.ts";
import { applyScheduledRuns } from "../src/userStore/scheduledRuns.ts";
import { dryRun, generate, NOW, openTrainedStore, TODAY } from "./support/generation.ts";
import { runRequest } from "./support/plan.ts";

const SATURDAY = "2026-12-26";
const SUNDAY = "2026-12-27";
const BROKEN = "UPDATE scheduled_runs SET workout_json = '{' WHERE id = 'mine'";

/** A trained runner with a run of their own on a day, and a statement that breaks it. */
const openWith = Effect.fnUntraced(function* (date: string, ...statements: ReadonlyArray<string>) {
  const sql = yield* openTrainedStore;
  const run = runRequest(date, null, {
    source: { type: "template", templateId: "easy", values: { minutes: 30 } },
  });
  yield* Effect.orDie(applyScheduledRuns(sql, [{ type: "put", id: "mine", run }], NOW));
  for (const statement of statements) {
    yield* Effect.orDie(sql.exec(statement));
  }
  return sql;
});

describe("a scheduled run that does not read", () => {
  for (const date of [TODAY, SATURDAY, SUNDAY]) {
    it.effect(`keeps its day in the plan: ${date}`, () =>
      Effect.gen(function* () {
        const sql = yield* openWith(date, BROKEN);
        const preview = yield* dryRun(sql);
        expect(Arr.filter(preview.added, (run) => run.date === date)).toEqual([]);
        expect(preview.unreadableIds).toEqual(["mine"]);
        expect(preview.weeks[0]).toMatchObject({ kept: 1 });
        const applied = yield* generate(sql);
        expect(applied.unreadableIds).toEqual(["mine"]);
        const rows = yield* sql.exec("SELECT id FROM scheduled_runs WHERE date = ?", [date]);
        expect(rows).toEqual([{ id: "mine" }]);
      }).pipe(Effect.scoped),
    );
  }

  it.effect("leaves its week room for a run of any load", () =>
    Effect.gen(function* () {
      const loadOf = (runs: ReadonlyArray<{ date: string; totals: { load?: number } }>): number =>
        Arr.reduce(
          Arr.filter(runs, (run) => run.date <= SUNDAY),
          0,
          (sum, run) => sum + (run.totals.load ?? 0),
        );
      const free = yield* dryRun(yield* openTrainedStore);
      const limited = yield* dryRun(yield* openWith("2026-12-25", BROKEN));
      const [week] = free.plan.blockWeeks;
      expect(loadOf(limited.added)).toBeLessThanOrEqual((week?.loadBudget ?? 0) / 2);
      expect(loadOf(limited.added)).toBeLessThan(loadOf(free.added));
    }).pipe(Effect.scoped),
  );

  it.effect("gives no workout on its day and no load left in its week", () =>
    Effect.gen(function* () {
      const sql = yield* openWith(TODAY, BROKEN);
      const today = yield* suggestForDay(sql, null, NOW);
      expect(today).toMatchObject({ candidates: [], unreadableIds: ["mine"] });
      expect(today).not.toHaveProperty("weekLoadLeft");
    }).pipe(Effect.scoped),
  );

  it.effect("gives at most an easy day next to it", () =>
    Effect.gen(function* () {
      const sql = yield* openWith("2026-12-24", BROKEN);
      const today = yield* suggestForDay(sql, null, NOW);
      const families = Arr.map(today?.candidates ?? [], ({ workout }) => workout.family);
      expect(Arr.filter(families, (family) => family !== "easy")).toEqual([]);
      const next = yield* suggestForDay(sql, "2026-12-25", NOW);
      expect(Arr.map(next?.candidates ?? [], ({ rule }) => rule)).not.toContain("T5");
      expect(next).not.toHaveProperty("form");
    }).pipe(Effect.scoped),
  );

  it.effect("limits nothing when the runner skipped it", () =>
    Effect.gen(function* () {
      const sql = yield* openWith(
        TODAY,
        "UPDATE scheduled_runs SET status = 'skipped', workout_json = '{' WHERE id = 'mine'",
      );
      const today = yield* suggestForDay(sql, null, NOW);
      expect(today?.candidates.length).toBeGreaterThan(0);
      expect(today).toMatchObject({
        weekLoadLeft: expect.any(Number),
        unreadableIds: ["mine"],
      });
    }).pipe(Effect.scoped),
  );

  for (const date of ["soon", "", "2026-13-40", "zzz"]) {
    it.effect(`has a name in each answer without a day: "${date}"`, () =>
      Effect.gen(function* () {
        const sql = yield* openWith(
          SATURDAY,
          `UPDATE scheduled_runs SET date = '${date}' WHERE id = 'mine'`,
        );
        expect((yield* dryRun(sql)).unreadableIds).toEqual(["mine"]);
        expect(yield* suggestForDay(sql, null, NOW)).toMatchObject({ unreadableIds: ["mine"] });
      }).pipe(Effect.scoped),
    );
  }

  it.effect("stays with its slot when it is a run of the plan", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      const first = yield* generate(sql);
      const [run] = first.added;
      const { date = "", id = "" } = run ?? {};
      yield* sql.exec("UPDATE scheduled_runs SET workout_json = '{' WHERE id = ?", [id]);
      const again = yield* generate(sql);
      expect(again.unreadableIds).toEqual([id]);
      expect(yield* sql.exec("SELECT id FROM scheduled_runs WHERE date = ?", [date])).toEqual([
        { id },
      ]);
      const [added, changed, removed] = [again.added, again.changed, again.removed];
      expect(Arr.map([...added, ...removed], (each) => each.date)).not.toContain(date);
      expect(Arr.map(changed, ({ after }) => after.date)).not.toContain(date);
      const third = yield* dryRun(sql);
      expect([third.added, third.changed, third.removed]).toEqual([[], [], []]);
    }).pipe(Effect.scoped),
  );

  it.effect("is absent from the answers of a healthy store", () =>
    Effect.gen(function* () {
      const sql = yield* openWith(SATURDAY);
      expect(yield* dryRun(sql)).not.toHaveProperty("unreadableIds");
      expect(yield* suggestForDay(sql, null, NOW)).not.toHaveProperty("unreadableIds");
    }).pipe(Effect.scoped),
  );
});

describe("a recorded run that does not read", () => {
  it.effect("keeps its day and has a name in each answer", () =>
    Effect.gen(function* () {
      const sql = yield* openTrainedStore;
      yield* sql.exec(
        `UPDATE runs SET local_date = '${TODAY}', load = 9e999 WHERE id = 'run-2026-12-20'`,
      );
      const today = yield* suggestForDay(sql, null, NOW);
      expect(today).toMatchObject({ candidates: [], unreadableIds: ["run-2026-12-20"] });
      const preview = yield* dryRun(sql);
      expect(preview.unreadableIds).toEqual(["run-2026-12-20"]);
      expect(Arr.filter(preview.added, ({ date }) => date === TODAY)).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

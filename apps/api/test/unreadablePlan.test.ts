/** The plan generation and the fitness history with a stored row that does not read. */
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HALF_MARATHON, NOW, recordHistory, setPlan } from "./support/generation.ts";
import { openPlanApiAt, runRequest } from "./support/plan.ts";

const FULL = "full-token";

const LAST_FIT = "(SELECT max(rowid) FROM cp_history)";

describe("the plan and the fitness history with stored rows that do not read", () => {
  for (const statement of [
    `UPDATE cp_history SET leveret_cp_watts = 9e999 WHERE rowid = ${LAST_FIT}`,
    `UPDATE cp_history SET w_prime_joules = 9e999 WHERE rowid = ${LAST_FIT}`,
    "UPDATE fitness_daily SET load = 9e999 WHERE date = '2026-12-01'",
    "UPDATE fitness_daily SET fitness = 9e999 WHERE date = '2026-12-01'",
    "UPDATE runs SET distance_m = 9e999 WHERE id = 'run-2026-12-19'",
    "UPDATE runs SET family = 'moon' WHERE id = 'run-2026-12-19'",
    "UPDATE runs SET started_at = 9000000000000000, local_date = NULL WHERE id = 'run-2026-12-19'",
    "UPDATE scheduled_runs SET workout_json = '{' WHERE id = 'done'",
    "UPDATE scheduled_runs SET source_json = '{' WHERE id = 'done'",
    "UPDATE run_step_results SET in_target_pct = 9e999",
  ]) {
    it.effect(`answer from the other rows: ${statement}`, () =>
      Effect.gen(function* () {
        const { call, sql } = yield* openPlanApiAt(NOW);
        yield* Effect.orDie(recordHistory(sql));
        yield* Effect.orDie(setPlan(sql, HALF_MARATHON));
        const done = yield* call(FULL, "PUT", "/scheduled-runs/done", {
          ...runRequest("2026-12-19", null),
          source: { type: "template", templateId: "easy", values: {} },
          link: { type: "run", runId: "run-2026-12-19" },
        });
        expect(done).toMatchObject({ status: 200 });
        yield* Effect.orDie(
          sql.exec("UPDATE scheduled_runs SET plan_slot = '2026-12-14/5' WHERE id = 'done'"),
        );
        yield* Effect.orDie(sql.exec(statement));

        const { body: report, status } = yield* call(FULL, "GET", "/fitness");
        expect(status).toBe(200);
        expect(report).toMatchObject({
          latestCpWatts: expect.any(Number),
          latestWPrimeJoules: expect.any(Number),
        });
        const preview = yield* call(FULL, "POST", "/plan/generate", {});
        expect(preview).toMatchObject({ status: 200, body: { added: expect.any(Array) } });
        const applied = yield* call(FULL, "POST", "/plan/generate", {
          applyToken: Object(preview.body).applyToken,
        });
        expect(applied.status).toBe(200);
        expect((yield* call(FULL, "POST", "/workouts/today", {})).status).toBe(200);
        expect((yield* call(FULL, "GET", "/plan")).status).toBe(200);
      }).pipe(Effect.scoped),
    );
  }
});

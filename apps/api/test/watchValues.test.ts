import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { addDays } from "../src/time/localDate.ts";
import { recordRun } from "../src/userStore/store.ts";
import { openPlanApi, repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { runInput } from "./support/runs.ts";

const FULL = "full-token";
const WATCH = "watch-token";

const openScheduledApi = Effect.gen(function* () {
  const api = yield* openPlanApi;
  const { body } = yield* api.call(FULL, "GET", "/scheduled-runs?from=2026-01-01&to=2026-01-01");
  const today =
    typeof body === "object" && body !== null && "today" in body ? String(body.today) : "";
  yield* api.call(FULL, "PUT", "/workouts/w-1", workoutRequest(repeatWorkout("w-1", 1), null));
  const scheduled = yield* api.call(FULL, "PUT", "/scheduled-runs/s", runRequest(today, null));
  expect(scheduled.status).toBe(200);
  return api;
});

describe("the manual critical power", () => {
  it.effect("is a value from 50 to 1 000 W, or none", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      for (const [manualCpWatts, status] of [
        [1e20, 400],
        [1000.5, 400],
        [49, 400],
        [50, 200],
        [1000, 200],
        [null, 200],
      ]) {
        const reply = yield* call(FULL, "PATCH", "/settings", { manualCpWatts });
        expect(reply.status, String(manualCpWatts)).toBe(status);
      }
      expect((yield* call(FULL, "PATCH", "/settings", { manualCpWatts: 1e20 })).body).toMatchObject(
        {
          message: "Manual critical power must be from 50 to 1000 watts.",
        },
      );
    }).pipe(Effect.scoped),
  );

  it.effect("gives no target from a stored value outside the range", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openScheduledApi;
      yield* call(FULL, "PATCH", "/settings", { cpMode: "manual", manualCpWatts: 300 });
      yield* sql.exec("UPDATE user_settings SET manual_cp_watts = 1e20");
      const unknown = yield* call(WATCH, "GET", "/prepared-runs");
      expect(unknown.body).toMatchObject({
        runs: [{ scheduledRunId: "s", powerTargetsOff: true }],
      });
      expect(unknown.body).not.toHaveProperty("cpWatts");
      yield* recordRun(sql, runInput("run-1", "2026-12-01T08:00:00Z"));
      expect((yield* call(WATCH, "GET", "/prepared-runs")).body).toMatchObject({
        cpWatts: 270,
        runs: [{ scheduledRunId: "s" }],
      });
    }).pipe(Effect.scoped),
  );
});

describe("the source of the critical power behind the targets", () => {
  it.effect("goes with the targets, for a manual and for a fitted value", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openScheduledApi;
      const read = Effect.map(call(WATCH, "GET", "/prepared-runs"), (reply) => reply.body);
      yield* call(FULL, "PATCH", "/settings", { cpMode: "manual", manualCpWatts: 300 });
      const unknown = yield* read;
      expect(unknown).toMatchObject({ cpWatts: 300 });
      expect(unknown).not.toHaveProperty("cpSource");
      yield* call(FULL, "PATCH", "/settings", { manualCpSource: "watch" });
      expect(yield* read).toMatchObject({ cpWatts: 300, cpSource: "watch" });

      yield* recordRun(sql, runInput("run-1", "2026-12-01T08:00:00Z", { powerSource: "pod" }));
      expect(yield* read).toMatchObject({ cpWatts: 300, cpSource: "watch" });
      yield* call(FULL, "PATCH", "/settings", { cpMode: "auto" });
      expect(yield* read).toMatchObject({ cpWatts: 270, cpSource: "pod" });
      // A manual value that gives no targets does not give its source either.
      yield* call(FULL, "PATCH", "/settings", { cpMode: "manual" });
      yield* sql.exec("UPDATE user_settings SET manual_cp_watts = 1e20");
      expect(yield* read).toMatchObject({ cpWatts: 270, cpSource: "pod" });
    }).pipe(Effect.scoped),
  );

  it.effect("is absent without a critical power, and in the closed document of version 1", () =>
    Effect.gen(function* () {
      const { call } = yield* openScheduledApi;
      yield* call(FULL, "PATCH", "/settings", { powerSourceMode: "watch" });
      expect((yield* call(WATCH, "GET", "/prepared-runs")).body).not.toHaveProperty("cpSource");
      yield* call(FULL, "PATCH", "/settings", {
        cpMode: "manual",
        manualCpWatts: 300,
        manualCpSource: "pod",
      });
      expect((yield* call(WATCH, "GET", "/runs/next")).body).toEqual({
        version: 1,
        runs: [expect.not.objectContaining({ cpSource: "pod" })],
      });
    }).pipe(Effect.scoped),
  );
});

describe("the account values for the watch", () => {
  it.effect("give the distance unit and the power display with their number", () =>
    Effect.gen(function* () {
      const { call } = yield* openPlanApi;
      const read = Effect.map(call(WATCH, "GET", "/prepared-runs"), (reply) => reply.body);
      expect(yield* read).toMatchObject({
        display: { changeSeq: 0, distanceUnit: "km", powerDisplay: "watts" },
      });
      yield* call(FULL, "PATCH", "/settings", { distanceUnit: "mi", powerDisplay: "percent_cp" });
      const settings = yield* call(FULL, "GET", "/settings");
      expect(settings.body).toMatchObject({ settings: { changeSeq: expect.any(Number) } });
      expect(yield* read).toMatchObject({
        display: { changeSeq: 1, distanceUnit: "mi", powerDisplay: "percent_cp" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("give the goal time of a half marathon of today or later, and no other goal", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApi;
      const listed = yield* call(FULL, "GET", "/scheduled-runs?from=2026-01-01&to=2026-01-01");
      const today = String(Object(listed.body).today);
      const goalOf = (date: string, distanceKm: number) =>
        Effect.gen(function* () {
          const goalRace = {
            name: "Goal",
            date,
            distanceKm,
            targetMinSec: 5820,
            targetMaxSec: 5941,
          };
          const saved = yield* call(FULL, "PUT", "/plan", {
            goalRace,
            blockWeeks: [],
            adaptations: [],
          });
          expect(saved.status).toBe(200);
          return Object((yield* call(WATCH, "GET", "/prepared-runs")).body).halfMarathonGoalSec;
        });
      expect(
        Object((yield* call(WATCH, "GET", "/prepared-runs")).body).halfMarathonGoalSec,
      ).toBeUndefined();
      expect(yield* goalOf(addDays(today, 30), 21.0975)).toBe(5881);
      expect(yield* goalOf(today, 21.1)).toBe(5881);
      expect(yield* goalOf(addDays(today, -1), 21.0975)).toBeUndefined();
      expect(yield* goalOf(addDays(today, 30), 20)).toBeUndefined();
      expect(yield* goalOf(addDays(today, 30), 42.195)).toBeUndefined();
      // A damaged plan takes only the goal away, never the runs of the watch.
      yield* sql.exec("UPDATE training_plan SET goal_race = '{}'");
      const damaged = yield* call(WATCH, "GET", "/prepared-runs");
      expect(damaged.status).toBe(200);
      expect(damaged.body).not.toHaveProperty("halfMarathonGoalSec");
    }).pipe(Effect.scoped),
  );
});

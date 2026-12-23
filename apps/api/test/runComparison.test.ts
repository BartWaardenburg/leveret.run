/** `GET /runs/:runId/comparison`: the equal sessions, the last run and the usual runs of a run. */
import { RunComparisonDocument, type RunStepResult } from "@leveret/contract/Runs";
import { encodeSampleColumns } from "@leveret/ingest/ColumnCodec";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { RecordRunInput, UserStoreSql } from "../src/userStore/schema.ts";
import { recordRun } from "../src/userStore/store.ts";
import { openPlanApiWith, repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { runInput } from "./support/runs.ts";

/** One work step of 4 minutes that the watch recorded, at the place of `repeatWorkout`. */
const rep = (index: number, overrides: Partial<RunStepResult> = {}): RunStepResult => ({
  stepIndex: index * 2,
  name: `Rep ${index + 1}`,
  kind: "work",
  startedAtSec: index * 360,
  endedAtSec: index * 360 + 240,
  actualDurationSec: 240,
  actualDistanceM: 1000,
  averagePowerW: 280,
  averageHeartRateBpm: 160,
  averageSpeedMps: 4.2,
  plannedDurationSec: 240,
  plannedDistanceM: null,
  plannedMinPowerW: 270,
  plannedMaxPowerW: 290,
  inTargetPct: 80,
  ...overrides,
});

const reps = (
  count: number,
  overrides: Partial<RunStepResult> = {},
): ReadonlyArray<RunStepResult> => Arr.makeBy(count, (index) => rep(index, overrides));

const day = (value: number): string => `2026-11-${Str.padStart(2, "0")(String(value))}T07:00:00Z`;

const record = (
  sql: UserStoreSql,
  id: string,
  startedAt: string,
  overrides: Partial<RecordRunInput>,
) => recordRun(sql, runInput(id, startedAt, { family: "reps", powerSource: "pod", ...overrides }));

const open = Effect.fnUntraced(function* (objects?: Map<string, Uint8Array>) {
  const api = yield* openPlanApiWith(objects === undefined ? {} : { objects });
  const compare = (runId: string) =>
    Effect.gen(function* () {
      const reply = yield* api.call("full-token", "GET", `/runs/${runId}/comparison`);
      expect(reply.status).toBe(200);
      return yield* Effect.orDie(Schema.decodeUnknownEffect(RunComparisonDocument)(reply.body));
    });
  return { ...api, compare };
});

const sessionIds = ({ sessions }: RunComparisonDocument): ReadonlyArray<string> =>
  Arr.map(sessions, ({ runId }) => runId);

describe("the comparison of a run", () => {
  it.effect("finds the newest equal sessions behind other runs, with another target", () =>
    Effect.gen(function* () {
      const { compare, sql } = yield* open();
      yield* record(sql, "e-1", day(1), { stepResults: reps(5) });
      yield* record(sql, "e-2", day(3), { stepResults: reps(5) });
      yield* record(sql, "e-3", day(5), {
        stepResults: reps(5, { plannedMinPowerW: 300, plannedMaxPowerW: 310 }),
      });
      yield* record(sql, "e-4", day(7), { stepResults: reps(5), family: "steady_hard" });
      yield* record(sql, "short", day(8), { stepResults: reps(4) });
      yield* record(sql, "longer", day(9), { stepResults: reps(5, { plannedDurationSec: 300 }) });
      yield* record(sql, "watch", day(10), { stepResults: reps(5), powerSource: "watch" });
      yield* record(sql, "now", day(11), { stepResults: reps(5) });
      yield* record(sql, "later", day(12), { stepResults: reps(5) });

      const answer = yield* compare("now");
      expect(sessionIds(answer)).toEqual(["e-4", "e-3", "e-2"]);
      expect(answer.sessions[0]?.plannedStepIndexes).toEqual([0, 2, 4, 6, 8]);
      expect(answer.sessions[1]?.steps[0]?.plannedMinPowerW).toBe(300);
      expect(answer.last?.runId).toBe("longer");
      expect(answer.last?.work).toEqual({
        durationSec: 1200,
        distanceM: 5000,
        averagePowerW: 280,
        averageHeartRateBpm: 160,
      });
    }),
  );

  it.effect("reads the plan of a run that stopped early, on each side", () =>
    Effect.gen(function* () {
      const { call, compare, sql } = yield* open();
      yield* call(
        "full-token",
        "PUT",
        "/workouts/w-1",
        workoutRequest(repeatWorkout("w-1", 5), null),
      );
      const link = (id: string, date: string, runId: string) =>
        call("full-token", "PUT", `/scheduled-runs/${id}`, {
          ...runRequest(date, null, { link: { type: "run", runId } }),
        });
      yield* record(sql, "stopped", day(2), { stepResults: reps(3) });
      expect((yield* link("s-1", "2026-11-02", "stopped")).status).toBe(200);
      // Three planned reps, so this run is not equal to a run that stopped after three of five.
      yield* record(sql, "three", day(3), { stepResults: reps(3) });
      yield* record(sql, "full", day(4), { stepResults: reps(5) });
      yield* record(sql, "now", day(6), { stepResults: reps(3) });
      yield* link("s-2", "2026-11-06", "now");

      expect(sessionIds(yield* compare("now"))).toEqual(["full", "stopped"]);
      const full = yield* compare("full");
      expect(sessionIds(full)).toEqual(["stopped"]);
      expect(full.sessions[0]?.plannedStepIndexes).toHaveLength(5);
      expect(full.sessions[0]?.steps).toHaveLength(3);
      expect(sessionIds(yield* compare("three"))).toEqual([]);
    }),
  );

  it.effect("keeps the reps inside the trim and gives a cut rep no averages", () =>
    Effect.gen(function* () {
      const { compare, sql } = yield* open();
      yield* record(sql, "trimmed", day(2), { stepResults: reps(3) });
      yield* sql.exec("UPDATE runs SET trim_start_sec = 0, trim_end_sec = 500 WHERE id = ?", [
        "trimmed",
      ]);
      yield* record(sql, "now", day(4), { stepResults: reps(3) });

      const { last, sessions } = yield* compare("now");
      expect(sessions[0]?.steps).toHaveLength(2);
      expect(sessions[0]?.steps[0]?.averagePowerW).toBe(280);
      expect(sessions[0]?.steps[1]).toMatchObject({
        actualDurationSec: 140,
        averagePowerW: null,
        averageHeartRateBpm: null,
        inTargetPct: null,
      });
      // The cut rep has no distance, so its time does not count for the pace.
      expect(last?.work).toStrictEqual({
        durationSec: 240,
        distanceM: 1000,
        averagePowerW: 280,
        averageHeartRateBpm: 160,
      });
    }),
  );

  it.effect("compares races of one distance only, also with the same work steps", () =>
    Effect.gen(function* () {
      const { call, compare, sql } = yield* open();
      yield* record(sql, "half", day(1), { stepResults: reps(3), distanceM: 21_097 });
      yield* record(sql, "ten", day(2), { stepResults: reps(3), distanceM: 10_100 });
      yield* record(sql, "far", day(3), { stepResults: reps(3), distanceM: 10_400 });
      yield* record(sql, "now", day(4), { stepResults: reps(3), distanceM: 10_000 });
      for (const id of ["half", "ten", "far", "now"]) {
        yield* call("full-token", "PATCH", `/runs/${id}`, { isRace: true });
      }
      const answer = yield* compare("now");
      expect(sessionIds(answer)).toEqual(["ten"]);
      expect(answer.last?.runId).toBe("ten");
    }),
  );

  it.effect("needs the same number of reads for each number of earlier runs", () =>
    Effect.gen(function* () {
      let reads = 0;
      const { call, sql } = yield* openPlanApiWith({
        wrapSql: (store) => ({
          ...store,
          exec: (query, params) =>
            Effect.suspend(() => {
              reads += 1;
              return store.exec(query, params);
            }),
        }),
      });
      const readsOf = (runId: string) =>
        Effect.gen(function* () {
          reads = 0;
          expect((yield* call("full-token", "GET", `/runs/${runId}/comparison`)).status).toBe(200);
          return reads;
        });
      // Three reps are the start of the five reps, so each of these runs can be equal but is not.
      yield* record(sql, "early-1", day(1), { stepResults: reps(3) });
      yield* record(sql, "now-1", day(2), { stepResults: reps(5) });
      const few = yield* readsOf("now-1");
      yield* Effect.forEach(Arr.range(3, 20), (index) =>
        record(sql, `early-${index}`, day(index), { stepResults: reps(3) }),
      );
      yield* record(sql, "now-2", day(21), { stepResults: reps(5) });
      expect(yield* readsOf("now-2")).toBe(few);
    }),
  );

  it.effect("gives the comparable runs of 90 days, and the last run without a limit", () =>
    Effect.gen(function* () {
      const { compare, sql } = yield* open();
      yield* record(sql, "old", "2026-06-01T07:00:00Z", { family: "easy" });
      yield* record(sql, "now-1", "2026-10-01T07:00:00Z", { family: "easy" });
      const first = yield* compare("now-1");
      expect(first).toStrictEqual({
        version: 1,
        runId: "now-1",
        sessions: [],
        last: { runId: "old" },
        usual: [],
      });

      yield* Effect.forEach(Arr.range(1, 9), (index) =>
        record(sql, `easy-${index}`, day(index), { family: "easy" }),
      );
      yield* record(sql, "now-2", day(20), { family: "easy" });
      const second = yield* compare("now-2");
      expect(Arr.map(second.usual, ({ runId }) => runId)).toEqual(
        Arr.map(Arr.range(0, 7), (index) => `easy-${9 - index}`),
      );
    }),
  );

  it.effect("gives the halves of the last long run from its samples", () =>
    Effect.gen(function* () {
      const objects = new Map<string, Uint8Array>();
      const { compare, sql } = yield* open(objects);
      const seconds = Arr.makeBy(1200, (index) => index);
      const empty = Arr.map(seconds, () => null);
      const encoded = yield* encodeSampleColumns({
        elapsedSec: seconds,
        powerW: Arr.map(seconds, () => 200),
        heartRateBpm: Arr.map(seconds, (second) => (second < 600 ? 100 : 125)),
        speedMps: empty,
        cadenceSpm: empty,
        altitudeM: empty,
        distanceM: empty,
        lat: empty,
        lon: empty,
      });
      yield* record(sql, "long-1", day(1), { family: "long" });
      yield* record(sql, "long-2", day(8), { family: "long" });
      expect((yield* compare("long-2")).last).toStrictEqual({ runId: "long-1" });

      objects.set("user-1/runs/long-1/samples.bin", encoded.bytes);
      const { last } = yield* compare("long-2");
      expect(last?.halves?.firstHalfWPerBpm).toBeCloseTo(2);
      expect(last?.halves?.secondHalfWPerBpm).toBeCloseTo(1.6);
      expect(last?.halves?.decouplingPct).toBeCloseTo(20);
    }),
  );

  it.effect("keeps a race apart, and answers 404 for a run of another user", () =>
    Effect.gen(function* () {
      const { call, compare, sql } = yield* open();
      yield* record(sql, "race", day(1), { stepResults: reps(3) });
      yield* call("full-token", "PATCH", "/runs/race", { isRace: true });
      yield* record(sql, "now", day(4), { stepResults: reps(3) });
      const answer = yield* compare("now");
      expect(answer.sessions).toEqual([]);
      expect(answer.last).toBeUndefined();
      expect((yield* call("full-token", "GET", "/runs/none/comparison")).status).toBe(404);
      expect((yield* call("other-token", "GET", "/runs/now/comparison")).status).toBe(404);
    }),
  );
});

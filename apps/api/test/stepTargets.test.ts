/** The targets of the steps of a recorded run, and the change number of the fitness and the records. */
import type { RecordingStepEvent } from "@leveret/contract/Recording";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { openPlanApiWith } from "./support/plan.ts";
import { recordAll, seasonRun } from "./support/prediction.ts";
import { recordingUpload } from "./support/runs.ts";

const FULL = "full-token";
const STARTED_AT = Date.parse("2026-12-21T07:00:00Z");

/** The upload runs at 150 bpm and at 3 m/s, so at 333 seconds for each kilometer. */
const EVENTS: ReadonlyArray<RecordingStepEvent> = [
  {
    stepIndex: 0,
    name: "Heart",
    kind: "work",
    startedAtSec: 0,
    endedAtSec: 20,
    target: { type: "heartRate", minBeatsPerMinute: 140, maxBeatsPerMinute: 155 },
  },
  {
    stepIndex: 1,
    name: "Pace",
    kind: "work",
    startedAtSec: 20,
    endedAtSec: 40,
    target: { type: "pace", minSecondsPerKilometer: 300, maxSecondsPerKilometer: 330 },
  },
  {
    stepIndex: 2,
    name: "Power",
    kind: "work",
    startedAtSec: 40,
    endedAtSec: 60,
    target: { type: "power", minWatts: 240, maxWatts: 260 },
  },
];

const open = Effect.gen(function* () {
  const objects = new Map<string, Uint8Array>();
  const api = yield* openPlanApiWith({ objects });
  const upload = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT, 250, EVENTS);
  const { status } = yield* api.call("watch-token", "PUT", "/runs/run-1/recording", upload);
  expect(status).toBe(200);
  return { ...api, objects };
});

const stepsOf = (body: unknown): ReadonlyArray<Readonly<Record<string, unknown>>> =>
  Object(body).stepResults;

/** The keys of a step that hold a heart rate or a pace of the plan. */
const targetKeys = (step: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> =>
  Rec.filter(step, (_, key) => /^planned.*(?:Bpm|SecPerKm)$/u.test(key));

const TARGETS = [
  { plannedMinHeartRateBpm: 140, plannedMaxHeartRateBpm: 155 },
  { plannedMinPaceSecPerKm: 300, plannedMaxPaceSecPerKm: 330 },
  {},
];

describe("the steps of a recorded run", () => {
  it.effect("have their heart rate and pace target in each answer of the run", () =>
    Effect.gen(function* () {
      const { call } = yield* open;
      const answers = [
        yield* call(FULL, "GET", "/runs/run-1"),
        yield* call(FULL, "POST", "/runs/run-1/trim", { startSec: 10, endSec: 55 }),
        yield* call(FULL, "GET", "/runs/run-1"),
        yield* call(FULL, "POST", "/runs/run-1/restore"),
        yield* call(FULL, "POST", "/runs/run-1/restore"),
      ];
      for (const { body, status } of answers) {
        expect(status).toBe(200);
        expect(Arr.map(stepsOf(body), targetKeys)).toEqual(TARGETS);
        expect(Arr.map(stepsOf(body), (step) => step["inTargetPct"])).toEqual([100, 0, 100]);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("tell a lap of a run without a plan from a work step", () =>
    Effect.gen(function* () {
      const api = yield* openPlanApiWith({});
      const upload = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT, 250, [
        {
          stepIndex: 0,
          name: "Lap 1",
          kind: "work",
          isLap: true,
          startedAtSec: 0,
          endedAtSec: 30,
          target: { type: "none" },
        },
        {
          stepIndex: 1,
          name: "Rep 1",
          kind: "work",
          startedAtSec: 30,
          endedAtSec: 60,
          target: { type: "none" },
        },
      ]);
      const { status } = yield* api.call("watch-token", "PUT", "/runs/run-1/recording", upload);
      expect(status).toBe(200);
      const { body } = yield* api.call(FULL, "GET", "/runs/run-1");
      expect(Arr.map(stepsOf(body), (step) => step["isLap"])).toEqual([true, undefined]);
      expect(Arr.map(stepsOf(body), (step) => "isLap" in step)).toEqual([true, false]);
    }).pipe(Effect.scoped),
  );

  it.effect("have no such target when the recording does not read", () =>
    Effect.gen(function* () {
      const { call, objects } = yield* open;
      for (const key of objects.keys()) {
        if (Str.endsWith(".lvrr")(key)) {
          objects.set(key, new Uint8Array([1, 2, 3]));
        }
      }
      const { body, status } = yield* call(FULL, "GET", "/runs/run-1");
      expect(status).toBe(200);
      expect(Arr.map(stepsOf(body), targetKeys)).toEqual([{}, {}, {}]);
    }).pipe(Effect.scoped),
  );
});

describe("the fitness and the records", () => {
  it.effect("have the change number of the store, so a client sees a change between them", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlanApiWith({});
      const numberOf = (path: string) =>
        Effect.map(call(FULL, "GET", path), ({ body }): unknown => Object(body).changeSeq);
      expect(yield* numberOf("/fitness")).toBe(0);
      yield* recordAll(sql, [seasonRun(100)]);
      const fitness = yield* numberOf("/fitness");
      expect(fitness).toBeGreaterThan(0);
      expect(yield* numberOf("/records")).toBe(fitness);
      yield* recordAll(sql, [seasonRun(101)]);
      expect(yield* numberOf("/records")).toBeGreaterThan(Number(fitness));
    }).pipe(Effect.scoped),
  );
});

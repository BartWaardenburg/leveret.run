import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { PreparedRun } from "@leveret/contract/PreparedRun";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { advanceStepMachine, createStepMachineState } from "../src/StepMachine.ts";

const VectorRemaining = Schema.Union([
  Schema.Struct({ type: Schema.Literal("seconds"), value: Schema.Finite }),
  Schema.Struct({ type: Schema.Literal("meters"), value: Schema.Finite }),
  Schema.Struct({ type: Schema.Literal("open") }),
]);

const VectorEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("StepStarted"),
    stepIndex: Schema.Int,
    stepName: Schema.String,
    elapsedSec: Schema.Finite,
  }),
  Schema.Struct({
    type: Schema.Literal("StepCompleted"),
    stepIndex: Schema.Int,
    stepName: Schema.String,
    elapsedSec: Schema.Finite,
  }),
  Schema.Struct({
    type: Schema.Literal("WorkoutCompleted"),
    elapsedSec: Schema.Finite,
  }),
]);

const VectorSample = Schema.Struct({
  elapsedSec: Schema.Finite,
  distanceM: Schema.Finite,
  powerW: Schema.NullOr(Schema.Finite),
  buttonPressed: Schema.Boolean,
});

const VectorExpected = Schema.Struct({
  status: Schema.Literals(["idle", "active", "completed"]),
  activeStepIndex: Schema.NullOr(Schema.Int),
  zoneStatus: Schema.Literals(["under", "in-target", "over", "none"]),
  remaining: Schema.NullOr(VectorRemaining),
  events: Schema.Array(VectorEvent),
});

const VectorTick = Schema.Struct({
  sample: VectorSample,
  expected: VectorExpected,
});

const VectorCase = Schema.Struct({
  name: Schema.String,
  run: PreparedRun,
  ticks: Schema.Array(VectorTick),
});

const VectorFile = Schema.Struct({
  version: Schema.Literal(1),
  cases: Schema.Array(VectorCase),
});

const decodeVectorFile = Schema.decodeUnknownEffect(Schema.fromJsonString(VectorFile));

const readSharedVectors = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(
    import.meta.dirname,
    "..",
    "..",
    "contract",
    "vectors",
    "step-state-machine.json",
  );
  const text = yield* fs.readFileString(filePath);
  return yield* decodeVectorFile(text);
});

describe("step state machine shared vectors", () => {
  it.effect(
    "matches every case and tick in packages/contract/vectors/step-state-machine.json",
    () =>
      Effect.gen(function* () {
        const vectors = yield* readSharedVectors;
        expect(vectors.cases.length).toBeGreaterThan(0);

        for (let c = 0; c < vectors.cases.length; c += 1) {
          const vectorCase = vectors.cases[c];
          if (vectorCase === undefined) {
            continue;
          }
          let state = createStepMachineState(vectorCase.run.steps);
          for (let t = 0; t < vectorCase.ticks.length; t += 1) {
            const tick = vectorCase.ticks[t];
            if (tick === undefined) {
              continue;
            }
            const result = advanceStepMachine(state, vectorCase.run.steps, tick.sample);
            state = result.state;
            expect(state.status, `${vectorCase.name} tick ${String(t)} status`).toBe(
              tick.expected.status,
            );
            expect(
              state.activeStepIndex,
              `${vectorCase.name} tick ${String(t)} activeStepIndex`,
            ).toBe(tick.expected.activeStepIndex);
            expect(state.zoneStatus, `${vectorCase.name} tick ${String(t)} zoneStatus`).toBe(
              tick.expected.zoneStatus,
            );
            expect(state.remaining, `${vectorCase.name} tick ${String(t)} remaining`).toEqual(
              tick.expected.remaining,
            );
            expect(result.events, `${vectorCase.name} tick ${String(t)} events`).toEqual(
              tick.expected.events,
            );
          }
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("treats an empty step list as already completed", () => {
    const initial = createStepMachineState([]);
    expect(initial.status).toBe("completed");
    expect(initial.activeStepIndex).toBeNull();
    const next = advanceStepMachine(initial, [], {
      elapsedSec: 0,
      distanceM: 0,
      powerW: 200,
      buttonPressed: false,
    });
    expect(next.state.status).toBe("completed");
    expect(next.events).toEqual([]);
  });

  it("ignores non-finite elapsedSec or distanceM samples without advancing or emitting NaN", () => {
    const steps: ReadonlyArray<PreparedRun["steps"][number]> = [
      {
        name: "Warm-up",
        kind: "warmUp",
        end: { type: "time", seconds: 600 },
        target: { type: "power", minWatts: 200, maxWatts: 240 },
      },
      {
        name: "Rep",
        kind: "work",
        end: { type: "distance", meters: 800 },
        target: { type: "power", minWatts: 300, maxWatts: 320 },
      },
      {
        name: "Cool-down",
        kind: "coolDown",
        end: { type: "time", seconds: 600 },
        target: { type: "none" },
      },
    ];
    const started = advanceStepMachine(createStepMachineState(steps), steps, {
      elapsedSec: 0,
      distanceM: 0,
      powerW: 220,
      buttonPressed: false,
    });
    expect(started.state.status).toBe("active");
    expect(started.state.activeStepIndex).toBe(0);

    const nanTick = advanceStepMachine(started.state, steps, {
      elapsedSec: Number.NaN,
      distanceM: Number.NaN,
      powerW: 220,
      buttonPressed: false,
    });
    expect(nanTick.state).toEqual(started.state);
    expect(nanTick.events).toEqual([]);

    const infTick = advanceStepMachine(started.state, steps, {
      elapsedSec: Number.POSITIVE_INFINITY,
      distanceM: 100,
      powerW: 220,
      buttonPressed: false,
    });
    expect(infTick.state).toEqual(started.state);
    expect(infTick.events).toEqual([]);
  });
});

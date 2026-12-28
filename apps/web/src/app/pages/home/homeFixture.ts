/**
 * The one example of the homepage: a threshold workout, its route, its run
 * and the last equal session. All values are made up and agree with each
 * other. `homeFixture.test.ts` checks the sums against the samples.
 */
import type { StepKind } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import type { Session, SessionRep } from "../review/sessions.ts";
import type { PowerRange } from "../review/steps.ts";
import { REP_POWERS } from "./exampleRun.ts";

/** The critical power of the example runner, in watts. */
export const CP_WATTS = 305;

/** The power target of each rep, in watts. */
export const TARGET: PowerRange = { min: 285, max: 300 };

/** The name of the workout. */
export const WORKOUT_NAME = "5 x 4 min threshold";

/** The name of the route. */
export const ROUTE_NAME = "Amstel Canal Loop";

/** One row of the workout: a step, its time and its target in percent of critical power. */
export interface PlannedStep {
  readonly kind: StepKind;
  readonly name: string;
  readonly minutes: number;
  readonly lowPct: number;
  readonly highPct: number;
}

export const WARM_UP: PlannedStep = {
  kind: "warmUp",
  name: "Warm-up",
  minutes: 12,
  lowPct: 65,
  highPct: 75,
};

export const WORK: PlannedStep = {
  kind: "work",
  name: "Work",
  minutes: 4,
  lowPct: 93.5,
  highPct: 98.4,
};

export const RECOVERY: PlannedStep = {
  kind: "recovery",
  name: "Recovery",
  minutes: 2,
  lowPct: 55,
  highPct: 65,
};

export const COOL_DOWN: PlannedStep = {
  kind: "coolDown",
  name: "Cool-down",
  minutes: 8,
  lowPct: 60,
  highPct: 70,
};

/** The workout step by step: five reps, without a recovery after the last one. */
export const PLAN: ReadonlyArray<PlannedStep> = [
  WARM_UP,
  ...Arr.flatMap(REP_POWERS, (_, index) =>
    index === REP_POWERS.length - 1 ? [WORK] : [WORK, RECOVERY],
  ),
  COOL_DOWN,
];

/** The watts of a percentage of the critical power. */
export const watts = (pct: number): number => Math.round((pct / 100) * CP_WATTS);

/** The moment that the hero, the watch and the review show: rep 4, 1:25 before its end. */
export const NOW_SECONDS = 32 * 60 + 35;

/** The power of each rep in the last equal session, in watts. */
const EARLIER_POWERS: ReadonlyArray<number> = [289, 293, 290, 297, 286];

const repsOf = (powers: ReadonlyArray<number>): ReadonlyArray<SessionRep> =>
  Arr.map(powers, (power, index) => ({
    name: `Rep ${index + 1}`,
    target: TARGET,
    power,
    heartRateBpm: null,
    paceSecPerKm: null,
    state: "done",
  }));

const mean = (values: ReadonlyArray<number>): number =>
  Arr.reduce(values, 0, (total, value) => total + value) / values.length;

const sessionOf = (
  startedAt: number,
  powers: ReadonlyArray<number>,
  inTargetPct: number,
): Session => ({
  runId: "",
  startedAt,
  reps: repsOf(powers),
  doneCount: powers.length,
  power: mean(powers),
  heartRateBpm: 165,
  paceSecPerKm: null,
  efficiency: null,
  inTargetPct,
  tempC: null,
  target: TARGET,
  hasTarget: true,
});

/** The example run of 15 December. */
export const SESSION: Session = sessionOf(Date.UTC(2026, 11, 15, 7, 30), REP_POWERS, 82);

/** The last equal session, one week earlier. */
export const EARLIER_SESSION: Session = sessionOf(Date.UTC(2026, 11, 8, 7, 30), EARLIER_POWERS, 73);

/** The numbers of the readouts of the example run. */
export const READOUTS = {
  distanceM: 10_420,
  paceSecPerKm: 276,
  durationSec: 2880,
  averagePowerW: 217,
  averageHeartRateBpm: 149,
  workPowerW: mean(REP_POWERS),
  workHeartRateBpm: 165,
  inTargetPct: 82,
  normalisedPowerW: 243,
  peakHeartRateBpm: 178,
  peakStep: "Rep 5",
  target: TARGET,
  shares: { under: 2, in: 82, over: 16 },
  reps: Arr.map(REP_POWERS, (powerW, index) => ({ name: `Rep ${index + 1}`, powerW })),
};

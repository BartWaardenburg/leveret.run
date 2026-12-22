/**
 * Builds, measures and checks the catalogue workouts of one generation. Each
 * workout is built one time, because a long plan repeats the same few.
 */
import type { Workout } from "@leveret/contract/Workout";
import type { PlannedTotals } from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Rec from "effect/Record";
import { instantiate } from "../catalogue/index.ts";
import { plannedTotals } from "../Totals.ts";
import { lowered, type TemplateChoice } from "./Progress.ts";
import { validateGenerated } from "./Validate.ts";

/** What a generation knows of the runner. */
export interface GenerationRunner {
  readonly cpWatts: number;
  readonly wPrimeJoules: number | null;
  /** The mean speed of the last 90 days. */
  readonly speedMps: number | null;
}

/** A workout that passed each check. */
export interface MadeWorkout extends TemplateChoice {
  readonly workout: Workout;
  readonly totals: PlannedTotals;
  readonly load: number;
}

/** The rounding error that a sum of loads can have. */
export const LOAD_TOLERANCE = 1e-6;

export interface Bench {
  /** The workout of a template, or `null` when a check fails. */
  readonly make: (choice: TemplateChoice) => Effect.Effect<MadeWorkout | null>;
  /** The workout with the highest values from `choice` down that stays at or below `maxLoad`. */
  readonly fit: (choice: TemplateChoice, maxLoad: number) => Effect.Effect<MadeWorkout | null>;
}

const byKey = Order.mapInput(Order.String, ([key]: readonly [string, number]) => key);

const keyOf = ({ templateId, values }: TemplateChoice): string =>
  Arr.join(
    [
      templateId,
      ...Arr.map(Arr.sort(Rec.toEntries(values), byKey), ([key, value]) => `${key}=${value}`),
    ],
    " ",
  );

const makeWorkout = (
  choice: TemplateChoice,
  runner: GenerationRunner,
): Effect.Effect<MadeWorkout | null> =>
  Effect.gen(function* () {
    const workout = yield* instantiate(choice.templateId, choice.values);
    yield* validateGenerated(workout, { ...runner, maxLoad: Number.POSITIVE_INFINITY });
    const totals = plannedTotals(workout, runner.cpWatts, runner.speedMps);
    return totals.load === undefined ? null : { ...choice, workout, totals, load: totals.load };
  }).pipe(Effect.orElseSucceed(() => null));

export const makeBench = (runner: GenerationRunner): Bench => {
  const known = new Map<string, MadeWorkout | null>();
  const make: Bench["make"] = (choice) =>
    Effect.gen(function* () {
      const key = keyOf(choice);
      const found = known.get(key);
      if (found !== undefined) {
        return found;
      }
      const made = yield* makeWorkout(choice, runner);
      known.set(key, made);
      return made;
    });
  const fit: Bench["fit"] = (choice, maxLoad) =>
    Effect.gen(function* () {
      let current: TemplateChoice | null = choice;
      while (current !== null) {
        const made: MadeWorkout | null = yield* make(current);
        if (made !== null && made.load <= maxLoad + LOAD_TOLERANCE) {
          return made;
        }
        const values = lowered(current);
        current = values === null ? null : { templateId: current.templateId, values };
      }
      return null;
    });
  return { make, fit };
};

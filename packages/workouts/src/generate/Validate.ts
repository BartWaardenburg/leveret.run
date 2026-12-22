/**
 * The checks of a generated workout. A workout that fails one never reaches
 * the runner (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 */
import { Workout } from "@leveret/contract/Workout";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { compileWorkout } from "../Compiler.ts";
import { extentProblem } from "../Limits.ts";
import { plannedTotals } from "../Totals.ts";
import { validateWorkout } from "../Validation.ts";

/** The W' of a runner without a fitted one, in joules. A choice of Leveret. */
const DEFAULT_W_PRIME_JOULES = 20_000;

/** How far the planned distance can be from the route, as a share of the route. */
const ROUTE_TOLERANCE = 0.1;

/** The check that a generated workout failed. */
export const GeneratedWorkoutErrorCode = Schema.Literals(["schema", "w-prime", "load", "route"]);

/** Raised when a generated workout fails a check. */
export class GeneratedWorkoutError extends Schema.TaggedError<GeneratedWorkoutError>()(
  "@leveret/workouts/GeneratedWorkoutError",
  { code: GeneratedWorkoutErrorCode, message: Schema.String },
) {}

/** What the checks need to know of the runner and of the day. */
export interface GeneratedContext {
  readonly cpWatts: number;
  readonly wPrimeJoules: number | null;
  readonly speedMps: number | null;
  /** The load that the week still has room for. */
  readonly maxLoad: number;
  /** The length of the route of the run. */
  readonly routeDistanceM?: number;
}

const refuse = (
  code: typeof GeneratedWorkoutErrorCode.Type,
  message: string,
): GeneratedWorkoutError => new GeneratedWorkoutError({ code, message });

/** The schema of the document, the limits of a saved workout, and the compile step. */
const checkSchema = (
  workout: unknown,
  cpWatts: number,
): Effect.Effect<Workout, GeneratedWorkoutError> =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(Workout)(workout);
    const problem = extentProblem(decoded);
    if (problem !== null) {
      return yield* refuse("schema", problem);
    }
    yield* compileWorkout(decoded, { cpWatts, runId: "generated", scheduledAt: "2026-01-01" });
    return decoded;
  }).pipe(Effect.mapError((error) => refuse("schema", error.message)));

/** Checks a generated workout: schema and compile, W', load, and route. */
export const validateGenerated = (
  workout: unknown,
  context: GeneratedContext,
): Effect.Effect<void, GeneratedWorkoutError> =>
  Effect.gen(function* () {
    const { cpWatts, maxLoad, routeDistanceM, speedMps } = context;
    const decoded = yield* checkSchema(workout, cpWatts);
    yield* validateWorkout(decoded, {
      cpWatts,
      wPrimeJoules: context.wPrimeJoules ?? DEFAULT_W_PRIME_JOULES,
      ...(speedMps === null ? {} : { speedPerWatt: speedMps / cpWatts }),
    }).pipe(Effect.mapError((error) => refuse("w-prime", error.message)));
    const totals = plannedTotals(decoded, cpWatts, speedMps);
    if (totals.load === undefined || totals.load > maxLoad) {
      return yield* refuse("load", "The week has no room for the load of the workout.");
    }
    if (
      routeDistanceM !== undefined &&
      totals.distanceM !== undefined &&
      Math.abs(totals.distanceM - routeDistanceM) > ROUTE_TOLERANCE * routeDistanceM
    ) {
      return yield* refuse("route", "The distance of the workout does not fit the route.");
    }
  });

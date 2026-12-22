/**
 * The race mark of a run. A choice of the runner decides. Without a choice, a
 * run is a race when it matches the goal race of the plan. The store holds
 * the choice only, so the order of the writes does not change the mark.
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { UserStoreError, type UserStoreSql } from "./schema.ts";

/** What the runner said about a run. The store has `null` for a run without a choice. */
export const RaceChoice = Schema.Literals(["yes", "no"]);

type RaceChoice = typeof RaceChoice.Type;

const RaceGoal = Schema.Struct({ date: Schema.String, distanceKm: Schema.Finite });

/** The day and the distance of the goal race. */
export type RaceGoal = typeof RaceGoal.Type;

/** The largest difference between a run and the goal distance, as a share of the goal distance. */
const GOAL_DISTANCE_TOLERANCE = 0.03;

/** The values of a run that decide its mark. `date` is its calendar day. */
interface RaceCandidate {
  readonly choice: RaceChoice | null;
  readonly date: string;
  readonly distanceM: number;
}

/** Tells if a run is a race. */
export const isRaceRun = (
  { choice, date, distanceM }: RaceCandidate,
  goal: RaceGoal | null,
): boolean => {
  if (choice !== null) {
    return choice === "yes";
  }
  if (goal === null || goal.date !== date) {
    return false;
  }
  const goalM = goal.distanceKm * 1000;
  return Math.abs(distanceM - goalM) <= GOAL_DISTANCE_TOLERANCE * goalM;
};

/** Reads the day and the distance of the goal race, or `null` without one. */
export const readRaceGoal = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<RaceGoal | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const first = Arr.head(
      yield* sql.exec(
        `SELECT json_extract(goal_race, '$.date') AS date,
                json_extract(goal_race, '$.distanceKm') AS distanceKm
         FROM training_plan WHERE id = 1 AND goal_race IS NOT NULL`,
      ),
    );
    return Option.isNone(first)
      ? null
      : yield* Schema.decodeUnknownEffect(RaceGoal)(first.value).pipe(
          Effect.mapError(
            (error) => new UserStoreError({ operation: "readRaceGoal", message: String(error) }),
          ),
        );
  });

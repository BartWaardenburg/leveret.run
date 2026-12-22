/** The training plan of the runner: the goal race, the block weeks and the adaptations. */
import { GoalRace, PlanAdaptation, PlanBlockWeek } from "@leveret/contract/Plan";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { encodeJsonField } from "./entities.ts";
import { FIRST_PREDICTION_DAY, markPredictionsStale } from "./predictionState.ts";
import {
  LATEST_SCHEMA_VERSION,
  type StoredPlan,
  type StoredPutPlanInput,
  type UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import { advanceGoalRuns, decodeRow, incrementChangeSeq, migrateStore } from "./store.ts";

const NullableString = Schema.NullOr(Schema.String);

const GoalRaceJsonSchema = Schema.fromJsonString(GoalRace);
const BlockWeeksJsonSchema = Schema.fromJsonString(Schema.Array(PlanBlockWeek));
const AdaptationsJsonSchema = Schema.fromJsonString(Schema.Array(PlanAdaptation));

const RawPlanRow = Schema.Struct({
  goal_race: NullableString,
  block_weeks: Schema.String,
  adaptations: Schema.String,
  updated_at: Schema.Finite,
  change_seq: Schema.Finite,
});

/** Reads the user's persisted training plan, or `null` when none is saved. */
export const getPlan = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredPlan | null, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const rows = yield* sql.exec("SELECT * FROM training_plan WHERE id = 1");
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return null;
    }
    const row = yield* decodeRow(RawPlanRow, "getPlan.row", first.value);
    const goalRace =
      row.goal_race === null
        ? null
        : yield* decodeRow(GoalRaceJsonSchema, "getPlan.goalRace", row.goal_race);
    const blockWeeks = yield* decodeRow(
      BlockWeeksJsonSchema,
      "getPlan.blockWeeks",
      row.block_weeks,
    );
    const adaptations = yield* decodeRow(
      AdaptationsJsonSchema,
      "getPlan.adaptations",
      row.adaptations,
    );
    return {
      goalRace,
      blockWeeks: Arr.fromIterable(blockWeeks),
      adaptations: Arr.fromIterable(adaptations),
      updatedAt: row.updated_at,
      changeSeq: row.change_seq,
    };
  });

/** Two goals with the same day and distance. The target time and the name can differ. */
const isSameRace = (a: StoredPlan["goalRace"], b: StoredPlan["goalRace"]): boolean =>
  a?.date === b?.date && a?.distanceKm === b?.distanceKm;

/** Replaces the user's persisted training plan and advances `change_seq`. */
export const putPlan = <R>(
  sql: UserStoreSql<R>,
  input: StoredPutPlanInput,
  nowMs: number,
): Effect.Effect<StoredPlan, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const previousGoal = (yield* getPlan(sql))?.goalRace ?? null;
      const changeSeq = yield* incrementChangeSeq(sql);
      const goalRaceJson =
        input.goalRace === null
          ? null
          : yield* encodeJsonField(GoalRaceJsonSchema, "putPlan.goalRace", input.goalRace);
      const blockWeeksJson = yield* encodeJsonField(
        BlockWeeksJsonSchema,
        "putPlan.blockWeeks",
        input.blockWeeks,
      );
      const adaptationsJson = yield* encodeJsonField(
        AdaptationsJsonSchema,
        "putPlan.adaptations",
        input.adaptations,
      );

      yield* sql.exec(
        `INSERT INTO training_plan (
          id, goal_race, block_weeks, adaptations, updated_at, change_seq
        ) VALUES (1, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          goal_race = excluded.goal_race,
          block_weeks = excluded.block_weeks,
          adaptations = excluded.adaptations,
          updated_at = excluded.updated_at,
          change_seq = excluded.change_seq`,
        [goalRaceJson, blockWeeksJson, adaptationsJson, nowMs, changeSeq],
      );
      if (!isSameRace(input.goalRace, previousGoal)) {
        yield* advanceGoalRuns(sql, previousGoal, input.goalRace, changeSeq);
        yield* markPredictionsStale(sql, FIRST_PREDICTION_DAY);
      }

      return {
        goalRace: input.goalRace,
        blockWeeks: Arr.fromIterable(input.blockWeeks),
        adaptations: Arr.fromIterable(input.adaptations),
        updatedAt: nowMs,
        changeSeq,
      };
    }),
  );

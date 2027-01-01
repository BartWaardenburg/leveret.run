/**
 * The training plan of the runner: the goal race, the block weeks, the
 * adaptations, and what the last generation started from.
 */
import { type ExportedPlan, PlanCourse } from "@leveret/contract/AccountExport";
import { GENERATION_RULES_VERSION } from "@leveret/contract/Generation";
import {
  GoalRace,
  PlanAdaptation,
  PlanBlockWeek,
  type PlanGeneration,
} from "@leveret/contract/Plan";
import { DAYS_PER_WEEK } from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { addDays, localDateOf } from "../time/localDate.ts";
import { encodeJsonField } from "./entities.ts";
import { FIRST_PREDICTION_DAY, markPredictionsStale } from "./predictionState.ts";
import {
  decodeRow,
  LATEST_SCHEMA_VERSION,
  PlanWriteError,
  type StoredPlan,
  type StoredPutPlanInput,
  type UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import {
  advanceGoalRuns,
  incrementChangeSeq,
  migrateStore,
  readableRow,
  readTimeZone,
} from "./store.ts";

const NullableString = Schema.NullOr(Schema.String);

/** What the last generation of a plan started from. */
const GenerationRecord = Schema.Struct({
  generatedAt: Schema.Finite,
  rulesVersion: Schema.NonEmptyString,
  revision: Schema.Finite,
  /** The day of the generation in the zone of the runner. */
  day: Schema.String,
  /** The Monday of week 1. A new generation for the same race keeps it. */
  firstMonday: Schema.String,
  raceDate: Schema.String,
  raceDistanceKm: Schema.Finite,
  adaptations: Schema.Array(PlanAdaptation),
  /** What the next generation for the same race goes on from. */
  course: Schema.optionalKey(PlanCourse),
});

type GenerationRecord = typeof GenerationRecord.Type;

const GoalRaceJsonSchema = Schema.fromJsonString(GoalRace);
const BlockWeeksJsonSchema = Schema.fromJsonString(Schema.Array(PlanBlockWeek));
const AdaptationsJsonSchema = Schema.fromJsonString(Schema.Array(PlanAdaptation));
const GenerationJsonSchema = Schema.fromJsonString(GenerationRecord);

/** A generation of another version of the rules. Its course has another shape and does not count. */
const OtherGenerationJsonSchema = Schema.fromJsonString(
  GenerationRecord.mapFields(({ course: _course, ...fields }) => fields),
);
const RulesVersionJsonSchema = Schema.fromJsonString(
  Schema.Struct({ rulesVersion: Schema.NonEmptyString }),
);

const RawPlanRow = Schema.Struct({
  goal_race: NullableString,
  block_weeks: Schema.String,
  adaptations: Schema.String,
  updated_at: Schema.Finite,
  change_seq: Schema.Finite,
  revision: Schema.Finite,
  generation: NullableString,
});

const RawWeekLoadRow = Schema.Struct({ load: Schema.NullOr(Schema.Finite) });

/** The parts of the done load over the budget of a week outside which the plan is stale. Choices. */
const STALE_BELOW_SHARE = 0.6;
const STALE_ABOVE_SHARE = 1.3;

/** The plan as the store holds it. */
export interface PlanRecord extends Pick<
  StoredPlan,
  "adaptations" | "blockWeeks" | "changeSeq" | "goalRace" | "updatedAt"
> {
  readonly revision: number;
  readonly generation: GenerationRecord | null;
}

const decodeGeneration = (json: string): Effect.Effect<GenerationRecord, UserStoreError> =>
  Effect.gen(function* () {
    const { rulesVersion } = yield* decodeRow(RulesVersionJsonSchema, "readPlan.rules", json);
    return rulesVersion === GENERATION_RULES_VERSION
      ? yield* decodeRow(GenerationJsonSchema, "readPlan.generation", json)
      : yield* decodeRow(OtherGenerationJsonSchema, "readPlan.generation", json);
  });

/**
 * Reads only the goal race, or `null` without one. A goal that does not decode
 * counts as none, so a damaged plan never hides the runs of the watch.
 */
export const readGoalRace = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<GoalRace | null, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const first = Arr.head(yield* sql.exec("SELECT goal_race FROM training_plan WHERE id = 1"));
    const text = Option.isNone(first) ? null : (first.value["goal_race"] ?? null);
    return text === null
      ? null
      : Option.getOrNull(
          yield* readableRow({ goal_race: text }, (row) =>
            decodeRow(GoalRaceJsonSchema, "readGoalRace", row["goal_race"]),
          ),
        );
  });

/** Reads the stored plan, or `null` when none is saved. */
export const readPlan = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<PlanRecord | null, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const rows = yield* sql.exec("SELECT * FROM training_plan WHERE id = 1");
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return null;
    }
    const row = yield* decodeRow(RawPlanRow, "readPlan.row", first.value);
    return {
      goalRace:
        row.goal_race === null
          ? null
          : yield* decodeRow(GoalRaceJsonSchema, "readPlan.goalRace", row.goal_race),
      blockWeeks: yield* decodeRow(BlockWeeksJsonSchema, "readPlan.blockWeeks", row.block_weeks),
      adaptations: yield* decodeRow(AdaptationsJsonSchema, "readPlan.adaptations", row.adaptations),
      updatedAt: row.updated_at,
      changeSeq: row.change_seq,
      revision: row.revision,
      generation: row.generation === null ? null : yield* decodeGeneration(row.generation),
    };
  });

/** Tells if the done load of a week is far from its budget. A day with an infinite load does not count. */
const isWeekOff = <R>(
  sql: UserStoreSql<R>,
  week: PlanBlockWeek,
): Effect.Effect<boolean, UserStoreError, R> =>
  Effect.gen(function* () {
    if (week.loadBudget === 0) {
      return false;
    }
    const [raw] = yield* sql.exec(
      "SELECT SUM(load) AS load FROM fitness_daily WHERE date >= ? AND date < ? AND load < 9e999",
      [week.startDate, addDays(week.startDate, DAYS_PER_WEEK)],
    );
    const share =
      ((yield* decodeRow(RawWeekLoadRow, "plan.weekLoad", raw)).load ?? 0) / week.loadBudget;
    return share < STALE_BELOW_SHARE || share > STALE_ABOVE_SHARE;
  });

/** Tells if the plan no longer fits what the generation started from. */
const isStale = <R>(
  sql: UserStoreSql<R>,
  plan: PlanRecord,
  generation: GenerationRecord,
  today: string,
): Effect.Effect<boolean, UserStoreError, R> =>
  Effect.gen(function* () {
    if (
      generation.rulesVersion !== GENERATION_RULES_VERSION ||
      plan.goalRace?.date !== generation.raceDate ||
      plan.goalRace.distanceKm !== generation.raceDistanceKm ||
      !Equal.equals(plan.adaptations, generation.adaptations)
    ) {
      return true;
    }
    // The budget of the week of the generation is for 7 days, and the plan can start on its last one.
    const fullWeeks = Arr.filter(
      plan.blockWeeks,
      ({ startDate }) => startDate >= generation.day && addDays(startDate, DAYS_PER_WEEK) <= today,
    );
    for (const week of fullWeeks) {
      if (yield* isWeekOff(sql, week)) {
        return true;
      }
    }
    return false;
  });

const presentGeneration = <R>(
  sql: UserStoreSql<R>,
  plan: PlanRecord,
  generation: GenerationRecord,
): Effect.Effect<PlanGeneration, UserStoreError, R> =>
  Effect.gen(function* () {
    const today = localDateOf(yield* Clock.currentTimeMillis, yield* readTimeZone(sql));
    return {
      generatedAt: generation.generatedAt,
      rulesVersion: generation.rulesVersion,
      revision: generation.revision,
      stale: yield* isStale(sql, plan, generation, today),
    };
  });

/** The plan for a client. */
export const presentPlan = <R>(
  sql: UserStoreSql<R>,
  plan: PlanRecord,
): Effect.Effect<StoredPlan, UserStoreError, R> =>
  Effect.gen(function* () {
    const { generation, ...stored } = plan;
    return generation === null
      ? stored
      : { ...stored, generation: yield* presentGeneration(sql, plan, generation) };
  });

/** Reads the user's persisted training plan, or `null` when none is saved. */
export const getPlan = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredPlan | null, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const plan = yield* readPlan(sql);
      return plan === null ? null : yield* presentPlan(sql, plan);
    }),
  );

/** Reads the plan with all that its generation stored, or `null` when none is saved. */
export const getExportedPlan = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ExportedPlan | null, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const plan = yield* readPlan(sql);
      if (plan === null) {
        return null;
      }
      const { generation, ...stored } = plan;
      return generation === null
        ? stored
        : {
            ...stored,
            generation: {
              ...generation,
              ...(yield* presentGeneration(sql, plan, generation)),
            },
          };
    }),
  );

/** Two goals with the same day and distance. The target time and the name can differ. */
const isSameRace = (a: StoredPlan["goalRace"], b: StoredPlan["goalRace"]): boolean =>
  a?.date === b?.date && a?.distanceKm === b?.distanceKm;

/** Writes the plan row. */
export const writePlan = <R>(
  sql: UserStoreSql<R>,
  plan: PlanRecord,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    yield* sql.exec(
      `INSERT INTO training_plan (
        id, goal_race, block_weeks, adaptations, updated_at, change_seq, revision, generation
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        goal_race = excluded.goal_race,
        block_weeks = excluded.block_weeks,
        adaptations = excluded.adaptations,
        updated_at = excluded.updated_at,
        change_seq = excluded.change_seq,
        revision = excluded.revision,
        generation = excluded.generation`,
      [
        plan.goalRace === null
          ? null
          : yield* encodeJsonField(GoalRaceJsonSchema, "writePlan.goalRace", plan.goalRace),
        yield* encodeJsonField(BlockWeeksJsonSchema, "writePlan.blockWeeks", plan.blockWeeks),
        yield* encodeJsonField(AdaptationsJsonSchema, "writePlan.adaptations", plan.adaptations),
        plan.updatedAt,
        plan.changeSeq,
        plan.revision,
        plan.generation === null
          ? null
          : yield* encodeJsonField(GenerationJsonSchema, "writePlan.generation", plan.generation),
      ],
    );
  });

const isSamePlan = (input: StoredPutPlanInput, stored: PlanRecord): boolean =>
  Equal.equals(input.goalRace, stored.goalRace) &&
  Equal.equals(input.blockWeeks, stored.blockWeeks) &&
  Equal.equals(input.adaptations, stored.adaptations);

/** Moves the runs of the goal and the predictions when the race changed. */
const followGoal = <R>(
  sql: UserStoreSql<R>,
  stored: PlanRecord | null,
  goalRace: StoredPlan["goalRace"],
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const previousGoal = stored?.goalRace ?? null;
    if (isSameRace(goalRace, previousGoal)) {
      return;
    }
    yield* advanceGoalRuns(sql, previousGoal, goalRace, changeSeq);
    yield* markPredictionsStale(sql, FIRST_PREDICTION_DAY);
  });

/** The record after a write. The revision rises only with the content. */
const nextRecord = (
  input: StoredPutPlanInput,
  stored: PlanRecord | null,
  nowMs: number,
  changeSeq: number,
): PlanRecord => {
  const content = {
    goalRace: input.goalRace,
    blockWeeks: input.blockWeeks,
    adaptations: input.adaptations,
    updatedAt: nowMs,
    changeSeq,
  };
  if (stored === null) {
    return { ...content, revision: 1, generation: null };
  }
  const { generation, revision } = stored;
  return {
    ...content,
    revision: isSamePlan(input, stored) ? revision : revision + 1,
    generation,
  };
};

/**
 * Replaces the plan of the runner and keeps its generation. With a base
 * revision, a repeat of a write that landed writes nothing, and a write that
 * starts from another revision conflicts. Revision 0 stands for no plan.
 * Without a base revision, the write replaces each stored plan.
 */
export const putPlan = <R>(
  sql: UserStoreSql<R>,
  { baseRevision, ...input }: StoredPutPlanInput,
  nowMs: number,
): Effect.Effect<StoredPlan, PlanWriteError | UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const stored = yield* readPlan(sql);
      if (baseRevision !== undefined) {
        if (stored !== null && isSamePlan(input, stored)) {
          return yield* presentPlan(sql, stored);
        }
        if (baseRevision !== (stored?.revision ?? 0)) {
          return yield* new PlanWriteError({
            code: "conflict",
            message: "The plan changed since this client read it. Read it again.",
          });
        }
      }
      const changeSeq = yield* incrementChangeSeq(sql);
      const next = nextRecord(input, stored, nowMs, changeSeq);
      yield* writePlan(sql, next);
      yield* followGoal(sql, stored, input.goalRace, changeSeq);
      return yield* presentPlan(sql, next);
    }),
  );

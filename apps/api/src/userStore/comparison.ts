/**
 * The earlier runs that compare with a run. The steps of each run are in the
 * store, so this read opens no sample object.
 */
import {
  type ComparableRun,
  type EqualSession,
  RunPowerSource,
  type RunStepResult,
  type RunWork,
} from "@leveret/contract/Runs";
import { Workout } from "@leveret/contract/Workout";
import {
  type ComparedRun,
  isComparableRun,
  isEqualWork,
  isOnOneScale,
  isSameEvent,
  isStartOfWork,
  MAX_EQUAL_SESSIONS,
  MIN_REPS,
  USUAL_RUNS,
  USUAL_WINDOW_DAYS,
} from "@leveret/models/Comparison";
import type { SecondsRange } from "@leveret/models/efficiency";
import { plannedWork, type PlannedWorkStep } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { isRaceRun, RaceChoice, type RaceGoal, readRaceGoal } from "./raceMark.ts";
import {
  decodeRow,
  type SqlRow,
  UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import {
  decodeStepResult,
  migrateStore,
  readableRow,
  readableRows,
  readTimeZone,
  runDayOf,
  textOf,
} from "./store.ts";

const DAY_MS = 86_400_000;

/** The families whose comparison shows the two halves of a run. */
const HALVES_FAMILIES: ReadonlyArray<string | null> = ["long", "steady_hard"];

const RawComparedRow = Schema.Struct({
  id: Schema.String,
  started_at: Schema.Finite,
  distance_m: Schema.Finite,
  family: Schema.NullOr(Schema.String),
  race_choice: Schema.NullOr(RaceChoice),
  local_date: Schema.NullOr(Schema.String),
  power_source: RunPowerSource,
  trim_start_sec: Schema.NullOr(Schema.Finite),
  trim_end_sec: Schema.NullOr(Schema.Finite),
  sample_object_key: Schema.String,
});

const RawExtentRow = Schema.Struct({
  run_id: Schema.String,
  step_index: Schema.Int,
  started_at_sec: Schema.Finite,
  ended_at_sec: Schema.Finite,
  planned_duration_sec: Schema.NullOr(Schema.Finite),
  planned_distance_m: Schema.NullOr(Schema.Finite),
});

const RunIds = Schema.fromJsonString(Schema.Array(Schema.String));

const WorkoutRow = Schema.Struct({ workout_json: Schema.fromJsonString(Workout) });

/** An earlier run with the values that decide its comparison. */
interface Candidate extends ComparedRun {
  readonly id: string;
  readonly trim: SecondsRange | null;
  readonly sampleObjectKey: string;
}

/** The samples that give the halves of a run, and the parts of them that count. */
interface HalvesSource {
  readonly sampleObjectKey: string;
  /** `null` for all the samples. */
  readonly parts: ReadonlyArray<SecondsRange> | null;
}

/** The kept part of a recording. The second at the end of a trim stays in the run. */
const wholeRun = ({ trim }: Candidate): ReadonlyArray<SecondsRange> | null =>
  trim === null ? null : [{ startSec: trim.startSec, endSec: trim.endSec + 1 }];

/** What the store knows about the comparison of a run. */
export interface ComparisonSource {
  readonly sessions: ReadonlyArray<EqualSession>;
  readonly last: ComparableRun | null;
  readonly usual: ReadonlyArray<ComparableRun>;
  /** Where to read the halves of `last`, or `null` when the family does not compare them. */
  readonly halves: HalvesSource | null;
}

const candidateOf = (
  row: typeof RawComparedRow.Type,
  goal: RaceGoal | null,
  settingsZone: string,
): Candidate => ({
  id: row.id,
  startedAt: row.started_at,
  distanceM: row.distance_m,
  family: row.family,
  isRace: isRaceRun(
    { choice: row.race_choice, date: runDayOf(row, settingsZone), distanceM: row.distance_m },
    goal,
  ),
  powerSource: row.power_source,
  trim:
    row.trim_start_sec === null || row.trim_end_sec === null
      ? null
      : { startSec: row.trim_start_sec, endSec: row.trim_end_sec },
  sampleObjectKey: row.sample_object_key,
});

/** The part of a step inside the trim of its run, or `null` for a step outside it. */
const partInTrim = (
  step: { readonly startedAtSec: number; readonly endedAtSec: number },
  trim: SecondsRange | null,
): { readonly startedAtSec: number; readonly endedAtSec: number } | null => {
  const startedAtSec = Math.max(step.startedAtSec, trim?.startSec ?? step.startedAtSec);
  const endedAtSec = Math.min(step.endedAtSec, trim?.endSec ?? step.endedAtSec);
  return startedAtSec < endedAtSec ? { startedAtSec, endedAtSec } : null;
};

/**
 * The work steps inside the trim of a run. The averages of a step belong to
 * the whole step, so a step that the trim cuts keeps only its shorter time.
 */
const stepsInTrim = (
  steps: ReadonlyArray<RunStepResult>,
  trim: SecondsRange | null,
): ReadonlyArray<RunStepResult> =>
  trim === null
    ? steps
    : Arr.flatMap(steps, (step) => {
        const part = partInTrim(step, trim);
        if (part === null) {
          return [];
        }
        const { endedAtSec, startedAtSec } = part;
        return startedAtSec === step.startedAtSec && endedAtSec === step.endedAtSec
          ? [step]
          : [
              {
                ...step,
                startedAtSec,
                endedAtSec,
                actualDurationSec: endedAtSec - startedAtSec,
                actualDistanceM: 0,
                averagePowerW: null,
                averageHeartRateBpm: null,
                averageSpeedMps: null,
                inTargetPct: null,
              },
            ];
      });

/** The time-weighted mean of a value of the steps, or `null` when no step has it. */
const meanOfSteps = (
  steps: ReadonlyArray<RunStepResult>,
  pick: (step: RunStepResult) => number | null,
): number | null => {
  let seconds = 0;
  let total = 0;
  for (const step of steps) {
    const value = pick(step);
    if (value !== null) {
      seconds += step.actualDurationSec;
      total += value * step.actualDurationSec;
    }
  }
  return seconds === 0 ? null : total / seconds;
};

/** The work steps together. A step without a distance counts for no pace, so its time is left out. */
const workOf = (steps: ReadonlyArray<RunStepResult>): RunWork | null => {
  const measured = Arr.filter(steps, (step) => step.actualDistanceM > 0);
  return steps.length === 0
    ? null
    : {
        durationSec: Arr.reduce(measured, 0, (sum, step) => sum + step.actualDurationSec),
        distanceM: Arr.reduce(measured, 0, (sum, step) => sum + step.actualDistanceM),
        averagePowerW: meanOfSteps(steps, (step) => step.averagePowerW),
        averageHeartRateBpm: meanOfSteps(steps, (step) => step.averageHeartRateBpm),
      };
};

/** The rows of each run, in the order of the read. */
const rowsByRun = (rows: ReadonlyArray<SqlRow>): ReadonlyMap<string, ReadonlyArray<SqlRow>> => {
  const byRun = new Map<string, Array<SqlRow>>();
  for (const row of rows) {
    const runId = textOf(row["run_id"]);
    const list = byRun.get(runId) ?? [];
    list.push(row);
    byRun.set(runId, list);
  }
  return byRun;
};

/** The rows of some runs from one statement, whose only parameter is the JSON list of the runs. */
const readRowsOfRuns = <R>(
  sql: UserStoreSql<R>,
  query: string,
  runIds: ReadonlyArray<string>,
): Effect.Effect<ReadonlyMap<string, ReadonlyArray<SqlRow>>, UserStoreError, R> =>
  Schema.encodeEffect(RunIds)(runIds).pipe(
    Effect.mapError(
      (error) => new UserStoreError({ operation: "comparison.ids", message: String(error) }),
    ),
    Effect.flatMap((ids) => sql.exec(query, [ids])),
    Effect.map(rowsByRun),
  );

/** The work steps of some runs, on the original timeline of each run. A lap is no work step. */
const readWorkSteps = <R>(
  sql: UserStoreSql<R>,
  runIds: ReadonlyArray<string>,
): Effect.Effect<(runId: string) => ReadonlyArray<RunStepResult>, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* readRowsOfRuns(
      sql,
      `SELECT * FROM run_step_results
       WHERE run_id IN (SELECT value FROM json_each(?)) AND kind = 'work' AND is_lap = 0
       ORDER BY run_id, step_index ASC`,
      runIds,
    );
    const steps = new Map<string, ReadonlyArray<RunStepResult>>();
    for (const [runId, own] of rows) {
      steps.set(runId, yield* readableRows(own, decodeStepResult));
    }
    return (runId) => steps.get(runId) ?? [];
  });

/** Gives the planned work of a run, or `null` without a scheduled run that reads. */
type PlannedWorkOf = (
  runId: string,
) => Effect.Effect<ReadonlyArray<PlannedWorkStep> | null, UserStoreError>;

/**
 * The scheduled runs that some runs completed. A workout decodes when the
 * search asks for it, so the workouts after the last match stay as text.
 */
const readPlannedWork = <R>(
  sql: UserStoreSql<R>,
  runIds: ReadonlyArray<string>,
): Effect.Effect<PlannedWorkOf, UserStoreError, R> =>
  Effect.map(
    readRowsOfRuns(
      sql,
      `SELECT id, run_id, workout_json FROM scheduled_runs
       WHERE run_id IN (SELECT value FROM json_each(?))`,
      runIds,
    ),
    (plans) => (runId) => {
      const row = plans.get(runId)?.[0];
      return row === undefined
        ? Effect.succeed(null)
        : Effect.map(
            readableRow(row, (own) => decodeRow(WorkoutRow, "comparison.workout", own)),
            Option.match({
              onNone: () => null,
              onSome: ({ workout_json }) => plannedWork(workout_json),
            }),
          );
    },
  );

/** A recorded work step: its planned end, and its place on the original timeline. */
interface RecordedWorkStep extends PlannedWorkStep {
  readonly startedAtSec: number;
  readonly endedAtSec: number;
}

/** The recorded work steps of each run before a moment, without their results. */
const readRecordedWork = <R>(
  sql: UserStoreSql<R>,
  beforeMs: number,
): Effect.Effect<ReadonlyMap<string, ReadonlyArray<RecordedWorkStep>>, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* sql.exec(
      `SELECT run_id AS id, run_id, step_index, started_at_sec, ended_at_sec,
              planned_duration_sec, planned_distance_m
       FROM run_step_results
       WHERE kind = 'work' AND is_lap = 0
         AND run_id IN (SELECT id FROM runs WHERE started_at < ?)
       ORDER BY run_id, step_index`,
      [beforeMs],
    );
    const steps = yield* readableRows(rows, (row) =>
      decodeRow(RawExtentRow, "comparison.extents", row),
    );
    const byRun = new Map<string, Array<RecordedWorkStep>>();
    for (const row of steps) {
      const list = byRun.get(row.run_id) ?? [];
      list.push({
        stepIndex: row.step_index,
        durationSec: row.planned_duration_sec,
        distanceM: row.planned_distance_m,
        startedAtSec: row.started_at_sec,
        endedAtSec: row.ended_at_sec,
      });
      byRun.set(row.run_id, list);
    }
    return byRun;
  });

/** An equal earlier run with its planned work steps. */
interface EqualRun {
  readonly other: Candidate;
  readonly planned: ReadonlyArray<PlannedWorkStep>;
}

/**
 * The newest runs with equal work. The recorded steps show if a run can be
 * equal, so the search reads the plan of those runs only, in one statement.
 */
const findEqualRuns = <R>(
  sql: UserStoreSql<R>,
  run: Candidate,
  earlier: ReadonlyArray<Candidate>,
  work: ReadonlyArray<PlannedWorkStep>,
): Effect.Effect<ReadonlyArray<EqualRun>, UserStoreError, R> =>
  Effect.gen(function* () {
    if (work.length < MIN_REPS) {
      return [];
    }
    const recorded = yield* readRecordedWork(sql, run.startedAt);
    const possible = Arr.flatMap(earlier, (other) => {
      const steps = recorded.get(other.id) ?? [];
      return isSameEvent(run, other) &&
        isOnOneScale(run.powerSource, other.powerSource) &&
        isStartOfWork(steps, work) &&
        Arr.some(steps, (step) => partInTrim(step, other.trim) !== null)
        ? [{ other, steps }]
        : [];
    });
    const plannedWorkOf = yield* readPlannedWork(
      sql,
      Arr.map(possible, ({ other }) => other.id),
    );
    const equal: Array<EqualRun> = [];
    for (const { other, steps } of possible) {
      const planned = (yield* plannedWorkOf(other.id)) ?? steps;
      if (isEqualWork(work, planned) && equal.push({ other, planned }) === MAX_EQUAL_SESSIONS) {
        break;
      }
    }
    return equal;
  });

/** Where to read the halves of the last run, or `null` when the family does not compare them. */
const halvesOf = (
  run: Candidate,
  { other, shown }: { readonly other: Candidate; readonly shown: ReadonlyArray<RunStepResult> },
): HalvesSource | null =>
  run.isRace || !Arr.contains(HALVES_FAMILIES, run.family)
    ? null
    : {
        sampleObjectKey: other.sampleObjectKey,
        parts:
          run.family === "long" || shown.length === 0
            ? wholeRun(other)
            : Arr.map(shown, ({ endedAtSec, startedAtSec }) => ({
                startSec: startedAtSec,
                endSec: endedAtSec,
              })),
      };

/** Reads what compares with a run, or `null` for an unknown run. */
export const getRunComparison = <R>(
  sql: UserStoreSql<R>,
  runId: string,
): Effect.Effect<ComparisonSource | null, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql);
      const goal = yield* readRaceGoal(sql);
      const zone = yield* readTimeZone(sql);
      const rows = yield* sql.exec(
        `SELECT id, started_at, distance_m, family, race_choice, local_date, power_source,
                trim_start_sec, trim_end_sec, sample_object_key
         FROM runs
         WHERE id = ? OR started_at < (SELECT started_at FROM runs WHERE id = ?)
         ORDER BY started_at DESC`,
        [runId, runId],
      );
      const candidates = yield* readableRows(rows, (row) =>
        Effect.map(decodeRow(RawComparedRow, "comparison.runs", row), (decoded) =>
          candidateOf(decoded, goal, zone),
        ),
      );
      const run = Arr.findFirst(candidates, ({ id }) => id === runId);
      if (Option.isNone(run)) {
        return null;
      }
      const { value: current } = run;
      const earlier = Arr.filter(candidates, ({ id }) => id !== runId);
      const plannedWorkOf = yield* readPlannedWork(sql, [runId]);
      const ownStepsOf = yield* readWorkSteps(sql, [runId]);
      const work =
        (yield* plannedWorkOf(runId)) ??
        Arr.map(ownStepsOf(runId), (step) => ({
          stepIndex: step.stepIndex,
          durationSec: step.plannedDurationSec,
          distanceM: step.plannedDistanceM,
        }));
      const equal = yield* findEqualRuns(sql, current, earlier, work);
      const comparable = Arr.take(
        Arr.filter(earlier, (other) => isComparableRun(current, other)),
        USUAL_RUNS,
      );
      // An equal session is often a comparable run too, so one read gives the steps of both.
      const stepsOf = yield* readWorkSteps(
        sql,
        Arr.dedupe([
          ...Arr.map(equal, ({ other }) => other.id),
          ...Arr.map(comparable, ({ id }) => id),
        ]),
      );
      const sessions = Arr.map(equal, ({ other, planned }) => ({
        runId: other.id,
        plannedStepIndexes: Arr.map(planned, ({ stepIndex }) => stepIndex),
        steps: stepsInTrim(stepsOf(other.id), other.trim),
      }));
      const read = Arr.map(comparable, (other) => {
        const shown = stepsInTrim(stepsOf(other.id), other.trim);
        const total = workOf(shown);
        return {
          other,
          shown,
          entry: { runId: other.id, ...(total === null ? {} : { work: total }) },
        };
      });
      const usualFrom = current.startedAt - USUAL_WINDOW_DAYS * DAY_MS;
      const newest = Option.getOrNull(Arr.head(read));
      return {
        sessions,
        last: newest?.entry ?? null,
        usual: Arr.flatMap(read, ({ entry, other }) =>
          other.startedAt >= usualFrom ? [entry] : [],
        ),
        halves: newest === null ? null : halvesOf(current, newest),
      };
    }),
  );

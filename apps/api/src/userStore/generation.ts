/**
 * The generation of the plan and of the workout for today in the store of one
 * runner (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 *
 * A dry run and an apply compute the same difference. The token is a hash of
 * it, so an apply writes only what a screen showed.
 */
import { PlanRefusedError } from "@leveret/contract/Errors";
import {
  GENERATION_RULES_VERSION,
  type GeneratePlanResponse,
  type PlanWeekDiff,
  type TodaySuggestionDocument,
} from "@leveret/contract/Generation";
import type { GoalRace, PlanAdaptation, PlanBlockWeek } from "@leveret/contract/Plan";
import {
  ScheduledRunStatus,
  type StoredScheduledRun,
  WorkoutSource,
} from "@leveret/contract/ScheduledRuns";
import { Workout, WorkoutFamily } from "@leveret/contract/Workout";
import { PLAN_ITEMS_VERSION } from "@leveret/contract/Workouts";
import { formatEpochDayToIsoDate, parseIsoDateToEpochDay } from "@leveret/models/IsoDate";
import { DAYS_PER_WEEK } from "@leveret/models/PlanLoad";
import {
  buildPlan,
  type GeneratedWeek,
  mondayOf,
  raceRefusal,
  suggestToday,
  type TemplateRun,
} from "@leveret/workouts";
import { plannedTotals } from "@leveret/workouts/Totals";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { sha256HexString } from "../auth/crypto.ts";
import {
  differenceOf,
  firstMondayOf,
  HISTORY_DAYS,
  isFormKnown,
  isReplaceable,
  planInputOf,
  raceOf,
  type RunDifference,
  type SlottedPlanRun,
  sourceOf,
  storedPlanRun,
  todayInputOf,
  toPlanRun,
  type TrainingRun,
  type TrainingState,
  type UnreadableRun,
  unreadableBetween,
  weekVolume,
} from "../plan/generate.ts";
import { idsKey } from "../http/documents.ts";
import { stepsOf } from "../plan/present.ts";
import { addDays, isCalendarDate, StoredMoment } from "../time/localDate.ts";
import { encodeJsonField } from "./entities.ts";
import { type PlanRecord, presentPlan, readPlan, writePlan } from "./plan.ts";
import { decodeScheduledRun, getPlanContext } from "./scheduledRuns.ts";
import {
  decodeRow,
  PlanWriteError,
  type SqlRow,
  UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import {
  incrementChangeSeq,
  readableRow,
  readableRows,
  readFitnessDaily,
  readLatestWPrime,
  readTimeZone,
  runDayOf,
} from "./store.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const SourceJson = Schema.fromJsonString(WorkoutSource);
const WorkoutJson = Schema.fromJsonString(Workout);
const JsonText = Schema.fromJsonString(Schema.Unknown);

const RawTrainingRunRow = Schema.Struct({
  started_at: StoredMoment,
  local_date: Schema.NullOr(Schema.String),
  duration_sec: Schema.Finite,
  distance_m: Schema.Finite,
  load: Schema.Finite,
  family: Schema.NullOr(WorkoutFamily),
  plan_slot: Schema.NullOr(Schema.String),
});

const RawTemplateRunRow = Schema.Struct({
  date: Schema.String,
  source_json: SourceJson,
  in_target_pct: Schema.NullOr(Schema.Finite),
});

const RawSlotRow = Schema.Struct({
  id: Schema.String,
  date: Schema.String,
  plan_slot: Schema.String,
});

const RawIdRow = Schema.Struct({ id: Schema.String });

const epochDayOf = (date: string): number => parseIsoDateToEpochDay(date) ?? 0;

/** The columns that name a scheduled run and its day. They hold no JSON. */
const RawScheduledDayRow = Schema.Struct({
  id: Schema.String,
  date: Schema.String,
  status: Schema.String,
  plan_slot: Schema.NullOr(Schema.String),
});

/** The columns that name a recorded run and its day. */
const RawRunDayRow = Schema.Struct({
  id: Schema.String,
  started_at: Schema.Finite,
  local_date: Schema.NullOr(Schema.String),
  plan_slot: Schema.NullOr(Schema.String),
});

/** The rows that decode, and what the others still say. */
interface SplitRows<A> {
  readonly items: ReadonlyArray<A>;
  readonly unreadable: ReadonlyArray<UnreadableRun>;
}

const splitRows = <A, R>(
  rows: ReadonlyArray<SqlRow>,
  decode: (row: SqlRow) => Effect.Effect<A, UserStoreError, R>,
  toUnreadable: (row: SqlRow) => Effect.Effect<UnreadableRun, UserStoreError>,
): Effect.Effect<SplitRows<A>, UserStoreError, R> =>
  Effect.gen(function* () {
    const results = yield* Effect.forEach(rows, (row) =>
      Effect.gen(function* () {
        const item = yield* readableRow(row, decode);
        return Option.isSome(item)
          ? Result.succeed(item.value)
          : Result.fail(yield* toUnreadable(row));
      }),
    );
    const [items, unreadable] = Arr.partition(results, (result) => result);
    return { items, unreadable };
  });

/** What a recorded run without a readable row still says. A run without a day in the calendar has none. */
const unreadableRecorded = (
  raw: SqlRow,
  settingsZone: string,
): Effect.Effect<UnreadableRun, UserStoreError> =>
  Effect.map(decodeRow(RawRunDayRow, "generation.runDay", raw), (row) => ({
    id: row.id,
    day: Schema.is(StoredMoment)(row.started_at)
      ? parseIsoDateToEpochDay(runDayOf(row, settingsZone))
      : parseIsoDateToEpochDay(row.local_date ?? ""),
    status: "recorded",
    slot: row.plan_slot,
  }));

/** Reads the runs that started at a moment or later. */
const readTrainingRuns = <R>(
  sql: UserStoreSql<R>,
  fromMs: number,
): Effect.Effect<SplitRows<TrainingRun>, UserStoreError, R> =>
  Effect.gen(function* () {
    const settingsZone = yield* readTimeZone(sql);
    const rows = yield* sql.exec(
      `SELECT runs.id, runs.started_at, runs.local_date, runs.duration_sec, runs.distance_m,
         runs.load,
         COALESCE(runs.family, CASE WHEN json_valid(planned.workout_json)
           THEN json_extract(planned.workout_json, '$.family') END) AS family,
         planned.plan_slot
       FROM runs LEFT JOIN scheduled_runs AS planned ON planned.run_id = runs.id
       WHERE runs.started_at >= ? ORDER BY runs.started_at ASC, runs.id ASC`,
      [fromMs],
    );
    return yield* splitRows(
      rows,
      (raw) =>
        Effect.map(decodeRow(RawTrainingRunRow, "generation.run", raw), (row) => ({
          day: epochDayOf(runDayOf(row, settingsZone)),
          load: row.load,
          durationSec: row.duration_sec,
          distanceM: row.distance_m,
          family: row.family,
          slot: row.plan_slot,
        })),
      (raw) => unreadableRecorded(raw, settingsZone),
    );
  });

/** Reads the done runs of a template with the time of their work steps inside the target. */
const readTemplateRuns = <R>(
  sql: UserStoreSql<R>,
  from: string,
): Effect.Effect<ReadonlyArray<TemplateRun>, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* sql.exec(
      `SELECT planned.date, planned.source_json,
         SUM(step.in_target_pct * step.actual_duration_sec)
           / NULLIF(SUM(step.actual_duration_sec), 0) AS in_target_pct
       FROM scheduled_runs AS planned
       LEFT JOIN run_step_results AS step ON step.run_id = planned.run_id
         AND step.kind = 'work' AND step.in_target_pct IS NOT NULL
       WHERE planned.run_id IS NOT NULL AND planned.date >= ?
       GROUP BY planned.id ORDER BY planned.date ASC, planned.id ASC`,
      [from],
    );
    const runs = yield* readableRows(rows, (raw) =>
      decodeRow(RawTemplateRunRow, "generation.templateRun", raw),
    );
    return Arr.flatMap(runs, ({ date, in_target_pct: pct, source_json: source }) =>
      source.type === "template"
        ? [
            {
              templateId: source.templateId,
              values: source.values,
              day: epochDayOf(date),
              inTargetShare: pct === null ? null : pct / 100,
            },
          ]
        : [],
    );
  });

/** Reads a scheduled run. A date outside the calendar gives no day, so the row counts as unreadable. */
const decodeDatedRun = (raw: SqlRow): Effect.Effect<StoredScheduledRun, UserStoreError> =>
  Effect.filterOrFail(
    decodeScheduledRun(raw),
    ({ date }) => isCalendarDate(date),
    () => new UserStoreError({ operation: "generation.date", message: "No day of the calendar" }),
  );

const unreadableScheduled = (raw: SqlRow): Effect.Effect<UnreadableRun, UserStoreError> =>
  Effect.map(decodeRow(RawScheduledDayRow, "generation.scheduledDay", raw), (row) => ({
    id: row.id,
    day: parseIsoDateToEpochDay(row.date),
    status: Schema.is(ScheduledRunStatus)(row.status) ? row.status : "planned",
    slot: row.plan_slot,
  }));

/** The slots of all runs, and the runs from a Monday on by their day or by their slot. */
const readSlottedRuns = <R>(
  sql: UserStoreSql<R>,
  monday: string,
): Effect.Effect<Pick<TrainingState, "scheduled" | "slots" | "unreadable">, UserStoreError, R> =>
  Effect.gen(function* () {
    const slotRows = yield* Effect.forEach(
      yield* sql.exec(
        "SELECT id, date, plan_slot FROM scheduled_runs WHERE plan_slot IS NOT NULL ORDER BY date ASC",
      ),
      (raw) => decodeRow(RawSlotRow, "generation.slot", raw),
    );
    const slots = new Map(Arr.map(slotRows, (row) => [row.id, row.plan_slot] as const));
    // A slot starts with its Monday, so the text order is the order of the days.
    // SQLite gives no date, or another one, for a text that is no day of the calendar.
    const { items, unreadable } = yield* splitRows(
      yield* sql.exec(
        `SELECT * FROM scheduled_runs WHERE date >= ? OR plan_slot >= ? OR date(date) IS NOT date
         ORDER BY date ASC, id ASC`,
        [monday, monday],
      ),
      decodeDatedRun,
      unreadableScheduled,
    );
    return {
      slots: Arr.map(slotRows, (row) => row.plan_slot),
      scheduled: Arr.map(items, (run) => ({ run, slot: slots.get(run.id) ?? null })),
      unreadable,
    };
  });

/** The unreadable runs that can limit a day of a generation, and the ones without a day. */
const nearRuns = (
  runs: ReadonlyArray<UnreadableRun>,
  today: number,
): ReadonlyArray<UnreadableRun> =>
  Arr.filter(runs, ({ day }) => day === null || day >= mondayOf(today) - DAYS_PER_WEEK);

/**
 * Reads what a generation needs to know. A row that does not read has one of
 * these effects:
 * - A scheduled run keeps its day, and the answer names it.
 * - A recorded run since the Monday before this week does the same. An older one only
 *   lowers what the rules know of the training, and the list of runs names it.
 * - A done run of a template leaves the steps of that template at an older run.
 * - The daily loads and the critical power have their names in `GET /fitness`.
 */
const readTraining = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
): Effect.Effect<TrainingState, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const plan = yield* readPlan(sql);
    const context = yield* getPlanContext(sql, nowMs);
    const today = epochDayOf(context.today);
    const courseStart = plan?.generation?.course?.startMonday ?? today;
    const planStart = formatEpochDayToIsoDate(Math.min(today, courseStart));
    const daysOfPlan = Math.max(0, today - courseStart);
    const recorded = yield* readTrainingRuns(
      sql,
      nowMs - (Math.max(HISTORY_DAYS, daysOfPlan) + 1) * DAY_MS,
    );
    const planned = yield* readSlottedRuns(sql, formatEpochDayToIsoDate(mondayOf(today)));
    return {
      context,
      today,
      plan,
      wPrimeJoules: yield* readLatestWPrime(sql),
      dailyLoads: yield* readFitnessDaily(sql),
      runs: recorded.items,
      history: yield* readTemplateRuns(sql, addDays(planStart, -HISTORY_DAYS)),
      scheduled: planned.scheduled,
      slots: planned.slots,
      unreadable: [...planned.unreadable, ...nearRuns(recorded.unreadable, today)],
    };
  });

/** The key that names the runs that a generation could not read. */
const unreadableKey = ({
  unreadable,
}: TrainingState): { readonly unreadableIds?: ReadonlyArray<string> } =>
  idsKey(
    "unreadableIds",
    Arr.map(unreadable, ({ id }) => id),
  );

/** The new plan of a runner and its difference to the stored one. */
interface Generation {
  readonly state: TrainingState;
  readonly goalRace: GoalRace;
  readonly plan: PlanRecord;
  readonly weeks: ReadonlyArray<PlanWeekDiff>;
  readonly difference: RunDifference;
  /** The identifiers of the added runs, in their order. */
  readonly addedIds: ReadonlyArray<string>;
  /** Tells if an apply has something to write. */
  readonly hasChange: boolean;
  /** The difference as text. The token is its hash. */
  readonly text: string;
}

const round = (value: number, factor: number): number => Math.round(value * factor) / factor;

const toBlockWeek = (week: GeneratedWeek): PlanBlockWeek => ({
  weekNumber: week.weekNumber,
  startDate: formatEpochDayToIsoDate(week.start),
  phase: week.phase,
  loadBudget: week.loadBudget,
  longRunKm: week.longRunKm,
  isDeload: week.isDeload,
  isBRace: week.isBRace,
});

/** The block weeks of the plan that are over, then the new ones. */
const blockWeeksOf = (
  state: TrainingState,
  weeks: ReadonlyArray<GeneratedWeek>,
): ReadonlyArray<PlanBlockWeek> => {
  const first = formatEpochDayToIsoDate(firstMondayOf(state));
  const current = formatEpochDayToIsoDate(mondayOf(state.today));
  const past = Arr.filter(
    state.plan?.blockWeeks ?? [],
    ({ startDate }) => startDate >= first && startDate < current,
  );
  return [...past, ...Arr.map(weeks, toBlockWeek)];
};

/**
 * The change of one week in the numbers of the calendar: the planned runs
 * that the runner did not skip, before the generation and after its write.
 */
const toWeekDiff = (state: TrainingState, week: GeneratedWeek): PlanWeekDiff => {
  const weekStart = formatEpochDayToIsoDate(week.start);
  const nextWeek = addDays(weekStart, DAYS_PER_WEEK);
  const { cpWatts, speedMps } = state.context;
  const stored = Arr.filter(
    Arr.map(state.scheduled, ({ run }) => run),
    ({ date, status }) => status !== "skipped" && date >= weekStart && date < nextWeek,
  );
  const kept = Arr.filter(stored, (run) => !isReplaceable(state, run));
  const totalsOf = (runs: ReadonlyArray<StoredScheduledRun>) =>
    Arr.map(runs, ({ workout }) => plannedTotals(workout, cpWatts, speedMps));
  const before = weekVolume(totalsOf(stored));
  const after = weekVolume([...totalsOf(kept), ...Arr.map(week.runs, ({ totals }) => totals)]);
  const unreadable = unreadableBetween(state, week.start, week.start + DAYS_PER_WEEK - 1);
  return {
    weekStart,
    phase: week.phase,
    loadBefore: before.load,
    loadAfter: after.load,
    longKmBefore: before.longKm,
    longKmAfter: after.longKm,
    runsBefore: before.runs + unreadable,
    runsAfter: after.runs + unreadable,
    kept: kept.length + unreadable,
    fitnessRise: round(week.fitnessRise, 10),
  };
};

const refused = (reason: PlanRefusedError["reason"], message: string): PlanRefusedError =>
  new PlanRefusedError({ reason, message });

const RACE_REFUSALS = {
  "race-in-past": "The goal race is over. Set a new goal race.",
  "race-too-far": "The goal race is more than 52 weeks away.",
} as const;

/** Reads the identifiers of a revision that a run has or had. */
const readUsedIds = <R>(
  sql: UserStoreSql<R>,
  revision: number,
): Effect.Effect<ReadonlySet<string>, UserStoreError, R> =>
  Effect.gen(function* () {
    // `'/'` (ASCII 47) directly follows `'.'` (46), so `[start, end)` seeks the PK index.
    const [start, end] = [`plan.${revision}.`, `plan.${revision}/`];
    const rows = yield* sql.exec(
      `SELECT id FROM scheduled_runs WHERE id >= ? AND id < ?
       UNION SELECT id FROM deleted_scheduled_runs WHERE id >= ? AND id < ?`,
      [start, end, start, end],
    );
    const ids = yield* Effect.forEach(rows, (raw) => decodeRow(RawIdRow, "generation.id", raw));
    return new Set(Arr.map(ids, ({ id }) => id));
  });

/** An identifier that no run has or had. A client can also write one with this form. */
const freeId = (used: ReadonlySet<string>, id: string): string => {
  let candidate = id;
  let copy = 2;
  while (used.has(candidate)) {
    candidate = `${id}.${copy}`;
    copy += 1;
  }
  return candidate;
};

const idsOf = <R>(
  sql: UserStoreSql<R>,
  revision: number,
  added: ReadonlyArray<SlottedPlanRun>,
): Effect.Effect<ReadonlyArray<string>, UserStoreError, R> =>
  Effect.map(readUsedIds(sql, revision), (used) =>
    Arr.map(added, ({ slot }) => freeId(used, `plan.${revision}.${Str.replace(":", ".")(slot)}`)),
  );

/** Tells if a stored plan has a date from before the check of `PUT /plan`. */
const hasInvalidDate = ({ date }: GoalRace, adaptations: ReadonlyArray<PlanAdaptation>): boolean =>
  !isCalendarDate(date) ||
  Arr.some(
    adaptations,
    ({ endDate, startDate }) =>
      !isCalendarDate(startDate) || !isCalendarDate(endDate) || startDate > endDate,
  );

/** What a generation needs, or the refusal that names what is missing. */
const requirePlannable = (state: TrainingState) =>
  Effect.gen(function* () {
    const { context, plan, today, wPrimeJoules } = state;
    const race = raceOf(state);
    const goalRace = plan?.goalRace ?? null;
    if (plan === null || goalRace === null || race === null) {
      return yield* refused("no-goal", "The plan has no goal race.");
    }
    if (hasInvalidDate(goalRace, plan.adaptations)) {
      return yield* refused(
        "invalid-date",
        "A date of the goal race or of an adaptation is not valid. Correct the plan.",
      );
    }
    const firstMonday = firstMondayOf(state);
    const refusal = raceRefusal(today, firstMonday, race.day);
    if (refusal !== null) {
      return yield* refused(refusal, RACE_REFUSALS[refusal]);
    }
    if (context.cpWatts === null) {
      return yield* refused("no-cp", "No critical power is known. Set one or record more runs.");
    }
    const runner = { cpWatts: context.cpWatts, wPrimeJoules, speedMps: context.speedMps };
    return { stored: plan, goalRace, race, firstMonday, runner };
  });

/**
 * The difference as text, with the totals that a screen shows. Two texts are
 * equal only when a write gives the plan and the runs of the dry run.
 */
const differenceText = (
  { context }: TrainingState,
  stored: PlanRecord,
  blockWeeks: ReadonlyArray<PlanBlockWeek>,
  weeks: ReadonlyArray<PlanWeekDiff>,
  addedIds: ReadonlyArray<string>,
  { added, changed, removed }: RunDifference,
): Effect.Effect<string, UserStoreError> =>
  encodeJsonField(JsonText, "generation.text", {
    rulesVersion: GENERATION_RULES_VERSION,
    planRevision: stored.revision,
    blockWeeks,
    weeks,
    added: Arr.map(added, ({ date, made }, index) => [
      addedIds[index],
      date,
      made.workout,
      made.totals,
    ]),
    changed: Arr.map(changed, ({ after, before }) => [
      before.revision,
      storedPlanRun(before, context),
      after.date,
      after.made.workout,
      after.made.totals,
    ]),
    removed: Arr.map(removed, (run) => [run.revision, storedPlanRun(run, context)]),
  });

/** Computes the plan of the runner for this moment. It writes nothing. */
const computeGeneration = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
): Effect.Effect<Generation, PlanRefusedError | UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const state = yield* readTraining(sql, nowMs);
    const { firstMonday, goalRace, race, runner, stored } = yield* requirePlannable(state);
    const { course, weeks: built } = yield* buildPlan(planInputOf(state, race, runner));
    const difference = differenceOf(
      state,
      Arr.flatMap(built, (week) => week.runs),
    );
    const revision = (stored.generation?.revision ?? 0) + 1;
    const blockWeeks = blockWeeksOf(state, built);
    const weeks = Arr.map(built, (week) => toWeekDiff(state, week));
    const addedIds = yield* idsOf(sql, revision, difference.added);
    const isStale = (yield* presentPlan(sql, stored)).generation?.stale ?? true;
    const runChanges =
      difference.added.length + difference.changed.length + difference.removed.length;
    return {
      state,
      goalRace,
      weeks,
      difference,
      addedIds,
      text: yield* differenceText(state, stored, blockWeeks, weeks, addedIds, difference),
      hasChange: isStale || runChanges > 0 || !Equal.equals(blockWeeks, stored.blockWeeks),
      plan: {
        ...stored,
        blockWeeks,
        updatedAt: nowMs,
        revision: stored.revision + 1,
        generation: {
          generatedAt: nowMs,
          rulesVersion: GENERATION_RULES_VERSION,
          revision,
          day: state.context.today,
          firstMonday: formatEpochDayToIsoDate(firstMonday),
          raceDate: goalRace.date,
          raceDistanceKm: goalRace.distanceKm,
          adaptations: stored.adaptations,
          course,
        },
      },
    };
  });

const insertRun = <R>(
  sql: UserStoreSql<R>,
  id: string,
  { date, made, slot }: SlottedPlanRun,
  nowMs: number,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    yield* sql.exec(
      `INSERT INTO scheduled_runs (
        id, date, source_json, workout_json, status, origin, locked, plan_slot,
        revision, created_at, updated_at, change_seq
      ) VALUES (?, ?, ?, ?, 'planned', 'plan', 0, ?, 1, ?, ?, ?)`,
      [
        id,
        date,
        yield* encodeJsonField(SourceJson, "generation.source", sourceOf(made)),
        yield* encodeJsonField(WorkoutJson, "generation.workout", made.workout),
        slot,
        nowMs,
        nowMs,
        changeSeq,
      ],
    );
  });

/** Gives a slot its new day and workout. A route of the old workout does not stay. */
const changeRun = <R>(
  sql: UserStoreSql<R>,
  id: string,
  { date, made }: SlottedPlanRun,
  nowMs: number,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    yield* sql.exec(
      `UPDATE scheduled_runs
       SET date = ?, source_json = ?, workout_id = NULL, workout_revision = NULL,
         workout_json = ?, route_id = NULL, revision = revision + 1, updated_at = ?, change_seq = ?
       WHERE id = ?`,
      [
        date,
        yield* encodeJsonField(SourceJson, "generation.source", sourceOf(made)),
        yield* encodeJsonField(WorkoutJson, "generation.workout", made.workout),
        nowMs,
        changeSeq,
        id,
      ],
    );
  });

/** Deletes a run and closes its identifier, as a delete of the runner does. */
const removeRun = <R>(
  sql: UserStoreSql<R>,
  id: string,
  nowMs: number,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    yield* sql.exec("DELETE FROM scheduled_runs WHERE id = ?", [id]);
    yield* sql.exec(
      "INSERT INTO deleted_scheduled_runs (id, deleted_at, change_seq) VALUES (?, ?, ?)",
      [id, nowMs, changeSeq],
    );
  });

/** Writes the difference and the plan with one change number, and gives the stored plan. */
const writeGeneration = <R>(
  sql: UserStoreSql<R>,
  { addedIds, difference, plan }: Generation,
  nowMs: number,
): Effect.Effect<PlanRecord, UserStoreError, R> =>
  Effect.gen(function* () {
    const changeSeq = yield* incrementChangeSeq(sql);
    for (const { id } of difference.removed) {
      yield* removeRun(sql, id, nowMs, changeSeq);
    }
    for (const { after, before } of difference.changed) {
      yield* changeRun(sql, before.id, after, nowMs, changeSeq);
    }
    for (const [id, run] of Arr.zip(addedIds, difference.added)) {
      yield* insertRun(sql, id, run, nowMs, changeSeq);
    }
    const written = { ...plan, changeSeq };
    yield* writePlan(sql, written);
    return written;
  });

const toResponse = <R>(
  sql: UserStoreSql<R>,
  generation: Generation,
  plan: PlanRecord,
  applyToken: string,
  applied: boolean,
): Effect.Effect<GeneratePlanResponse, UserStoreError, R> =>
  Effect.gen(function* () {
    const { addedIds, difference, goalRace, state, weeks } = generation;
    return {
      version: PLAN_ITEMS_VERSION,
      rulesVersion: GENERATION_RULES_VERSION,
      applied,
      applyToken,
      weeks,
      added: Arr.map(Arr.zip(addedIds, difference.added), ([id, run]) => toPlanRun(id, run)),
      changed: Arr.map(difference.changed, ({ after, before }) => ({
        before: storedPlanRun(before, state.context),
        after: toPlanRun(before.id, after),
      })),
      removed: Arr.map(difference.removed, (run) => storedPlanRun(run, state.context)),
      plan: { ...(yield* presentPlan(sql, plan)), goalRace },
      ...unreadableKey(state),
    };
  });

const tokenOf = (text: string): Effect.Effect<string, UserStoreError> =>
  sha256HexString(text).pipe(
    Effect.mapError(
      (error) => new UserStoreError({ operation: "generation.token", message: error.message }),
    ),
  );

const staleToken = (): PlanWriteError =>
  new PlanWriteError({
    code: "conflict",
    message: "The plan or the training changed since the dry run. Make a new dry run.",
  });

/**
 * Makes the plan of the runner. Without a token it writes nothing. With the
 * token of a dry run it writes the difference of that dry run, or conflicts
 * when the difference is no longer the same.
 *
 * The hash needs an asynchronous call, which must not run inside a storage
 * transaction. The write therefore computes the difference again in its own
 * transaction and compares it as text with the hashed one.
 */
export const generatePlan = <R>(
  sql: UserStoreSql<R>,
  applyToken: string | null,
  nowMs: number,
): Effect.Effect<
  GeneratePlanResponse,
  PlanRefusedError | PlanWriteError | UserStoreError | UserStoreMigrationError,
  R
> =>
  Effect.gen(function* () {
    const dryRun = yield* sql.transaction(computeGeneration(sql, nowMs));
    const token = yield* tokenOf(dryRun.text);
    if (applyToken === null) {
      const { hasChange, plan, state } = dryRun;
      const shown = hasChange || state.plan === null ? plan : state.plan;
      return yield* toResponse(sql, dryRun, shown, token, false);
    }
    if (applyToken !== token) {
      return yield* staleToken();
    }
    return yield* sql.transaction(
      Effect.gen(function* () {
        const generation = yield* computeGeneration(sql, nowMs);
        if (generation.text !== dryRun.text) {
          return yield* staleToken();
        }
        const { hasChange, state } = generation;
        const plan =
          hasChange || state.plan === null
            ? yield* writeGeneration(sql, generation, nowMs)
            : state.plan;
        return yield* toResponse(sql, generation, plan, token, true);
      }),
    );
  });

/** The workouts that fit a day of the runner, or `null` for a day before today. */
export const suggestForDay = <R>(
  sql: UserStoreSql<R>,
  date: string | null,
  nowMs: number,
): Effect.Effect<TodaySuggestionDocument | null, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const state = yield* sql.transaction(readTraining(sql, nowMs));
    const { context, dailyLoads } = state;
    const day = date ?? context.today;
    if (day < context.today) {
      return null;
    }
    const input = todayInputOf(state, epochDayOf(day));
    const { candidates, loadLeft } = yield* suggestToday(input);
    return {
      version: PLAN_ITEMS_VERSION,
      date: day,
      rulesVersion: GENERATION_RULES_VERSION,
      ...(dailyLoads.length === 0 || !isFormKnown(input) ? {} : { form: round(input.form, 10) }),
      ...(context.cpWatts === null || loadLeft === null
        ? {}
        : { weekLoadLeft: round(loadLeft, 10) }),
      candidates: yield* Effect.forEach(candidates, (candidate) =>
        Effect.map(stepsOf(candidate.workout, context), (steps) => ({
          source: {
            type: "template" as const,
            templateId: candidate.templateId,
            values: candidate.values,
          },
          workout: candidate.workout,
          steps,
          totals: candidate.totals,
          rule: candidate.rule,
        })),
      ),
      ...unreadableKey(state),
    };
  });

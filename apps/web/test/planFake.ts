/**
 * An API that keeps a training plan, saved workouts and scheduled runs, with
 * the write rules of the server: a write with an old revision gives 409, a
 * repeat of a stored write gives the stored state, and a batch is stored in
 * full or not at all. A test changes `plan`, `runs` and `workouts` as another
 * device does.
 */
import type { PlanRefusedError } from "@leveret/contract/Errors";
import {
  GeneratePlanRequest,
  type GeneratePlanResponse,
  type TodaySuggestionDocument,
} from "@leveret/contract/Generation";
import { PutTrainingPlanRequest, type TrainingPlan } from "@leveret/contract/Plan";
import {
  type ScheduledRun,
  ScheduledRunBatchRequest,
  type ScheduledRunOperation,
} from "@leveret/contract/ScheduledRuns";
import type { Workout } from "@leveret/contract/Workout";
import { PutWorkoutRequest, type SavedWorkout } from "@leveret/contract/Workouts";
import { instantiate } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type Answer, pending, type Received, samplePlan } from "./apiFake.ts";

/**
 * What happens to the next write: an answer, a failure, a stored write with a
 * failure or without an answer, a slow answer, or nothing.
 */
type NextWrite =
  | "answers"
  | "fails"
  | "loses the answer"
  | "stores in silence"
  | "waits"
  | "never arrives";

/** A deleted run, with the other runs of its day at that time. */
interface DeletedRun {
  readonly run: ScheduledRun;
  readonly dayRunIds: ReadonlyArray<string>;
}

/** A deleted workout. It keeps its identifier, so only a save that names its revision brings it back. */
type DeletedWorkout = Pick<SavedWorkout, "id" | "revision">;

export interface PlanServer {
  plan: TrainingPlan | null;
  /** The difference of the next generation. A change of its token is a change of the difference. */
  generation: GeneratePlanResponse;
  /** Why the server cannot make a plan, or `null` when it can. */
  refusal: PlanRefusedError["reason"] | null;
  /** The workouts for today. */
  candidates: TodaySuggestionDocument["candidates"];
  today: string;
  runs: ReadonlyArray<ScheduledRun>;
  /** The deleted runs. A put to one of them conflicts, and a restore brings it back. */
  deleted: ReadonlyArray<DeletedRun>;
  workouts: ReadonlyArray<SavedWorkout>;
  deletedWorkouts: ReadonlyArray<DeletedWorkout>;
  next: NextWrite;
  /** Tells if a read of the list gets an answer. */
  reads: boolean;
  /** Runs before the server handles a write, as a write of another tab that arrives first. */
  beforeWrite: () => void;
  /** Tells if a read of the scheduled runs gets no answer at all. */
  weekHangs: boolean;
  /** Tells if a read of the saved workouts gets no answer at all. */
  workoutsHang: boolean;
  readonly routes: Readonly<Record<string, (request: Received) => Answer>>;
}

const WAIT_MS = 1000;
const UPDATED_AT = 1_797_000_000_000;

export const workoutOf = (id: string, values: Readonly<Record<string, number>> = {}): Workout =>
  Effect.runSync(Effect.orDie(instantiate(id, values)));

/** A planned run of a template: 10 km and a load of 50. */
export const plannedRun = (
  id: string,
  date: string,
  templateId: string,
  change: Partial<ScheduledRun> = {},
): ScheduledRun => ({
  id,
  date,
  source: { type: "template", templateId, values: {} },
  workout: workoutOf(templateId),
  status: "planned",
  revision: 2,
  updatedAt: UPDATED_AT,
  changeSeq: 9,
  steps: [],
  totals: { seconds: 3000, distanceM: 10_000, load: 50.4 },
  ...change,
});

const down: Answer = {
  status: 500,
  body: { _tag: "@leveret/contract/InternalError", message: "Internal error." },
};
const conflict: Answer = {
  status: 409,
  body: { _tag: "@leveret/contract/ConflictError", message: "The document changed." },
};

const decodeBatch = (body: string) =>
  Effect.runSync(
    Effect.orDie(Schema.decodeEffect(Schema.fromJsonString(ScheduledRunBatchRequest))(body)),
  );
const decodeWorkout = (body: string) =>
  Effect.runSync(Effect.orDie(Schema.decodeEffect(Schema.fromJsonString(PutWorkoutRequest))(body)));

const withId = <A extends { readonly id: string }>(items: ReadonlyArray<A>, id: string): A | null =>
  Option.getOrNull(Arr.findFirst(items, (item) => item.id === id));

type PutRun = Extract<ScheduledRunOperation, { readonly type: "put" }>;

/** The workout of a source. */
const snapshotOf = (server: PlanServer, { run: { source } }: PutRun): Workout =>
  source.type === "template"
    ? workoutOf(source.templateId, source.values)
    : (withId(server.workouts, source.workoutId)?.workout ?? workoutOf("easy"));

/** Tells if a put changes nothing or only the status of the stored run. */
const isOnlyStatus = ({ run }: PutRun, stored: ScheduledRun): boolean =>
  run.link === undefined &&
  run.date === stored.date &&
  run.routeId === stored.routeId &&
  Equal.equals(run.source, stored.source);

/** The origin and the lock after a put. A put without `locked` locks a run of the plan. */
const originAfter = (
  put: PutRun,
  stored: ScheduledRun | null,
): Pick<ScheduledRun, "origin" | "locked"> => {
  const { locked } = put.run;
  const isLocked =
    stored?.origin === "plan"
      ? (locked ?? (isOnlyStatus(put, stored) ? stored.locked : true))
      : locked;
  return {
    ...(stored?.origin === undefined ? {} : { origin: stored.origin }),
    ...(isLocked === true ? { locked: true } : {}),
  };
};

/** The stored run after a put. */
const runAfter = (server: PlanServer, put: PutRun, stored: ScheduledRun | null): ScheduledRun => {
  const { date, source, routeId, status, link } = put.run;
  return {
    ...plannedRun(put.id, date, "easy"),
    source,
    workout: snapshotOf(server, put),
    status: link?.type === "run" ? "done" : status,
    revision: (stored?.revision ?? 0) + 1,
    ...originAfter(put, stored),
    ...(routeId === undefined ? {} : { routeId }),
    ...(link?.type === "run" ? { runId: link.runId } : {}),
  };
};

const sameRun = (left: ScheduledRun, right: ScheduledRun): boolean =>
  left.date === right.date &&
  left.status === right.status &&
  left.routeId === right.routeId &&
  left.runId === right.runId &&
  (left.locked ?? false) === (right.locked ?? false) &&
  Equal.equals(left.source, right.source);

type RestoreRun = Extract<ScheduledRunOperation, { readonly type: "restore" }>;

/** The runs after a restore, or `null` when the deleted run has another revision or lost its place. */
const restored = (
  server: PlanServer,
  runs: ReadonlyArray<ScheduledRun>,
  { id, baseRevision }: RestoreRun,
): ReadonlyArray<ScheduledRun> | null => {
  if (withId(runs, id) !== null) {
    return runs;
  }
  const kept = Option.getOrNull(Arr.findFirst(server.deleted, ({ run }) => run.id === id));
  if (kept === null || kept.run.revision !== baseRevision) {
    return null;
  }
  const { run, dayRunIds } = kept;
  const isTaken = Arr.some(
    runs,
    (other) => other.date === run.date && !Arr.contains(dayRunIds, other.id),
  );
  return isTaken ? null : [...runs, { ...run, revision: run.revision + 1 }];
};

/** The runs after a put, or `null` for a deleted run and for an old revision. */
const putIn = (
  server: PlanServer,
  runs: ReadonlyArray<ScheduledRun>,
  put: PutRun,
): ReadonlyArray<ScheduledRun> | null => {
  if (Arr.some(server.deleted, ({ run }) => run.id === put.id)) {
    return null;
  }
  const stored = withId(runs, put.id);
  const next = runAfter(server, put, stored);
  if (stored !== null && sameRun(stored, next)) {
    return runs;
  }
  return stored?.revision === put.run.baseRevision
    ? [...Arr.filter(runs, ({ id }) => id !== put.id), next]
    : null;
};

/** The runs after one operation, or `null` for a write with an old revision. */
const applied = (
  server: PlanServer,
  runs: ReadonlyArray<ScheduledRun>,
  operation: ScheduledRunOperation,
): ReadonlyArray<ScheduledRun> | null => {
  switch (operation.type) {
    case "put":
      return putIn(server, runs, operation);
    case "restore":
      return restored(server, runs, operation);
    case "delete": {
      const stored = withId(runs, operation.id);
      return stored === null || stored.revision === operation.baseRevision
        ? Arr.filter(runs, ({ id }) => id !== operation.id)
        : null;
    }
  }
};

/** Gives the answer of a write that `store` keeps, as `next` tells. */
const write = (server: PlanServer, store: () => Answer): Answer => {
  server.beforeWrite();
  const { next } = server;
  server.next = "answers";
  if (next === "fails" || next === "never arrives") {
    return next === "fails" ? down : pending;
  }
  const answer = store();
  switch (next) {
    case "loses the answer":
      return down;
    case "stores in silence":
      return pending;
    case "waits":
      return { ...answer, delay: WAIT_MS };
    default:
      return answer;
  }
};

/** Stores the runs of the week. A run that is not in them counts as deleted. */
export const keepRuns = (server: PlanServer, runs: ReadonlyArray<ScheduledRun>): void => {
  const isGone = (run: ScheduledRun): boolean => withId(runs, run.id) === null;
  server.deleted = [
    ...Arr.filter(server.deleted, ({ run }) => isGone(run)),
    ...Arr.map(Arr.filter(server.runs, isGone), (run) => ({
      run,
      dayRunIds: Arr.map(
        Arr.filter(runs, ({ date }) => date === run.date),
        ({ id }) => id,
      ),
    })),
  ];
  server.runs = runs;
};

const batch = (server: PlanServer, body: string): Answer => {
  const runs = Arr.reduce(
    decodeBatch(body).operations,
    server.runs,
    (after: ReadonlyArray<ScheduledRun> | null, operation) =>
      after === null ? null : applied(server, after, operation),
  );
  if (runs === null) {
    return conflict;
  }
  const deletedIds = Arr.map(
    Arr.filter(server.runs, ({ id }) => withId(runs, id) === null),
    ({ id }) => id,
  );
  keepRuns(server, runs);
  return { status: 200, body: { version: 1, runs, deletedIds, changeSeq: 12 } };
};

const workoutAnswer = (workout: SavedWorkout): Answer => ({
  status: 200,
  body: { version: 1, workout, updatedScheduledRunIds: [] },
});

const contentOf = ({ workout, templateId, autoName }: Partial<SavedWorkout>) => ({
  workout,
  templateId,
  autoName,
});

/** The template that a save without a template keeps. */
const keptTemplate = (stored: SavedWorkout | null): Pick<SavedWorkout, "templateId"> =>
  stored?.templateId === undefined ? {} : { templateId: stored.templateId };

/** The revision that a save must name, also after a delete. It is absent for a new workout. */
const workoutRevision = (server: PlanServer, id: string): number | undefined =>
  Option.getOrUndefined(
    Arr.findFirst([...server.workouts, ...server.deletedWorkouts], (item) => item.id === id),
  )?.revision;

const putWorkout = (server: PlanServer, id: string, body: string): Answer => {
  const { baseRevision, ...request } = decodeWorkout(body);
  const stored = withId(server.workouts, id);
  const content = { ...keptTemplate(stored), ...request };
  // The API stores nothing for a repeat of the stored content.
  if (stored !== null && Equal.equals(contentOf(stored), contentOf(content))) {
    return workoutAnswer(stored);
  }
  if (workoutRevision(server, id) !== baseRevision) {
    return conflict;
  }
  const saved: SavedWorkout = {
    id,
    ...content,
    revision: (baseRevision ?? 0) + 1,
    updatedAt: UPDATED_AT,
    deleted: false,
    changeSeq: 9,
  };
  server.workouts = [...Arr.filter(server.workouts, (item) => item.id !== id), saved];
  server.deletedWorkouts = Arr.filter(server.deletedWorkouts, (item) => item.id !== id);
  return workoutAnswer(saved);
};

/** Deletes a stored workout. */
export const removeWorkout = (server: PlanServer, id: string): void => {
  const stored = withId(server.workouts, id);
  if (stored !== null) {
    server.workouts = Arr.filter(server.workouts, (item) => item.id !== id);
    server.deletedWorkouts = [...server.deletedWorkouts, { id, revision: stored.revision + 1 }];
  }
};

const deleteWorkout = (server: PlanServer, id: string, query: string): Answer => {
  const stored = withId(server.workouts, id);
  const baseRevision = Number(new URLSearchParams(query).get("baseRevision"));
  if (stored !== null && stored.revision !== baseRevision) {
    return conflict;
  }
  removeWorkout(server, id);
  return { status: 200, body: { version: 1, deletedWorkoutId: id, changeSeq: 12 } };
};

/** The answer of a read or a write of the plan. */
const planAnswer = (plan: TrainingPlan | null): Answer => ({
  status: 200,
  body: { version: 1, plan },
});

const hasContent = (
  stored: TrainingPlan,
  next: Pick<TrainingPlan, "goalRace" | "blockWeeks" | "adaptations">,
): boolean =>
  Equal.equals(stored.goalRace, next.goalRace) &&
  Equal.equals(stored.blockWeeks, next.blockWeeks) &&
  Equal.equals(stored.adaptations, next.adaptations);

const putPlan = (server: PlanServer, body: string): Answer => {
  const { baseRevision, ...next } = Effect.runSync(
    Effect.orDie(Schema.decodeEffect(Schema.fromJsonString(PutTrainingPlanRequest))(body)),
  );
  const stored = server.plan;
  if (stored !== null && hasContent(stored, next)) {
    return planAnswer(stored);
  }
  if (baseRevision !== undefined && baseRevision !== (stored?.revision ?? 0)) {
    return conflict;
  }
  server.plan = {
    ...stored,
    ...next,
    updatedAt: UPDATED_AT,
    changeSeq: 9,
    revision: (stored?.revision ?? 0) + 1,
  };
  return planAnswer(server.plan);
};

/** The difference of a plan that the server stored: nothing is left to change, and the token is new. */
export const withoutDifference = (
  generation: GeneratePlanResponse,
  plan: TrainingPlan,
): GeneratePlanResponse => ({
  ...generation,
  applyToken: `${generation.applyToken}-next`,
  weeks: Arr.map(generation.weeks, (week) => ({
    ...week,
    loadBefore: week.loadAfter,
    longKmBefore: week.longKmAfter,
    runsBefore: week.runsAfter,
  })),
  added: [],
  changed: [],
  removed: [],
  plan: { ...plan, goalRace: generation.plan.goalRace },
});

/**
 * A dry run without a token. With the token of the difference, the server
 * stores its plan. A token works one time, because the stored plan gives
 * another difference.
 */
const generate = (server: PlanServer, body: string): Answer => {
  const { applyToken } = Effect.runSync(
    Effect.orDie(Schema.decodeEffect(Schema.fromJsonString(GeneratePlanRequest))(body)),
  );
  if (server.refusal !== null) {
    return {
      status: 400,
      body: {
        _tag: "@leveret/contract/PlanRefusedError",
        reason: server.refusal,
        message: "The server cannot make a plan.",
      },
    };
  }
  if (applyToken === undefined) {
    return { status: 200, body: server.generation };
  }
  if (applyToken !== server.generation.applyToken) {
    return conflict;
  }
  server.plan = {
    ...server.generation.plan,
    revision: (server.plan?.revision ?? 0) + 1,
    generation: {
      generatedAt: UPDATED_AT,
      rulesVersion: "rules-v1",
      revision: (server.plan?.generation?.revision ?? 0) + 1,
      stale: false,
    },
  };
  const { generation } = server;
  server.generation = withoutDifference(generation, server.plan);
  return { status: 200, body: { ...generation, applied: true, plan: server.plan } };
};

/** A difference that gives the first week of the sample plan more load and one new run. */
const sampleGeneration: GeneratePlanResponse = {
  version: 1,
  rulesVersion: "rules-v1",
  applied: false,
  applyToken: "token-1",
  weeks: [
    {
      weekStart: "2026-12-21",
      phase: "base",
      loadBefore: 310,
      loadAfter: 336,
      longKmBefore: 0,
      longKmAfter: 14.2,
      runsBefore: 3,
      runsAfter: 4,
      kept: 1,
      fitnessRise: 1.4,
    },
  ],
  added: [
    {
      id: "plan-new",
      date: "2026-12-27",
      source: { type: "template", templateId: "long", values: {} },
      name: "Long run",
      family: "long",
      totals: { seconds: 5400, distanceM: 14_200, load: 92 },
    },
  ],
  changed: [],
  removed: [],
  plan: {
    ...samplePlan,
    revision: (samplePlan.revision ?? 0) + 1,
    goalRace: samplePlan.goalRace ?? {
      name: "Race",
      date: "2027-03-07",
      distanceKm: 10,
      targetMinSec: 2400,
      targetMaxSec: 2400,
    },
    blockWeeks: Arr.map(samplePlan.blockWeeks, (week) =>
      week.weekNumber === 2 ? { ...week, loadBudget: 336, longRunKm: 14.2 } : week,
    ),
  },
};

/** The runs of the range of a request. */
const listed = (server: PlanServer, query: string): ReadonlyArray<ScheduledRun> => {
  const range = new URLSearchParams(query);
  return Arr.filter(
    server.runs,
    ({ date }) => date >= (range.get("from") ?? "") && date <= (range.get("to") ?? "9"),
  );
};

/** The identifier at the end of a URL. */
const idOf = Str.replace(/^.*\//u, "");

export const planServer = (
  runs: ReadonlyArray<ScheduledRun>,
  workouts: ReadonlyArray<SavedWorkout> = [],
): PlanServer => {
  const server: PlanServer = {
    plan: samplePlan,
    generation: sampleGeneration,
    refusal: null,
    candidates: [],
    today: "2026-12-22",
    runs,
    deleted: [],
    workouts,
    deletedWorkouts: [],
    next: "answers",
    reads: true,
    beforeWrite: () => undefined,
    weekHangs: false,
    workoutsHang: false,
    routes: {
      "GET /plan": () => (server.reads ? planAnswer(server.plan) : down),
      "PUT /plan": ({ body }) => write(server, () => putPlan(server, body)),
      "POST /plan/generate": ({ body }) => write(server, () => generate(server, body)),
      "POST /workouts/today": () =>
        server.reads
          ? {
              status: 200,
              body: {
                version: 1,
                date: server.today,
                rulesVersion: "rules-v1",
                candidates: server.candidates,
              },
            }
          : down,
      "/scheduled-runs": ({ query }) =>
        server.weekHangs
          ? pending
          : server.reads
            ? {
                status: 200,
                body: {
                  version: 1,
                  today: server.today,
                  timeZone: "UTC",
                  cpWatts: 288,
                  runs: listed(server, query),
                },
              }
            : down,
      "/workouts": () =>
        server.workoutsHang
          ? pending
          : server.reads
            ? { status: 200, body: { version: 1, workouts: server.workouts } }
            : down,
      "POST /scheduled-runs/batch": ({ body }) => write(server, () => batch(server, body)),
      "PUT /workouts/*": ({ url, body }) =>
        write(server, () => putWorkout(server, idOf(url), body)),
      "DELETE /workouts/*": ({ url, query }) =>
        write(server, () => deleteWorkout(server, idOf(url), query)),
    },
  };
  return server;
};

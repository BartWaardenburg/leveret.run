/**
 * An API that keeps saved workouts and scheduled runs, with the write rules
 * of the server: a write with an old revision gives 409, a repeat of a stored
 * write gives the stored state, and a batch is stored in full or not at all.
 * A test changes `runs` and `workouts` as another device does.
 */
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
import { type Answer, pending, type Received } from "./apiFake.ts";

/** What happens to the next write: an answer, a failure, a stored write without an answer, a slow answer, or nothing. */
type NextWrite = "answers" | "fails" | "loses the answer" | "waits" | "never arrives";

export interface PlanServer {
  today: string;
  runs: ReadonlyArray<ScheduledRun>;
  workouts: ReadonlyArray<SavedWorkout>;
  next: NextWrite;
  /** Tells if a read of the list gets an answer. */
  reads: boolean;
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

/** The stored run after a put. */
const runAfter = (server: PlanServer, put: PutRun, stored: ScheduledRun | null): ScheduledRun => {
  const { date, source, routeId, status, link } = put.run;
  return {
    ...plannedRun(put.id, date, "easy"),
    source,
    workout: snapshotOf(server, put),
    status: link?.type === "run" ? "done" : status,
    revision: (stored?.revision ?? 0) + 1,
    ...(routeId === undefined ? {} : { routeId }),
    ...(link?.type === "run" ? { runId: link.runId } : {}),
  };
};

const sameRun = (left: ScheduledRun, right: ScheduledRun): boolean =>
  left.date === right.date &&
  left.status === right.status &&
  left.routeId === right.routeId &&
  left.runId === right.runId &&
  Equal.equals(left.source, right.source);

/** The runs after one operation, or `null` for a write with an old revision. */
const applied = (
  server: PlanServer,
  runs: ReadonlyArray<ScheduledRun>,
  operation: ScheduledRunOperation,
): ReadonlyArray<ScheduledRun> | null => {
  const stored = withId(runs, operation.id);
  const others = Arr.filter(runs, ({ id }) => id !== operation.id);
  if (operation.type === "delete") {
    return stored === null || stored.revision === operation.baseRevision ? others : null;
  }
  const next = runAfter(server, operation, stored);
  if (stored !== null && sameRun(stored, next)) {
    return runs;
  }
  return stored?.revision === operation.run.baseRevision ? [...others, next] : null;
};

/** Gives the answer of a write that `store` keeps, as `next` tells. */
const write = (server: PlanServer, store: () => Answer): Answer => {
  const { next } = server;
  server.next = "answers";
  if (next === "fails" || next === "never arrives") {
    return next === "fails" ? down : pending;
  }
  const answer = store();
  return next === "loses the answer"
    ? down
    : next === "waits"
      ? { ...answer, delay: WAIT_MS }
      : answer;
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
  server.runs = runs;
  return { status: 200, body: { version: 1, runs, deletedIds: [], changeSeq: 12 } };
};

const putWorkout = (server: PlanServer, id: string, body: string): Answer => {
  const { workout, autoName, templateId, baseRevision } = decodeWorkout(body);
  const stored = withId(server.workouts, id);
  const isRepeat = stored !== null && Equal.equals(stored.workout, workout);
  if (!isRepeat && stored?.revision !== baseRevision) {
    return conflict;
  }
  const saved: SavedWorkout = {
    id,
    workout,
    autoName,
    ...(templateId === undefined ? {} : { templateId }),
    revision: isRepeat ? stored.revision : (stored?.revision ?? 0) + 1,
    updatedAt: UPDATED_AT,
    deleted: false,
    changeSeq: 9,
  };
  server.workouts = [...Arr.filter(server.workouts, (item) => item.id !== id), saved];
  return { status: 200, body: { version: 1, workout: saved, updatedScheduledRunIds: [] } };
};

/** The runs of the range of a request. */
const listed = (server: PlanServer, query: string): ReadonlyArray<ScheduledRun> => {
  const range = new URLSearchParams(query);
  return Arr.filter(
    server.runs,
    ({ date }) => date >= (range.get("from") ?? "") && date <= (range.get("to") ?? "9"),
  );
};

export const planServer = (
  runs: ReadonlyArray<ScheduledRun>,
  workouts: ReadonlyArray<SavedWorkout> = [],
): PlanServer => {
  const server: PlanServer = {
    today: "2026-12-22",
    runs,
    workouts,
    next: "answers",
    reads: true,
    routes: {
      "/scheduled-runs": ({ query }) =>
        server.reads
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
        server.reads ? { status: 200, body: { version: 1, workouts: server.workouts } } : down,
      "POST /scheduled-runs/batch": ({ body }) => write(server, () => batch(server, body)),
      "PUT /workouts/*": ({ url, body }) =>
        write(server, () => putWorkout(server, Str.replace(/^.*\//u, "")(url), body)),
    },
  };
  return server;
};

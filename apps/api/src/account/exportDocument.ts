/**
 * The JSON document of the account export. Each row of an exported table is
 * in the document or in `unreadable`, so one bad row never stops the export
 * and never goes out of sight.
 */
import { ACCOUNT_DOCUMENT_VERSION, type AccountExportDocument } from "@leveret/contract/Account";
import {
  ExportedPlan,
  ExportedRun,
  type ExportedRunFile,
  ExportedScheduledRun,
  ExportedStretch,
  ExportedWorkout,
  type UnreadableRow,
  type UntrimmedRunSummary,
} from "@leveret/contract/AccountExport";
import { SavedRoute } from "@leveret/contract/Routes";
import { UserSettings } from "@leveret/contract/Settings";
import { Shoe } from "@leveret/contract/Shoes";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { toRunSummary } from "../http/documents.ts";
import { DEFAULT_USER_SETTINGS } from "../userStore/entities.ts";
import type { ChildRow, ExportRows } from "../userStore/exportRows.ts";
import type {
  ExportSource,
  OriginalRunSummary,
  StoredList,
  StoredRun,
} from "../userStore/schema.ts";
import { storedRange } from "../userStore/stretchMatching.ts";
import type { ArchiveList, ExportFiles } from "./exportFiles.ts";

/** The items of one table that pass, and the rows of the table that do not. */
interface Checked<A> {
  readonly values: ReadonlyArray<A>;
  readonly unreadable: ReadonlyArray<UnreadableRow>;
}

const unreadableOf = (table: string, ids: ReadonlyArray<string>): ReadonlyArray<UnreadableRow> =>
  Arr.map(ids, (id) => ({ table, id }));

/** Checks the items of a table after `toValue` against `isValid`. */
const check = <Item extends { readonly id: string }, A>(
  table: string,
  { items, unreadableIds }: StoredList<Item>,
  isValid: (value: unknown) => value is A,
  toValue: (item: Item) => unknown = (item) => item,
): Checked<A> => {
  const values: Array<A> = [];
  const failed: Array<string> = [];
  for (const item of items) {
    const value = toValue(item);
    if (isValid(value)) {
      values.push(value);
    } else {
      failed.push(item.id);
    }
  }
  return { values, unreadable: unreadableOf(table, [...unreadableIds, ...failed]) };
};

/** A table with one row as a table whose row has the identifier 1. */
const single = <A>({ items, unreadableIds }: StoredList<A>) => ({
  items: Arr.map(items, (value) => ({ id: "1", value })),
  unreadableIds,
});

/** The rows of a table that another item shows and that are not in the document. */
const childrenOutside = (
  table: string,
  { items, unreadableIds }: StoredList<ChildRow<unknown>>,
  parents: ReadonlyArray<{ readonly id: string }>,
): ReadonlyArray<UnreadableRow> => {
  const shown = new Set(Arr.map(parents, ({ id }) => id));
  const outside = Arr.filter(items, ({ parentId }) => !shown.has(parentId));
  return unreadableOf(table, [...unreadableIds, ...Arr.map(outside, ({ id }) => id)]);
};

/** A key with its value, or no key for `null`. */
const optional = <K extends string, A>(
  key: K,
  value: A | null,
): { readonly [P in K]?: A } | Record<never, never> => (value === null ? {} : { [key]: value });

const untrimmed = (summary: OriginalRunSummary): UntrimmedRunSummary => ({
  durationSec: summary.durationSec,
  distanceM: summary.distanceM,
  ...optional("averagePowerW", summary.averagePowerW),
  ...optional("maxPowerW", summary.maxPowerW),
  ...optional("averageHeartRateBpm", summary.averageHeartRateBpm),
  ...optional("maxHeartRateBpm", summary.maxHeartRateBpm),
  ...optional("averageSpeedMps", summary.averageSpeedMps),
  ...optional("averageCadenceSpm", summary.averageCadenceSpm),
  ...optional("elevationGainM", summary.elevationGainM),
  ...optional("decouplingPct", summary.decouplingPct),
  ...optional("efficiencyWPerBpm", summary.efficiencyWPerBpm),
});

/** The files of a run whose size is known. `lostFiles` names the others. */
const toContractFiles = ({ files }: ExportFiles[number]): ReadonlyArray<ExportedRunFile> =>
  Arr.flatMap(files, ({ bytes, format, kind, name, sha256 }) =>
    bytes === null
      ? []
      : [{ kind, name, sha256, bytes, ...(format === undefined ? {} : { format }) }],
  );

/** The files that are gone and whose size the store does not have. */
const lostFiles = (runs: ExportFiles): ReadonlyArray<UnreadableRow> =>
  Arr.flatMap(runs, ({ files, runId }) =>
    Arr.map(
      Arr.filter(files, ({ bytes }) => bytes === null),
      ({ kind }) => ({ table: "run_files", id: `${runId}/${kind}` }),
    ),
  );

type RunColumns = ExportRows["runColumns"]["items"][number];

/** The keys of a run from its own row that only the export shows. */
const ownKeys = (run: StoredRun, columns: RunColumns) => ({
  ...(run.trimStartSec === null || run.trimEndSec === null
    ? {}
    : { trim: { startSec: run.trimStartSec, endSec: run.trimEndSec } }),
  ...(run.originalSummary === null ? {} : { untrimmed: untrimmed(run.originalSummary) }),
  ...(columns.race_choice === null ? {} : { raceChoice: columns.race_choice === "yes" }),
  ...optional("loadBase", columns.load_base),
});

/** The values of the rows for one run, or no key without a row. */
const childKey = <A>(
  key: "bestEfforts" | "stepResults",
  rows: ReadonlyArray<ChildRow<A>> | undefined,
) => (rows === undefined ? {} : { [key]: Arr.map(rows, ({ value }) => value) });

const byId = <A extends { readonly id: string }>({
  items,
}: StoredList<A>): ReadonlyMap<string, A> => new Map(Arr.map(items, (item) => [item.id, item]));

const checkRuns = ({ rows, runs }: ExportSource, files: ExportFiles): Checked<ExportedRun> => {
  const filesOf = new Map(Arr.map(files, (run) => [run.runId, toContractFiles(run)]));
  const effortsOf = Arr.groupBy(rows.bestEfforts.items, ({ parentId }) => parentId);
  const stepsOf = Arr.groupBy(rows.stepResults.items, ({ parentId }) => parentId);
  const columnsOf = byId(rows.runColumns);
  return check("runs", runs, Schema.is(ExportedRun), (run) => {
    const columns = columnsOf.get(run.id);
    return columns === undefined
      ? null
      : {
          ...toRunSummary(run),
          files: filesOf.get(run.id) ?? [],
          ...childKey("stepResults", stepsOf[run.id]),
          ...childKey("bestEfforts", effortsOf[run.id]),
          ...ownKeys(run, columns),
        };
  });
};

const checkStretches = ({ rows, stretches }: ExportSource): Checked<ExportedStretch> => {
  const columnsOf = byId(rows.stretchColumns);
  return check("stretches", stretches, Schema.is(ExportedStretch), (stretch) => {
    const columns = columnsOf.get(stretch.id);
    if (columns === undefined) {
      return stretch;
    }
    const range = storedRange(columns.source_start_sec, columns.source_end_sec);
    const runId = columns.source_run_id;
    return {
      ...stretch,
      ...optional("line", columns.line),
      ...optional("source", runId === null || range === null ? null : { runId, ...range }),
    };
  });
};

const checkWorkouts = ({ rows, workouts }: ExportSource): Checked<ExportedWorkout> => {
  const columnsOf = byId(rows.workoutColumns);
  return check("workouts", workouts, Schema.is(ExportedWorkout), (workout) => {
    const columns = columnsOf.get(workout.id);
    return {
      ...workout,
      ...optional("createdAt", columns?.created_at ?? null),
      ...optional("deletedAt", columns?.deleted_at ?? null),
    };
  });
};

const checkScheduledRuns = ({
  rows,
  scheduledRuns,
}: ExportSource): Checked<ExportedScheduledRun> => {
  const columnsOf = byId(rows.scheduledRunColumns);
  return check("scheduled_runs", scheduledRuns, Schema.is(ExportedScheduledRun), (run) => {
    const columns = columnsOf.get(run.id);
    return {
      ...run,
      ...optional("createdAt", columns?.created_at ?? null),
      ...optional("planSlot", columns?.plan_slot ?? null),
    };
  });
};

/** Builds the export of the data in `source`, with the files and the archives of its runs. */
export const toExportDocument = (
  source: ExportSource,
  files: ExportFiles,
  archives: ArchiveList,
  exportedAt: string,
): AccountExportDocument => {
  const { rows } = source;
  const runs = checkRuns(source, files);
  const shoes = check("shoes", source.shoes, Schema.is(Shoe));
  const routes = check("routes", source.routes, Schema.is(SavedRoute));
  const stretches = checkStretches(source);
  const workouts = checkWorkouts(source);
  const scheduledRuns = checkScheduledRuns(source);
  const plan = check(
    "training_plan",
    single(source.plan),
    Schema.is(ExportedPlan),
    ({ value }) => value,
  );
  const settings = check(
    "user_settings",
    single(source.settings),
    Schema.is(UserSettings),
    ({ value }) => value,
  );
  return {
    version: ACCOUNT_DOCUMENT_VERSION,
    exportedAt,
    settings: settings.values[0] ?? DEFAULT_USER_SETTINGS,
    shoes: shoes.values,
    routes: routes.values,
    stretches: stretches.values,
    plan: plan.values[0] ?? null,
    runs: runs.values,
    trashedRuns: source.trashedRuns.items,
    workouts: workouts.values,
    scheduledRuns: scheduledRuns.values,
    removedScheduledRuns: rows.removedRuns.items,
    predictions: rows.predictions.items,
    criticalPowerHistory: rows.criticalPower.items,
    criticalPowerSettings: rows.criticalPowerSettings.items,
    ...archives,
    unreadable: [
      ...runs.unreadable,
      ...childrenOutside("run_step_results", rows.stepResults, runs.values),
      ...childrenOutside("run_best_powers", rows.bestPowers, runs.values),
      ...childrenOutside("best_efforts", rows.bestEfforts, runs.values),
      ...lostFiles(files),
      ...unreadableOf("deleted_runs", source.trashedRuns.unreadableIds),
      ...shoes.unreadable,
      ...routes.unreadable,
      ...stretches.unreadable,
      ...childrenOutside("stretch_attempts", rows.stretchAttempts, stretches.values),
      ...workouts.unreadable,
      ...scheduledRuns.unreadable,
      ...unreadableOf("removed_scheduled_runs", rows.removedRuns.unreadableIds),
      ...plan.unreadable,
      ...settings.unreadable,
      ...unreadableOf("cp_history", rows.criticalPower.unreadableIds),
      ...unreadableOf("cp_settings", rows.criticalPowerSettings.unreadableIds),
      ...unreadableOf("predictions", rows.predictions.unreadableIds),
    ],
  };
};

/**
 * The JSON document of the account export. Each item must pass its contract
 * schema. An item that does not pass leaves its list and appears in
 * `unreadable`, so one bad row never stops the export.
 */
import { ACCOUNT_DOCUMENT_VERSION, type AccountExportDocument } from "@leveret/contract/Account";
import {
  type ExportArchive,
  ExportedCriticalPower,
  ExportedCriticalPowerSetting,
  ExportedRoute,
  ExportedRun,
  type ExportedRunFile,
  type UnreadableRow,
  type UntrimmedRunSummary,
} from "@leveret/contract/AccountExport";
import { TrainingPlan } from "@leveret/contract/Plan";
import { PredictionPoint } from "@leveret/contract/Prediction";
import { RunStepResult } from "@leveret/contract/Runs";
import { StoredScheduledRun } from "@leveret/contract/ScheduledRuns";
import { UserSettings } from "@leveret/contract/Settings";
import { Shoe } from "@leveret/contract/Shoes";
import { PersonalStretch } from "@leveret/contract/Stretches";
import { SavedWorkout } from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { toRunSummary } from "../http/documents.ts";
import { toPredictionPoint } from "../prediction/document.ts";
import { DEFAULT_USER_SETTINGS } from "../userStore/entities.ts";
import type { ItemTable } from "../userStore/exportRows.ts";
import type { ExportSource, OriginalRunSummary, StoredRun } from "../userStore/schema.ts";
import type { RunFiles } from "./exportFiles.ts";

/** An item with the identifier of its row. */
interface Item {
  readonly id: string;
  readonly value: unknown;
}

/** The items of one table that pass, and the rows of the table that do not. */
interface Checked<A> {
  readonly values: ReadonlyArray<A>;
  readonly unreadable: ReadonlyArray<UnreadableRow>;
}

/** Checks the items against `isValid`. `ids` has each row of the table, also one that did not read. */
const check = <A>(
  isValid: (value: unknown) => value is A,
  table: string,
  items: ReadonlyArray<Item>,
  ids: ReadonlyArray<string>,
): Checked<A> => {
  const values: Array<A> = [];
  const passed = new Set<string>();
  for (const { id, value } of items) {
    if (isValid(value)) {
      values.push(value);
      passed.add(id);
    }
  }
  return {
    values,
    unreadable: Arr.map(
      Arr.filter(ids, (id) => !passed.has(id)),
      (id) => ({ table, id }),
    ),
  };
};

const byId = <A extends { readonly id: string }>(rows: ReadonlyArray<A>): ReadonlyArray<Item> =>
  Arr.map(rows, (value) => ({ id: value.id, value }));

/** A key with its value, or no key for `null`. */
const optional = <K extends string>(
  key: K,
  value: number | null,
): { readonly [P in K]?: number } | Record<never, never> =>
  value === null ? {} : { [key]: value };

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

const toContractFile = ({
  bytes,
  format,
  kind,
  name,
  sha256,
}: ExportedRunFile): ExportedRunFile => ({
  kind,
  name,
  sha256,
  bytes,
  ...(format === undefined ? {} : { format }),
});

/** A run with the keys that only the export shows. */
const exportedRun = (
  run: StoredRun,
  files: ReadonlyArray<ExportedRunFile>,
  bestEfforts: ExportSource["rows"]["bestEfforts"],
  raceChoice: string | undefined,
): ExportedRun => {
  const stepResults = Arr.filter(run.stepResults, Schema.is(RunStepResult));
  return {
    ...toRunSummary(run),
    files: Arr.map(files, toContractFile),
    ...(stepResults.length === 0 ? {} : { stepResults }),
    ...(bestEfforts.length === 0 ? {} : { bestEfforts }),
    ...(run.trimStartSec === null || run.trimEndSec === null
      ? {}
      : { trim: { startSec: run.trimStartSec, endSec: run.trimEndSec } }),
    ...(run.originalSummary === null ? {} : { untrimmed: untrimmed(run.originalSummary) }),
    ...(raceChoice === undefined ? {} : { raceChoice: raceChoice === "yes" }),
  };
};

const valuesById = (
  rows: ReadonlyArray<{ readonly id: string; readonly value: string }>,
): ReadonlyMap<string, string> => new Map(Arr.map(rows, ({ id, value }) => [id, value]));

const checkRuns = (
  { rows, runs }: ExportSource,
  files: ReadonlyArray<RunFiles>,
  ids: ReadonlyArray<string>,
): Checked<ExportedRun> => {
  const filesOf = new Map(Arr.map(files, (run) => [run.runId, run.files]));
  const effortsOf = Arr.groupBy(rows.bestEfforts, ({ runId }) => runId);
  const raceChoices = valuesById(rows.raceChoices);
  const items = Arr.map(runs, (run) => ({
    id: run.id,
    value: exportedRun(
      run,
      filesOf.get(run.id) ?? [],
      effortsOf[run.id] ?? [],
      raceChoices.get(run.id),
    ),
  }));
  return check(Schema.is(ExportedRun), "runs", items, ids);
};

const checkRoutes = (
  { rows, routes }: ExportSource,
  ids: ReadonlyArray<string>,
): Checked<ExportedRoute> => {
  const preferences = valuesById(rows.routePreferences);
  const items = Arr.map(routes, (route) => {
    const preference = preferences.get(route.id);
    return {
      id: route.id,
      value: { ...route, ...(preference === undefined ? {} : { preference }) },
    };
  });
  return check(Schema.is(ExportedRoute), "routes", items, ids);
};

const checkCriticalPower = ({
  criticalPower,
}: ExportSource["rows"]): Checked<ExportedCriticalPower> =>
  check(
    Schema.is(ExportedCriticalPower),
    "cp_history",
    Arr.map(criticalPower, (row) => ({
      id: row.id,
      value: {
        date: row.date,
        runId: row.run_id,
        ...optional("leveretCpWatts", row.leveret_cp_watts),
        ...optional("wPrimeJoules", row.w_prime_joules),
        ...optional("strydCpWatts", row.stryd_cp_watts),
      },
    })),
    Arr.map(criticalPower, ({ id }) => id),
  );

const checkCriticalPowerSettings = ({
  criticalPowerSettings,
}: ExportSource["rows"]): Checked<ExportedCriticalPowerSetting> =>
  check(
    Schema.is(ExportedCriticalPowerSetting),
    "cp_settings",
    Arr.map(criticalPowerSettings, (row) => ({
      id: row.date,
      value: {
        date: row.date,
        cpMode: row.cp_mode,
        ...optional("manualCpWatts", row.manual_cp_watts),
      },
    })),
    Arr.map(criticalPowerSettings, ({ date }) => date),
  );

/** A table with one row as a list of one item. */
const single = (value: unknown): ReadonlyArray<Item> =>
  value === null ? [] : [{ id: "1", value }];

/** Builds the export of the data in `source`, with the files and the archives of its runs. */
export const toExportDocument = (
  source: ExportSource,
  files: ReadonlyArray<RunFiles>,
  archives: ReadonlyArray<ExportArchive>,
  exportedAt: string,
): AccountExportDocument => {
  const { rows } = source;
  const ids = (table: ItemTable): ReadonlyArray<string> =>
    Arr.findFirst(rows.tableIds, (entry) => entry.table === table).pipe(
      Option.match({ onNone: () => [], onSome: (entry) => entry.ids }),
    );
  const runs = checkRuns(source, files, ids("runs"));
  const steps = check(
    Schema.is(RunStepResult),
    "run_step_results",
    Arr.flatMap(runs.values, (run) =>
      Arr.map(run.stepResults ?? [], (value) => ({ id: `${run.id}/${value.stepIndex}`, value })),
    ),
    ids("run_step_results"),
  );
  const shoes = check(Schema.is(Shoe), "shoes", byId(source.shoes), ids("shoes"));
  const routes = checkRoutes(source, ids("routes"));
  const stretches = check(
    Schema.is(PersonalStretch),
    "stretches",
    byId(source.stretches),
    ids("stretches"),
  );
  const workouts = check(
    Schema.is(SavedWorkout),
    "workouts",
    byId(source.workouts),
    ids("workouts"),
  );
  const scheduledRuns = check(
    Schema.is(StoredScheduledRun),
    "scheduled_runs",
    byId(source.scheduledRuns),
    ids("scheduled_runs"),
  );
  const plan = check(
    Schema.is(TrainingPlan),
    "training_plan",
    single(source.plan),
    ids("training_plan"),
  );
  const settings = check(
    Schema.is(UserSettings),
    "user_settings",
    single(source.settings),
    ids("user_settings"),
  );
  const criticalPower = checkCriticalPower(rows);
  const criticalPowerSettings = checkCriticalPowerSettings(rows);
  return {
    version: ACCOUNT_DOCUMENT_VERSION,
    exportedAt,
    settings: settings.values[0] ?? DEFAULT_USER_SETTINGS,
    shoes: shoes.values,
    routes: routes.values,
    stretches: stretches.values,
    plan: plan.values[0] ?? null,
    runs: runs.values,
    workouts: workouts.values,
    scheduledRuns: scheduledRuns.values,
    predictions: Arr.filter(
      Arr.map(source.predictions, toPredictionPoint),
      Schema.is(PredictionPoint),
    ),
    criticalPowerHistory: criticalPower.values,
    criticalPowerSettings: criticalPowerSettings.values,
    archives,
    unreadable: Arr.flatMap(
      [
        runs,
        steps,
        shoes,
        routes,
        stretches,
        workouts,
        scheduledRuns,
        plan,
        settings,
        criticalPower,
        criticalPowerSettings,
      ],
      ({ unreadable }) => unreadable,
    ),
  };
};

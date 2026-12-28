/**
 * One run of today on the plan page. Before the run it shows the workout with
 * its steps and targets, beside the last time of the same workout. After the
 * run it shows the result too. The largest table has its own column on a wide
 * card. One value column is no comparison, so its values are readouts.
 */
import type {
  RunDetailDocument,
  RunListDocument,
  RunStepResult,
  RunSummary,
} from "@leveret/contract/Runs";
import type { ScheduledRun, ScheduledRunListDocument } from "@leveret/contract/ScheduledRuns";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { dayMonthText } from "../../dateText.ts";
import { clockText, finite, numberText, runTitle } from "../../format.ts";
import {
  GetRun,
  ListRuns,
  ListScheduledRuns,
  ListWorkouts,
  shownRuns,
  shownValue,
} from "../../leveret.ts";
import { OfflineBanner } from "../../OfflineBanner.ts";
import { AppRoute } from "../../routes.ts";
import { isEstimatedLoad } from "../../runStats.ts";
import { type StepRow, rowExtent, stepRows } from "../../stepRows.ts";
import {
  DayRun,
  daysBefore,
  LAST_TIME_DAYS,
  lastTimeOf,
  type WorkResult,
  workResultOf,
} from "../../todayRun.ts";
import { distanceNumber, type PowerDisplay, PowerDisplayProps, powerIn } from "../../units.ts";
import { ariaFlag, familyBadge, oldBanner, type ValueText, valueText } from "../../view.ts";
import { todayStrip } from "./todayStrip.ts";
import { plannedName, savedWorkoutsOf } from "../../plannedName.ts";

/** The target of the first work step in watts, for a workout with power targets. */
const plannedWork = ({ steps }: ScheduledRun): WorkResult | null => {
  const [first] = Arr.filter(steps, ({ kind }) => kind === "work");
  return first?.target.type === "power"
    ? {
        lowWatts: first.target.minWatts,
        highWatts: first.target.maxWatts,
        doneWatts: null,
        inTargetPct: null,
      }
    : null;
};

/** One value column: the plan, the run of today, or the run of the last time. */
interface Column {
  readonly name: string;
  readonly seconds: number | null;
  readonly metres: number | null;
  readonly load: number | null;
  readonly isLoadEstimated: boolean;
  readonly work: WorkResult | null;
  /** The critical power of the day of the column, or `null` without one. */
  readonly cpWatts: number | null;
}

const plannedColumn = (run: ScheduledRun, cpWatts: number | null): Column => ({
  name: "Planned",
  seconds: finite(run.totals.seconds),
  metres: finite(run.totals.distanceM),
  load: finite(run.totals.load),
  isLoadEstimated: false,
  work: plannedWork(run),
  cpWatts,
});

const doneColumn = (
  name: string,
  run: RunSummary,
  steps: ReadonlyArray<RunStepResult> | undefined,
): Column => ({
  name,
  seconds: finite(run.durationSec),
  metres: finite(run.distanceM),
  load: finite(run.load),
  isLoadEstimated: isEstimatedLoad(run),
  work: workResultOf(steps),
  cpWatts: run.cpWatts ?? null,
});

const known = (value: number | null, text: (value: number) => string): string =>
  value === null ? "" : text(value);

/** The unit of the powers of a column: watts for a day without a CP, else the unit of the runner. */
const powerUnitOf = ({ cpWatts }: Column, unit: PowerDisplay["unit"]): PowerDisplay["unit"] =>
  cpWatts !== null && cpWatts > 0 ? unit : "W";

/** One measure with a text for each column. An empty text is no value. */
interface MeasureRow {
  readonly key: string;
  readonly name: string;
  readonly cells: ReadonlyArray<string | ValueText>;
}

/**
 * The measures of the columns. A measure without a value in each column has no
 * row. A power has a row for each unit that a column has.
 */
const measureRows = (
  columns: ReadonlyArray<Column>,
  unit: DistanceUnit,
  power: PowerDisplay["unit"],
): ReadonlyArray<MeasureRow> => {
  const row = (name: string, cell: (column: Column) => string | ValueText) => ({
    key: name,
    name,
    cells: Arr.map(columns, cell),
  });
  const units = Arr.dedupe([power, ...Arr.map(columns, (column) => powerUnitOf(column, power))]);
  const powers = (name: string, value: (work: WorkResult) => number | null) =>
    Arr.map(units, (unitOfRow) =>
      row(`${name} ${unitOfRow}`, (column) => {
        const { work, cpWatts } = column;
        return work === null || powerUnitOf(column, power) !== unitOfRow
          ? ""
          : known(powerIn(value(work), { unit: unitOfRow, cpWatts }), numberText);
      }),
    );
  const rows = [
    row("Time", ({ seconds }) => known(seconds, clockText)),
    row(`Distance ${unit}`, ({ metres }) => known(metres, (value) => distanceNumber(value, unit))),
    row("Load", ({ load, isLoadEstimated }) =>
      load === null ? "" : { text: numberText(load), estimated: isLoadEstimated },
    ),
    ...powers("Work target from", ({ lowWatts }) => lowWatts),
    ...powers("Work target to", ({ highWatts }) => highWatts),
    ...powers("Work done", ({ doneWatts }) => doneWatts),
    row("Work in target %", ({ work }) => known(work?.inTargetPct ?? null, numberText)),
  ];
  return Arr.filter(rows, ({ cells }) => Arr.some(cells, (cell) => cell !== ""));
};

/** The measures of two or more columns beside each other. */
const measureTable = <M>(
  h: Html.H<M>,
  columns: ReadonlyArray<Column>,
  rows: ReadonlyArray<MeasureRow>,
) =>
  compareTable(h, {
    label: "Run of today",
    columns: ["Measure", ...Arr.map(columns, ({ name }) => name)],
    strong: [0, 1],
    rows,
  });

/** The measures of one column as large values with their names. */
const readouts = <M>(h: Html.H<M>, rows: ReadonlyArray<MeasureRow>) =>
  h.dl
    .class("rr-today-readouts")
    .children(
      Arr.map(rows, ({ key, name, cells: [cell = ""] }) =>
        h.div
          .key(key)
          .children(h.dt(name), h.dd(typeof cell === "string" ? cell : valueText(h, cell))),
      ),
    );

/** The steps with a pair of columns for each unit that a target has. */
const stepsTable = <M>(h: Html.H<M>, rows: ReadonlyArray<StepRow>) => {
  const units = Arr.dedupe(
    Arr.flatMap(rows, ({ target }) => (target === null ? [] : [target.unit])),
  );
  return compareTable(h, {
    label: "Steps",
    columns: ["Step", "Length", ...Arr.flatMap(units, (unit) => [`From ${unit}`, `To ${unit}`])],
    strong: Arr.makeBy(units.length * 2 + 1, (index) => index),
    text: [0],
    rows: Arr.map(rows, (row) => ({
      key: row.key,
      name: row.name,
      cells: [
        rowExtent(row),
        ...Arr.flatMap(units, (unit) =>
          row.target?.unit === unit ? [row.target.from, row.target.to] : ["", ""],
        ),
      ],
    })),
  });
};

/** The recorded run with an identifier, or `null`. */
const runOf = (runs: ReadonlyArray<RunSummary> | null, id: string | null): RunSummary | null =>
  Option.getOrNull(Arr.findFirst(runs ?? [], (run) => run.id === id));

type Read<A> = AsyncResult.AsyncResult<A, unknown>;

/** What the card reads. */
interface Reads {
  readonly runs: Read<RunListDocument>;
  readonly done: Read<RunDetailDocument>;
  readonly before: Read<ScheduledRunListDocument>;
  readonly last: Read<RunDetailDocument>;
}

/** The last time of the workout: a run, `none`, or `null` without a plan and until the list loads. */
const lastOf = (
  { scheduled }: DayRun,
  before: Read<ScheduledRunListDocument>,
): ScheduledRun | "none" | null => {
  const earlier = shownValue(before);
  return scheduled === null || earlier === null
    ? null
    : (lastTimeOf(scheduled, earlier.runs) ?? "none");
};

/** The arguments of a read of a recorded run, or none without a run. */
const runArgs = (userId: string, runId: string | null | undefined) =>
  runId === null || runId === undefined ? undefined : { userId, runId };

/** The run identifier of the last time, or `null`. */
const lastRunId = (last: ReturnType<typeof lastOf>): string | null =>
  last === null || last === "none" ? null : (last.runId ?? null);

/** The plan, the run of today and the last run, each one that exists. */
const columnsOf = (
  { scheduled, runId }: DayRun,
  last: ReturnType<typeof lastOf>,
  reads: Reads,
  cpWatts: number | null,
): ReadonlyArray<Column> => {
  const runs = shownRuns(reads.runs);
  const done = runOf(runs, runId);
  const lastRun = runOf(runs, lastRunId(last));
  return Arr.filter(
    [
      scheduled === null ? null : plannedColumn(scheduled, cpWatts),
      done === null ? null : doneColumn("Done", done, shownValue(reads.done)?.stepResults),
      last === null || last === "none" || lastRun === null
        ? null
        : doneColumn(dayMonthText(last.date), lastRun, shownValue(reads.last)?.stepResults),
    ],
    (column) => column !== null,
  );
};

/** The banner of a read of the card that failed, or `null`. */
const readBanner = <M>(h: Html.H<M>, { before, done, last }: Reads) => {
  const reads: ReadonlyArray<Read<unknown>> = [before, done, last];
  return Arr.some(reads, (read) => AsyncResult.isFailure(read) && shownValue(read) === null)
    ? OfflineBanner(h, { key: "reads", props: { loss: "list" } })
    : oldBanner(h, reads);
};

/** The day of the last time as a link to its review, or that there is none. */
const lastTimeLine = <M>(h: Html.H<M>, last: ScheduledRun | "none") =>
  h.p
    .class("rr-muted", "rr-today-last")
    .children(
      "Last time: ",
      last === "none" || last.runId === undefined
        ? `none in ${LAST_TIME_DAYS} days`
        : h.a
            .attr("href", AppRoute.RunReview.href({ params: { runId: last.runId } }))
            .children(dayMonthText(last.date)),
    );

/** The name of the run with its family. A done run links to its review. */
const runName = <M>(
  h: Html.H<M>,
  { scheduled, runId }: DayRun,
  recorded: RunSummary | null,
  saved: ReadonlyArray<SavedWorkout>,
  unit: DistanceUnit,
) => {
  const family = scheduled?.workout.family ?? recorded?.family;
  const name =
    scheduled === null
      ? recorded === null
        ? "Run"
        : runTitle(recorded)
      : plannedName(scheduled.workout, saved, unit);
  return h.h3
    .class("rr-today-name")
    .children(
      family === undefined ? null : familyBadge(h, family),
      runId === null
        ? name
        : h.a.attr("href", AppRoute.RunReview.href({ params: { runId } })).children(name),
    );
};

export const TodayRun = Html.component({
  name: "TodayRun",
  props: Schema.Struct({
    userId: Schema.String,
    run: DayRun,
    display: PowerDisplayProps,
    unit: Schema.Literals(["km", "mi"]),
  }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    runs: { query: ListRuns, args: ({ props }) => ({ userId: props.userId }) },
    workouts: { query: ListWorkouts, args: ({ props }) => ({ userId: props.userId }) },
    done: {
      query: GetRun,
      args: ({ props }) => runArgs(props.userId, props.run.runId),
    },
    before: {
      query: ListScheduledRuns,
      args: ({ props }) =>
        props.run.scheduled === null
          ? undefined
          : { userId: props.userId, ...daysBefore(props.run.scheduled.date) },
    },
    last: {
      query: GetRun,
      args: ({ props, queries }) =>
        runArgs(props.userId, lastRunId(lastOf(props.run, queries.before))),
    },
  },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => {
      const { run, display, unit } = h.props;
      const { scheduled } = run;
      const last = lastOf(run, h.queries.before);
      const columns = columnsOf(run, last, h.queries, display.cpWatts);
      const mode = columns.length > 1 ? "compare" : "single";
      const rows = measureRows(columns, unit, display.unit);
      return h.div.class("rr-today-run").children(
        h.div
          .class("rr-today-layout")
          .attrs({ "data-mode": mode, "data-steps": ariaFlag(scheduled !== null) })
          .children(
            h.div
              .class("rr-today-head")
              .children(
                runName(
                  h,
                  run,
                  runOf(shownRuns(h.queries.runs), run.runId),
                  savedWorkoutsOf(h.queries.workouts),
                  unit,
                ),
                readBanner(h, h.queries),
                mode === "compare" || rows.length === 0 ? null : readouts(h, rows),
              ),
            scheduled === null
              ? null
              : todayStrip(h, scheduled.workout, { unit, cpWatts: display.cpWatts }),
            mode === "compare"
              ? h.div.class("rr-today-measures").children(measureTable(h, columns, rows))
              : null,
            scheduled === null
              ? null
              : h.div
                  .class("rr-today-plan")
                  .children(
                    stepsTable(h, stepRows(scheduled.workout, scheduled.steps, { display, unit })),
                  ),
            last === null ? null : lastTimeLine(h, last),
          ),
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(ListRuns.layer, ListWorkouts.layer, GetRun.layer, ListScheduledRuns.layer),
    ),
  );

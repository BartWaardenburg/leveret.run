/**
 * The view of the week card: the days of two weeks as cards with the planned
 * and the done values, and the table of the sums of both weeks.
 */
import type { ScheduledRun } from "@leveret/contract/ScheduledRuns";
import type { Workout, WorkoutFamily } from "@leveret/contract/Workout";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import { colorValue, runFamilyColors } from "@leveret/tokens/tokens";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { rangeText } from "../../dateText.ts";
import { numberText, rowDayText, signedWhole, MISSING } from "../../format.ts";
import { blockColor } from "../../miniStrip.ts";
import { addDays, dateMillis } from "../../plan.ts";
import { AppRoute } from "../../routes.ts";
import { FAMILY_NAMES, type RunLoad } from "../../runStats.ts";
import { rangeWithUnit, rowExtent, stepRows, workRow } from "../../stepRows.ts";
import { distanceNumber, type PowerDisplay } from "../../units.ts";
import { headCell, numberCell, type ValueText } from "../../view.ts";
import { plannedBlocks } from "../../workoutCatalogue.ts";
import { plannedName } from "../../plannedName.ts";
import { rampOf, type WeekDay, type WeekEntry, type WeekTotals } from "./week.ts";

/** The families in the order of the legend. */
const FAMILIES: ReadonlyArray<WorkoutFamily> = ["easy", "reps", "steady_hard", "long", "test"];

const familyDot = <M>(h: Html.H<M>, family: WorkoutFamily) =>
  h.i
    .class("rr-cal-dot")
    .attr("aria-hidden", "true")
    .style({ background: colorValue(runFamilyColors[family].field) });

/** The names of the family colours. */
export const weekLegend = <M>(h: Html.H<M>): View.Content<M> =>
  h.div
    .class("rr-legend", "rr-cal-legend")
    .children(
      Arr.map(FAMILIES, (family) =>
        h.span.key(family).children(familyDot(h, family), FAMILY_NAMES[family]),
      ),
    );

/** What the cards of the week send. */
interface WeekActions<M> {
  readonly add: (date: string) => M;
  readonly open: (id: string) => M;
  /** Makes the recorded run of a day the done run of its workout. */
  readonly link: (date: string) => M;
  /** Brings the removed run back. */
  readonly undo: M;
}

/** What the cards of the week share. */
export interface WeekContext<M> {
  readonly unit: DistanceUnit;
  /** The saved workouts, which tell the typed names. */
  readonly saved: ReadonlyArray<SavedWorkout>;
  /** How the targets show. */
  readonly display: PowerDisplay;
  /** `true` while no change is possible. */
  readonly blocked: boolean;
  /** The day that takes the focus after its sheet closed, or `null`. */
  readonly focusDate: string | null;
  /** `true` while a recorded run cannot get its plan. */
  readonly linkBlocked: boolean;
  /** `true` when a planned run cannot be read. It can be on each day, so no day is a rest day. */
  readonly hasUnreadable: boolean;
  /** The run that the runner just removed, or `null`. */
  readonly removed: ScheduledRun | null;
  readonly actions: WeekActions<M>;
}

/** A known value as text, or the sign for no value. */
const known = (value: number | null | undefined, text: (value: number) => string): string =>
  value === null || value === undefined ? MISSING : text(value);

/** A known load with the mark of an estimate, or the sign for no value. */
const loadCell = (load: RunLoad | null): string | ValueText =>
  load === null ? MISSING : { text: numberText(load.value), estimated: load.estimated };

/** The change in percent between two loads, or the sign for no value without both. */
const rampCell = (before: RunLoad | null, after: RunLoad | null): string | ValueText => {
  const ramp = rampOf(before?.value ?? null, after?.value ?? null);
  return ramp === null
    ? MISSING
    : {
        text: signedWhole(ramp),
        estimated: before?.estimated === true || after?.estimated === true,
      };
};

/** The steps of a workout as one bar: a part per step, as wide as its time. */
const stepBar = <M>(h: Html.H<M>, workout: Workout) =>
  h.div
    .class("rr-cal-bar")
    .attr("aria-hidden", "true")
    .children(
      Arr.map(plannedBlocks(workout), (block, index) =>
        h.i
          .key(String(index))
          .style({ flexGrow: String(block.seconds), background: blockColor(block) }),
      ),
    );

/** The planned and the done distance and load of a run, one below the other. */
const volumeTable = <M>(h: Html.H<M>, entry: WeekEntry, unit: DistanceUnit) => {
  const row = (name: string, volume: WeekEntry["planned"], strong: boolean) =>
    volume === null
      ? null
      : h.tr.key(name).children(
          h.th.attr("scope", "row").children(name),
          numberCell(
            h,
            known(volume.metres, (metres) => distanceNumber(metres, unit, 1)),
            strong,
          ),
          numberCell(h, loadCell(volume.load), strong),
        );
  return h.table
    .class("rr-cal-volume")
    .attr("aria-label", entry.name)
    .children(
      h.thead(
        h.tr(
          h.th
            .key("run")
            .attr("scope", "col")
            .children(h.span.class("rr-visually-hidden").children("Run")),
          headCell(h, unit, true),
          headCell(h, "Load", true),
        ),
      ),
      h.tbody(row("Planned", entry.planned, entry.done === null), row("Done", entry.done, true)),
    );
};

/**
 * The target of the first work step of a planned run. A done or a skipped run
 * shows none, because the server resolves the steps with the CP of today.
 */
const targetLine = <M>(h: Html.H<M>, entry: WeekEntry, { display, unit }: WeekContext<M>) => {
  if (entry.state !== "planned" || entry.scheduled === null) {
    return null;
  }
  const { workout, steps } = entry.scheduled;
  const row = workRow(stepRows(workout, steps, { display, unit }));
  return row === null || row.target === null
    ? null
    : h.div
        .class("rr-cal-target")
        .children(`${rowExtent(row)} `, h.span.children(rangeWithUnit(row.target)));
};

/** The name of a run: a link to its review, or the button that opens the plan. */
const entryName = <M>(h: Html.H<M>, entry: WeekEntry, context: WeekContext<M>) => {
  const { runId, scheduled } = entry;
  if (runId !== null) {
    return h.a
      .class("rr-cal-name")
      .attr("href", AppRoute.RunReview.href({ params: { runId } }))
      .children(entry.name);
  }
  return scheduled === null
    ? h.span.class("rr-cal-name").children(entry.name)
    : h.button
        .class("rr-cal-name")
        .attrs({ type: "button", "aria-haspopup": "dialog" })
        .disabled(context.blocked)
        .on("click", context.actions.open(scheduled.id))
        .children(entry.state === "skipped" ? h.s(entry.name) : entry.name);
};

/** The button that gives a recorded run to the workout of its day. */
const linkButton = <M>(h: Html.H<M>, day: WeekDay, entry: WeekEntry, context: WeekContext<M>) =>
  entry.scheduled !== null || day.link === null || day.link.runId !== entry.runId
    ? null
    : h.button
        .class("rr-button", "rr-button-quiet", "rr-button-sm", "rr-cal-link")
        .attr("type", "button")
        .disabled(context.linkBlocked)
        .on("click", context.actions.link(day.date))
        .children("Link");

/** The mark of a run that a generation of the plan does not change. */
const lockMark = <M>(h: Html.H<M>) =>
  h.span.class("rr-cal-lock").children(
    h.svg.attrs({ viewBox: "0 0 16 16", "aria-hidden": "true" }).children(
      h.rect.attrs({ x: "3", y: "7", width: "10", height: "7", rx: "1.5", fill: "currentColor" }),
      h.path.attrs({
        d: "M5 7V5a3 3 0 0 1 6 0v2",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.5",
      }),
    ),
    h.span.class("rr-visually-hidden").children("Locked"),
  );

const entryCard = <M>(h: Html.H<M>, day: WeekDay, entry: WeekEntry, context: WeekContext<M>) =>
  h.div
    .key(entry.key)
    .class("rr-cal-entry")
    .attr("data-state", entry.state)
    .children(
      h.div
        .class("rr-cal-title")
        .children(
          entry.family === null
            ? null
            : [
                familyDot(h, entry.family),
                h.span.class("rr-visually-hidden").children(`${FAMILY_NAMES[entry.family]} `),
              ],
          entryName(h, entry, context),
          entry.scheduled?.locked === true ? lockMark(h) : null,
        ),
      entry.routeName === null ? null : h.div.class("rr-cal-route").children(entry.routeName),
      targetLine(h, entry, context),
      entry.state === "skipped" ? h.span.class("rr-cal-tag").children("Skipped") : null,
      h.div
        .class("rr-cal-values")
        .children(
          entry.workout === null ? null : stepBar(h, entry.workout),
          volumeTable(h, entry, context.unit),
        ),
      linkButton(h, day, entry, context),
    );

/** The removed run on its day, with the button that brings it back. */
const removedCard = <M>(
  h: Html.H<M>,
  { workout }: ScheduledRun,
  { blocked, actions, saved, unit }: WeekContext<M>,
) => {
  const name = plannedName(workout, saved, unit);
  return h.div
    .key("removed")
    .class("rr-cal-removed")
    .children(
      h.span.children(h.s(name), h.span.class("rr-cal-tag").children("Removed")),
      h.button
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .attr("type", "button")
        .disabled(blocked)
        .on("click", actions.undo)
        .children("Undo", h.span.class("rr-visually-hidden").children(` remove ${name}`)),
    );
};

/** The short name of a day, such as `Mon 21`. */
const dayName = (date: string): string =>
  Arr.join(Arr.take(Str.split(" ")(rowDayText(dateMillis(date) ?? 0)), 2), " ");

/** How the card of a day looks: a rest day, a day with a plan to run, or a day that is over. */
const dayState = (day: WeekDay): "rest" | "planned" | "done" => {
  if (day.entries.length === 0) {
    return "rest";
  }
  return Arr.some(day.entries, ({ state }) => state === "planned") ? "planned" : "done";
};

/** The day that takes the focus after its sheet closed. */
export const DAY_REF = Html.ref("WeekDay", "li");

const dayCard = <M>(h: Html.H<M>, day: WeekDay, context: WeekContext<M>) =>
  (day.date === context.focusDate ? h.li.ref(DAY_REF) : h.li)
    .key(day.date)
    .class("rr-cal-day")
    .attrs({
      "data-state": dayState(day),
      "data-date": day.date,
      tabindex: "-1",
      "aria-current": day.isToday ? "date" : undefined,
    })
    .children(
      h.div
        .class("rr-cal-day-head")
        .children(
          h.time.attr("datetime", day.date).children(dayName(day.date)),
          day.isToday ? h.span.class("rr-cal-today").children("Today") : null,
        ),
      day.entries.length === 0
        ? h.div.class("rr-cal-rest").children(
            h.span(context.hasUnreadable ? "" : "Rest"),
            h.button
              .class("rr-button", "rr-button-quiet", "rr-button-sm")
              .attrs({
                type: "button",
                "aria-haspopup": "dialog",
                "aria-label": `Add ${dayName(day.date)}`,
              })
              .disabled(context.blocked)
              .on("click", context.actions.add(day.date))
              .children("Add"),
          )
        : Arr.map(day.entries, (entry) => entryCard(h, day, entry, context)),
      context.removed?.date === day.date ? removedCard(h, context.removed, context) : null,
    );

/** One week: its name, its dates and its seven days. */
export const weekRow = <M>(
  h: Html.H<M>,
  name: string,
  days: ReadonlyArray<WeekDay>,
  context: WeekContext<M>,
): View.Content<M> => {
  const first = days[0]?.date ?? "";
  return h.div
    .key(first)
    .class("rr-cal-row")
    .children(
      h.h3(name, " ", h.span(rangeText(first, addDays(first, 6)))),
      h.ul.attr("aria-label", name).children(Arr.map(days, (day) => dayCard(h, day, context))),
    );
};

/** The days of a week that did not load yet. */
const SKELETON_DAYS = [0, 1, 2, 3, 4, 5, 6];

/** A week while it loads: seven empty cards. */
export const weekSkeleton = <M>(h: Html.H<M>, key: string): View.Content<M> =>
  h.div
    .key(key)
    .class("rr-cal-row")
    .children(
      h.ul
        .attrs({ "aria-busy": "true", "aria-label": "Week" })
        .children(
          Arr.map(SKELETON_DAYS, (day) =>
            h.li
              .key(String(day))
              .class("rr-cal-day")
              .attr("data-state", "loading")
              .children(h.i.class("rr-skeleton"), h.i.class("rr-skeleton")),
          ),
        ),
    );

/** The sums of one week with its budget and the load of the week before. */
interface WeekSum {
  readonly name: string;
  readonly totals: WeekTotals;
  readonly previousLoad: RunLoad | null;
  readonly budget: number | null;
}

/** The sums of the weeks, a column per week. */
export const weekSums = <M>(
  h: Html.H<M>,
  sums: ReadonlyArray<WeekSum>,
  unit: DistanceUnit,
): View.Content<M> => {
  const row = (name: string, cell: (sum: WeekSum) => string | ValueText) => ({
    key: name,
    name,
    cells: Arr.map(sums, cell),
  });
  const distance = (metres: number | null): string =>
    known(metres, (value) => distanceNumber(value, unit, 1));
  return h.div.class("rr-cal-sums").children(
    compareTable(h, {
      label: "Week totals",
      columns: ["Total", ...Arr.map(sums, ({ name }) => name)],
      strong: Arr.map(sums, (_, index) => index),
      rows: [
        row(`Planned ${unit}`, ({ totals }) => distance(totals.plannedMetres)),
        row(`Done ${unit}`, ({ totals }) => distance(totals.doneMetres)),
        row("Planned load", ({ totals }) => loadCell(totals.plannedLoad)),
        row("Done load", ({ totals }) => loadCell(totals.doneLoad)),
        row("Expected load", ({ totals }) => loadCell(totals.expectedLoad)),
        row("Previous week", ({ previousLoad }) => loadCell(previousLoad)),
        row("Budget", ({ budget }) => known(budget, numberText)),
        row("Ramp %", ({ previousLoad, totals }) => rampCell(previousLoad, totals.expectedLoad)),
      ],
    }),
  );
};

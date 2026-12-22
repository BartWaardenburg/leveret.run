/**
 * The season of the plan page: the strip of the weeks with their phases and
 * load, and the card that adapts the plan to a vacation, an illness, a missed
 * week or a B-race. A change applies only after its preview.
 */
import {
  type GoalRace,
  type PlanAdaptation,
  PlanAdaptationKind,
  type PlanBlockWeek,
} from "@leveret/contract/Plan";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { UiSchema, type View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { dateText, dayMonthText, rangeText } from "../../dateText.ts";
import { clockText, wholeChange } from "../../format.ts";
import {
  activeWeekNumber,
  ADAPTATION_NAMES,
  addDays,
  daysBetween,
  firstNewAdaptation,
  goalSeconds,
  newAdaptation,
  PHASE_NAMES,
  type PlanBlock,
  planDiff,
  seasonOf,
  type SeasonWeek,
  weekOfDate,
  weekStart,
  withAdaptation,
} from "../../plan.ts";
import { distanceText, shortDistance } from "../../units.ts";
import { ariaFlag } from "../../view.ts";

/** What the runner does in the adapt card. */
export const AdaptMessage = UiSchema.TaggedEnum({
  ChoseKind: { kind: PlanAdaptationKind },
  ChoseWeek: { week: Schema.Int },
  Previewed: {},
  Discarded: {},
  Applied: {},
  Removed: { index: Schema.Int },
  Undid: {},
});

export type AdaptMessage = typeof AdaptMessage.Type;

/** The change that the adapt card holds. */
export const AdaptDraft = Schema.Struct({
  kind: PlanAdaptationKind,
  /** The first week, or `null` for the week that the card chooses. */
  week: Schema.NullOr(Schema.Int),
  previewing: Schema.Boolean,
});

type AdaptDraft = typeof AdaptDraft.Type;

/** What both cards show. */
interface SeasonView {
  readonly block: PlanBlock;
  readonly goalRace: GoalRace | null;
  readonly today: string | null;
  readonly draft: AdaptDraft;
  /** The blocks before each adaptation of this visit, oldest first. */
  readonly undo: ReadonlyArray<PlanBlock>;
  /** `true` while no change is possible. */
  readonly blocked: boolean;
}

/** The first week of a new change when the plan holds it and it is not over. */
const DEFAULT_CHANGE_WEEK = 5;

/** The weeks that a plan change can start: each week of the block after the current week. */
const changeWeeks = (
  weeks: ReadonlyArray<PlanBlockWeek>,
  today: string | null,
): ReadonlyArray<number> => {
  const current = activeWeekNumber(weeks, today);
  return Arr.filter(
    Arr.map(seasonOf(weeks), (week) => week.week),
    (week) => week > current,
  );
};

/** The first week of the change: the chosen week, else week 5, else the first week that is left. */
const changeWeek = ({ block, today, draft }: SeasonView): number | null => {
  const options = changeWeeks(block.weeks, today);
  return (
    Option.getOrNull(
      Arr.findFirst(
        [draft.week, DEFAULT_CHANGE_WEEK],
        (week) => week !== null && Arr.contains(options, week),
      ),
    ) ??
    options[0] ??
    null
  );
};

/** The adaptation that the adapt card previews or applies, from the start of its week. */
export const proposalOf = (view: SeasonView): PlanAdaptation | null => {
  const week = changeWeek(view);
  const start = week === null ? null : weekStart(view.block.weeks, week);
  const { kind } = view.draft;
  return start === null
    ? null
    : newAdaptation(kind, start, `web-${kind}-${start}-${view.block.adaptations.length + 1}`);
};

/** The tallest bar of the season strip, in pixels. */
const SEASON_BAR_HEIGHT = 128;

/** A plan distance in the unit without a trailing `.0`. A plan stores its distances in km. */
const planDistance = (km: number, unit: DistanceUnit): string => shortDistance(km * 1000, unit);

/** A whole number with thousands separators, such as `3,867`. */
const groupedText = (value: number): string => Math.round(value).toLocaleString("en-US");

/** Accessible label of one week in the season strip. */
const weekAriaLabel = (week: SeasonWeek): string => {
  const tags = [...(week.isDeload ? ["Deload"] : []), ...(week.isBRace ? ["B-race"] : [])];
  const suffix = tags.length === 0 ? "" : `, ${Arr.join(tags, ", ")}`;
  return `Week ${week.week}, ${PHASE_NAMES[week.phase]}${suffix}, load ${week.load}`;
};

/** The short name of each change in the tag of a changed week. */
const CHANGE_TAGS: Readonly<Record<PlanAdaptationKind, string>> = {
  vacation: "vacation",
  illness: "illness",
  missed_week: "missed week",
  b_race: "B-race",
};

/** The weeks of a block that an adaptation covers, first and last, or `null`. */
const coveredWeeks = (
  weeks: ReadonlyArray<PlanBlockWeek>,
  adaptation: PlanAdaptation | null,
): readonly [number, number] | null => {
  if (adaptation === null) {
    return null;
  }
  const first = weekOfDate(weeks, adaptation.startDate);
  const last = weekOfDate(weeks, adaptation.endDate);
  return first === null || last === null ? null : [first, last];
};

/** A phase of the season. */
type Phase = SeasonWeek["phase"];

/**
 * The phase that the band of each week shows. With `joinRace`, a race week
 * joins the band of the week before it, because the race column after the
 * strip marks the race. The week keeps its stored phase.
 */
const bandPhases = (weeks: ReadonlyArray<SeasonWeek>, joinRace: boolean): ReadonlyArray<Phase> => {
  let previous: Phase | null = null;
  return Arr.map(weeks, (week) => {
    const phase = joinRace && week.phase === "race" && previous !== null ? previous : week.phase;
    previous = phase;
    return phase;
  });
};

/** The weeks from `index` on that share the band phase of the week at `index`. */
const phaseRun = (phases: ReadonlyArray<Phase>, index: number): number => {
  const phase = phases[index];
  let count = 0;
  while (phases[index + count] === phase && phase !== undefined) {
    count += 1;
  }
  return count;
};

/** The tag below a week: its number, with the change, the B-race or the deload. */
const weekTag = (
  week: SeasonWeek,
  change: string | null,
): { readonly text: string; readonly tone: string | undefined } => {
  if (change !== null) {
    return { text: `W${week.week}, ${change}`, tone: "changed" };
  }
  if (week.isBRace) {
    return { text: `W${week.week}, B-race`, tone: "b-race" };
  }
  return { text: week.isDeload ? `W${week.week}, deload` : `W${week.week}`, tone: undefined };
};

/** The inputs of one column of the season strip. */
interface WeekColumn {
  readonly week: SeasonWeek;
  readonly band: Phase;
  readonly before: SeasonWeek | null;
  readonly change: string | null;
  readonly first: boolean;
  readonly last: boolean;
  readonly run: number;
  readonly current: boolean;
  readonly longRun: number | null;
}

/** The height of a bar for a load, in pixels. */
const barHeight = (load: number, peak: number): string =>
  `${Math.max(2, Math.round((load / peak) * SEASON_BAR_HEIGHT))}px`;

/** One week of the season strip: the phase band, the load bar, the load and the tag. */
const weekColumn = <M>(h: Html.H<M>, column: WeekColumn, peak: number, unit: DistanceUnit) => {
  const { week, before } = column;
  const tag = weekTag(week, column.change);
  return h.div
    .key(String(week.week))
    .class("rr-plan-week")
    .attrs({
      role: "listitem",
      "data-phase": column.band,
      "data-first": String(column.first),
      "data-last": String(column.last),
      "data-changed": String(before !== null),
      "data-deload": String(week.isDeload),
      "data-b-race": String(week.isBRace),
      "aria-current": column.current ? "true" : undefined,
      "aria-label": weekAriaLabel(week),
    })
    .children(
      h.div
        .class("rr-plan-phase")
        .attr("aria-hidden", "true")
        .children(
          column.first ? h.span(PHASE_NAMES[column.band], " ", h.small(`${column.run} wk`)) : null,
        ),
      h.div
        .class("rr-plan-week-body")
        .children(
          h.div
            .class("rr-plan-bar-area")
            .children(
              h.span.class("rr-plan-bar").style({ height: barHeight(week.load, peak) }),
              before === null
                ? null
                : h.span
                    .class("rr-plan-bar-before")
                    .style({ height: barHeight(before.load, peak) }),
              column.current ? h.span.class("rr-plan-now").children("Now") : null,
            ),
          h.span.class("rr-plan-week-load").children(`${week.load} load`),
          column.longRun === null
            ? null
            : h.span
                .class("rr-plan-week-sub")
                .children(
                  column.longRun > 0 ? `Long ${planDistance(column.longRun, unit)} ${unit}` : "",
                ),
          h.span.class("rr-plan-week-tag").attr("data-tone", tag.tone).children(tag.text),
        ),
    );
};

/** The flag of the race column, as the Paper design draws it. */
const raceFlag = <M>(h: Html.H<M>) =>
  h.svg.attrs({ viewBox: "0 0 34 60", width: "34", height: "60", "aria-hidden": "true" }).children(
    h.path.attrs({
      d: "M9 58V4",
      stroke: "var(--color-ink)",
      "stroke-width": "2",
      "stroke-linecap": "round",
    }),
    h.path.attrs({ d: "M10 5h18l-5 7 5 7H10z", fill: "var(--color-ink)" }),
  );

/** The race at the end of the season strip: its date, distance, goal time and name. */
const raceColumn = <M>(h: Html.H<M>, race: GoalRace, unit: DistanceUnit) =>
  h.div
    .class("rr-plan-race")
    .attrs({ role: "group", "aria-label": `Race, ${race.name}, ${dateText(race.date)}` })
    .children(
      h.div
        .class("rr-plan-phase")
        .attr("data-phase", "race")
        .children(h.span("Race ", h.small(dayMonthText(race.date)))),
      h.div
        .class("rr-plan-week-body")
        .children(
          h.div.class("rr-plan-bar-area").children(raceFlag(h)),
          h.span.class("rr-plan-week-load").children(distanceText(race.distanceKm * 1000, unit, 1)),
          h.span.class("rr-plan-week-sub").children(clockText(goalSeconds(race))),
          h.span.class("rr-plan-week-tag").attr("data-tone", "race").children(race.name),
        ),
    );

/** The legend of the season strip. The change marks show only while a change is previewed. */
const seasonLegend = <M>(h: Html.H<M>, previewing: boolean) =>
  h.div
    .class("rr-legend")
    .children(
      h.span
        .key("planned")
        .children(h.i.class("rr-swatch").attr("data-mark", "planned"), "Planned load"),
      previewing
        ? [
            h.span
              .key("after")
              .children(h.i.class("rr-swatch").attr("data-mark", "after"), "After change"),
            h.span
              .key("before")
              .children(h.i.class("rr-swatch").attr("data-mark", "before"), "Before change"),
          ]
        : null,
    );

/** The load of all weeks of a season. */
const loadOf = (weeks: ReadonlyArray<SeasonWeek>): number =>
  Arr.reduce(weeks, 0, (sum, week) => sum + week.load);

/** The season of a block, the change that the editor previews, and the season after it. */
const seasonPreview = (view: SeasonView) => {
  const { block, draft } = view;
  const applied = seasonOf(block.weeks);
  const proposal = draft.previewing ? proposalOf(view) : null;
  const after = proposal === null ? null : withAdaptation(block, proposal);
  return {
    applied,
    proposal,
    preview: after === null ? applied : seasonOf(after.weeks),
    weeks: after === null ? block.weeks : after.weeks,
  };
};

/**
 * The season card: a phase band over the weeks, a load bar per week, and
 * the race at the end. A previewed change shows the new load in wheat over
 * a dashed outline of the old load. The strip shows the block weeks as they
 * are: each adaptation is already in them.
 */
export const seasonCard = <M, R>(
  h: Html.H<M>,
  view: SeasonView,
  unit: DistanceUnit,
  generate: View.Content<M, R> | null,
): View.Content<M, R> => {
  const { block, goalRace, today } = view;
  const { applied, proposal, preview, weeks: shownWeeks } = seasonPreview(view);
  const name = block.weeks.length === 0 ? "Season" : `${block.weeks.length}-week season`;
  const changed = Arr.map(planDiff(applied, preview), (row) => row.week);
  const covered = coveredWeeks(block.weeks, proposal);
  const currentWeek = activeWeekNumber(block.weeks, today);
  const peak = Arr.reduce([...applied, ...preview], 1, (high, week) => Math.max(high, week.load));
  const bands = bandPhases(preview, goalRace !== null);
  const longRuns = Arr.some(shownWeeks, (week) => week.longRunKm > 0);
  const longRunOf = (week: number): number | null =>
    longRuns
      ? Option.getOrElse(
          Option.map(
            Arr.findFirst(shownWeeks, (item) => item.weekNumber === week),
            (item) => item.longRunKm,
          ),
          () => 0,
        )
      : null;
  const changeOf = (week: number): string | null => {
    if (proposal === null || !Arr.contains(changed, week)) {
      return null;
    }
    return covered !== null && week >= covered[0] && week <= covered[1]
      ? CHANGE_TAGS[proposal.kind]
      : "return";
  };
  return h.section
    .class("rr-card", "rr-plan-season")
    .attr("aria-label", "Season")
    .children(
      h.div
        .class("rr-plan-card-head")
        .children(
          h.div
            .class("rr-plan-card-name")
            .children(
              h.h2(name),
              proposal === null && applied.length > 0
                ? h.span(`Load ${groupedText(loadOf(applied))}`)
                : null,
            ),
          applied.length === 0 ? null : seasonLegend(h, proposal !== null),
          generate,
        ),
      applied.length === 0
        ? null
        : h.div
            .class("rr-chart-scroll")
            .attrs({ tabindex: "0", role: "region", "aria-label": "Season strip" })
            .children(
              h.div.class("rr-plan-strip").children(
                h.div
                  .class("rr-plan-weeks")
                  .attrs({ role: "list", "aria-label": name })
                  .children(
                    Arr.map(preview, (week, index) =>
                      weekColumn(
                        h,
                        {
                          week,
                          band: bands[index] ?? week.phase,
                          before: Arr.contains(changed, week.week)
                            ? (applied[index] ?? null)
                            : null,
                          change: changeOf(week.week),
                          first: bands[index - 1] !== bands[index],
                          last: bands[index + 1] !== bands[index],
                          run: phaseRun(bands, index),
                          current: week.week === currentWeek,
                          longRun: longRunOf(week.week),
                        },
                        peak,
                        unit,
                      ),
                    ),
                  ),
                goalRace === null ? null : raceColumn(h, goalRace, unit),
              ),
            ),
    );
};

/** The kinds of a plan change in the order of the Paper design, with their segment names. */
const CHANGE_KINDS: ReadonlyArray<readonly [PlanAdaptationKind, string]> = [
  ["illness", "Illness"],
  ["vacation", "Vacation"],
  ["b_race", "Add B-Race"],
  ["missed_week", "Missed week"],
];

/** The calendar glyph of a plan change, as the Paper design draws it. */
const calendarGlyph = <M>(h: Html.H<M>) =>
  h.svg
    .attrs({
      viewBox: "0 0 20 20",
      width: "18",
      height: "18",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "aria-hidden": "true",
    })
    .style({ flex: "none" })
    .children(
      h.rect.attrs({ x: "3", y: "4.5", width: "14", height: "12", rx: "2.5" }),
      h.path.attrs({ d: "M3 8.5h14M7 2.8v3M13 2.8v3" }),
    );

/** The change that the card holds: its kind, its days, its dates and its first week. */
const changeTrigger = <M>(h: Html.H<M>, view: SeasonView, send: (message: AdaptMessage) => M) => {
  const proposal = proposalOf(view);
  const days = proposal === null ? null : daysBetween(proposal.startDate, proposal.endDate);
  const chosen = changeWeek(view);
  return h.div.class("rr-plan-trigger").children(
    calendarGlyph(h),
    h.p.children(
      ADAPTATION_NAMES[view.draft.kind],
      days === null ? null : `, ${days + 1} ${days === 0 ? "day" : "days"}`,
      proposal === null
        ? null
        : [" ", h.span(`(${rangeText(proposal.startDate, proposal.endDate)})`)],
    ),
    h.label.class("rr-select-field").children(
      "From",
      h.select
        .class("rr-select")
        .disabled(view.blocked)
        .on("change", ({ value }) =>
          Number.isInteger(Number(value))
            ? send(AdaptMessage.ChoseWeek({ week: Number(value) }))
            : undefined,
        )
        .children(
          Arr.map(changeWeeks(view.block.weeks, view.today), (week) =>
            h.option
              .key(String(week))
              .attr("value", String(week))
              .selected(week === chosen)
              .children(`Week ${week}`),
          ),
        ),
    ),
  );
};

/**
 * The before and after table of a plan change: the load of the season, and a
 * row per changed week with its dates.
 */
const diffTable = <M>(
  h: Html.H<M>,
  block: PlanBlock,
  before: ReadonlyArray<SeasonWeek>,
  after: ReadonlyArray<SeasonWeek>,
) => {
  const cells = (from: number, to: number) => [
    groupedText(from),
    groupedText(to),
    wholeChange(from, to),
  ];
  return compareTable(h, {
    label: "Plan change",
    columns: ["Measure", "Before", "After", "Change"],
    strong: [1, 2],
    rows: [
      { key: "season", name: "Season load", cells: cells(loadOf(before), loadOf(after)) },
      ...Arr.map(planDiff(before, after), (row) => {
        const start = weekStart(block.weeks, row.week);
        return {
          key: String(row.week),
          name: `Week ${row.week} load`,
          note: start === null ? undefined : rangeText(start, addDays(start, 6)),
          cells: cells(row.before, row.after),
        };
      }),
    ],
  });
};

/**
 * The adaptations of the plan. Each adaptation of this visit has a Remove
 * button. An adaptation that came with the plan is already in the block
 * weeks, and the editor has no block from before it, so it has no button.
 */
const changeList = <M>(
  h: Html.H<M>,
  { block, undo, blocked }: SeasonView,
  send: (message: AdaptMessage) => M,
) => {
  const firstNew = firstNewAdaptation({ block, history: undo });
  return h.div.class("rr-plan-changes").children(
    h.p.attr("aria-hidden", "true").children("Applied changes"),
    h.ul.attr("aria-label", "Applied changes").children(
      Arr.map(block.adaptations, (adaptation, index) => {
        const week = weekOfDate(block.weeks, adaptation.startDate);
        const name = `${ADAPTATION_NAMES[adaptation.kind]}, ${week === null ? adaptation.startDate : `week ${week}`}`;
        return h.li.key(adaptation.id).children(
          h.span(name),
          index < firstNew
            ? null
            : h.button
                .attrs({ type: "button", "aria-label": `Remove ${name}` })
                .class("rr-button", "rr-button-quiet")
                .disabled(blocked)
                .on("click", send(AdaptMessage.Removed({ index })))
                .children("Remove"),
        );
      }),
    ),
  );
};

/** The segmented control of the kind of a plan change. */
const changeKindTabs = <M>(
  h: Html.H<M>,
  { draft }: SeasonView,
  send: (message: AdaptMessage) => M,
) =>
  h.div
    .class("rr-tabs")
    .attrs({ role: "group", "aria-label": "Change" })
    .children(
      Arr.map(CHANGE_KINDS, ([kind, label]) =>
        h.button
          .key(kind)
          .class("rr-tab")
          .attrs({ type: "button", "aria-pressed": ariaFlag(kind === draft.kind) })
          .on("click", send(AdaptMessage.ChoseKind({ kind })))
          .children(label),
      ),
    );

/** The actions of a plan change: undo, and preview, or cancel and apply while it shows. */
const adaptActions = <M>(h: Html.H<M>, view: SeasonView, send: (message: AdaptMessage) => M) => {
  const undo = view.undo.length;
  const canPreview = proposalOf({ ...view, draft: { ...view.draft, previewing: true } }) !== null;
  const action = (key: string, quiet: boolean, message: AdaptMessage, text: string) =>
    h.button
      .key(key)
      .attr("type", "button")
      .class("rr-button", quiet && "rr-button-quiet")
      .disabled((view.blocked && key !== "discard") || (key === "preview" && !canPreview))
      .on("click", send(message))
      .children(text);
  return h.div
    .class("rr-plan-adapt-actions")
    .children(
      undo === 0
        ? null
        : action(
            "undo",
            true,
            AdaptMessage.Undid(),
            `Undo ${undo} ${undo === 1 ? "change" : "changes"}`,
          ),
      view.draft.previewing
        ? [
            action("discard", true, AdaptMessage.Discarded(), "Cancel"),
            action("apply", false, AdaptMessage.Applied(), "Apply plan change"),
          ]
        : action("preview", false, AdaptMessage.Previewed(), "Preview change"),
    );
};

/**
 * The adapt plan card: the kind of a change, its days and its first week,
 * the preview of the changed weeks, the applied changes, and the actions.
 * A change applies only after its preview.
 */
export const adaptCard = <M>(
  h: Html.H<M>,
  view: SeasonView,
  send: (message: AdaptMessage) => M,
): View.Content<M> => {
  const { block } = view;
  const { applied, proposal, preview } = seasonPreview(view);
  const rows = planDiff(applied, preview);
  return h.section
    .class("rr-card", "rr-plan-adapt")
    .attr("aria-label", "Adapt plan")
    .children(
      h.div
        .class("rr-plan-card-head")
        .children(
          h.h2.class("rr-plan-card-name").children("Adapt plan"),
          changeKindTabs(h, view, send),
        ),
      changeTrigger(h, view, send),
      proposal === null ? null : diffTable(h, block, applied, preview),
      block.adaptations.length === 0 ? null : changeList(h, view, send),
      h.div
        .class("rr-plan-adapt-foot")
        .children(
          h.p.children(
            proposal === null
              ? null
              : `${rows.length} ${rows.length === 1 ? "week changes" : "weeks change"}`,
          ),
          adaptActions(h, view, send),
        ),
    );
};

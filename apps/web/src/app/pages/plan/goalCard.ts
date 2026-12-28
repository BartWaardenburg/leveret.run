/**
 * The goal race of the race page: the card with the predicted range and what
 * the goal needs, the form that changes the goal, and the choice after
 * another device changed the plan first.
 */
import type { GoalRace, TrainingPlan } from "@leveret/contract/Plan";
import type { PredictionDocument, RacePrediction } from "@leveret/contract/Prediction";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type * as HttpClient from "effect/http/HttpClient";
import type { AtomRegistry } from "effect/reactivity";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { dateText, weekdayDateText } from "../../dateText.ts";
import {
  clockText,
  numberText,
  signedClock,
  signedWhole,
  wholeChange,
  MISSING,
} from "../../format.ts";
import { OfflineBanner } from "../../OfflineBanner.ts";
import {
  daysBetween,
  goalClockProblem,
  goalSeconds,
  planDiff,
  raceInText,
  seasonOf,
} from "../../plan.ts";
import type { PlanSubmission } from "../../planWrite.ts";
import {
  predictionFor,
  type PredictionGap,
  raceName,
  rangeTextOf,
  targetFor,
} from "../../prediction.ts";
import { AppRoute } from "../../routes.ts";
import { distanceNumber, paceIn, paceNumber } from "../../units.ts";
import { ariaFlag } from "../../view.ts";
import {
  CHOICE_NAMES,
  DistanceChoice,
  type GoalForm,
  goalMetres,
  goalTime,
  isRaceDay,
} from "./goalForm.ts";
import { rangeTrack } from "./rangeTrack.ts";

/** What the runner does with the goal race. */
export const GoalMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  ToggledRaces: {},
  TypedName: { name: Schema.String },
  ChoseDistance: { distance: DistanceChoice },
  TypedLength: { length: Schema.String },
  ChoseDate: { date: Schema.String },
  TypedTime: { time: Schema.String },
  Stored: {},
  Deleted: {},
});

export type GoalMessage = typeof GoalMessage.Type;

type Send<M> = (message: GoalMessage) => M;

/** The button that opens the form. It takes the focus after the form closes. */
export const EDIT_GOAL_REF = Html.ref("EditGoal", "button");

/** The first field of the form. */
export const GOAL_NAME_REF = Html.ref("GoalName", "input");

/** The card of the choice after a conflict. */
export const CONFLICT_REF = Html.ref("PlanConflict", "section");

/** A view that can hold the banner of a lost prediction, which reads the API again. */
type PredictionView<M> = View.Content<M, AtomRegistry.AtomRegistry | HttpClient.HttpClient>;

/** What the goal card shows. */
export interface GoalView {
  readonly race: GoalRace | null;
  readonly document: PredictionDocument | null;
  readonly gap: PredictionGap | null;
  readonly unit: DistanceUnit;
  readonly today: string | null;
  /** `true` while no change is possible. */
  readonly blocked: boolean;
  /** `true` while the table of the runner's own races shows. */
  readonly racesOpen: boolean;
}

/** The state of a card without a prediction, or `null` when there is one. */
export const gapView = <M>(h: Html.H<M>, gap: PredictionGap | null): PredictionView<M> | null => {
  switch (gap) {
    case null:
      return null;
    case "loading":
      return h.div
        .class("rr-plan-gap")
        .attrs({ "aria-busy": "true", role: "group", "aria-label": "Prediction" })
        .children(h.i.class("rr-skeleton"), h.i.class("rr-skeleton"));
    case "failed":
      return OfflineBanner(h, { key: "prediction", props: { loss: "prediction" } });
    case "no-cp":
      return h.a.class("rr-plan-gap").attr("href", AppRoute.Fitness.href()).children("No CP");
    case "too-few-runs":
      return h.p.class("rr-plan-gap", "rr-muted").children("Needs 3 runs with power");
  }
};

/** The days to a race, or `null` without today and after the race. */
export const daysLeftOf = (race: GoalRace, today: string | null): number | null => {
  const days = today === null ? null : daysBetween(today, race.date);
  return days === null || days < 0 ? null : days;
};

/** A number of days in words, such as `48 days`. */
export const daysText = (days: number): string => `${days} ${days === 1 ? "day" : "days"}`;

/** The tag of the race with the days to go. */
const goalTags = <M>(h: Html.H<M>, race: GoalRace, today: string | null) => {
  const daysLeft = daysLeftOf(race, today);
  return h.div
    .class("rr-plan-goal-tags")
    .children(
      h.span.class("rr-plan-tag").children("A race"),
      daysLeft === null ? null : h.span.class("rr-micro").children(`${daysText(daysLeft)} to go`),
    );
};

/** The head of the card: the days to go, the race and its date, and the button of the form. */
const goalHead = <M>(h: Html.H<M>, { race, today, blocked }: GoalView, send: Send<M>) =>
  h.div
    .class("rr-plan-goal-head")
    .attr("data-goal", race === null ? "none" : undefined)
    .children(
      race === null ? null : goalTags(h, race, today),
      h.div
        .class("rr-plan-goal-name")
        .children(
          h.h2(race === null ? "No goal" : race.name),
          race === null ? null : h.span(weekdayDateText(race.date)),
        ),
      h.button
        .ref(EDIT_GOAL_REF)
        .class("rr-button", race !== null && "rr-button-quiet")
        .attr("type", "button")
        .disabled(blocked)
        .on("click", send(GoalMessage.Opened()))
        .children(race === null ? "Add goal" : "Edit goal"),
    );

/** The cells of a time now and for the goal, in whole seconds. */
const clockCells = (now: number | null, goal: number): ReadonlyArray<string> =>
  now === null
    ? ["", clockText(goal), ""]
    : [clockText(now), clockText(goal), signedClock(Math.round(goal) - Math.round(now))];

/** The cells of the CP now and for the goal. */
const cpCells = (
  cp: number | null,
  target: ReturnType<typeof targetFor>,
): ReadonlyArray<string> => {
  const now = cp === null ? "" : numberText(cp);
  if (target === null) {
    return [now, "", ""];
  }
  const { requiredCpWatts, gapWatts } = target;
  return [
    now,
    numberText(requiredCpWatts),
    cp === null ? signedWhole(gapWatts) : wholeChange(cp, requiredCpWatts),
  ];
};

/** The pace of a time over a distance, in whole seconds for each unit. */
const wholePace = (seconds: number, metres: number, unit: DistanceUnit): number =>
  Math.round(paceIn(seconds / (metres / 1000), unit) ?? 0);

/** What the goal needs: the time, the pace and the CP, now and for the goal. */
const needsTable = <M>(
  h: Html.H<M>,
  race: GoalRace,
  document: PredictionDocument | null,
  prediction: RacePrediction | null,
  unit: DistanceUnit,
) => {
  const goal = goalSeconds(race);
  const pace =
    prediction === null ? null : wholePace(prediction.seconds, prediction.distanceM, unit);
  return compareTable(h, {
    label: "Goal needs",
    columns: ["Measure", "Now", "Target", "Gap"],
    strong: [0, 1],
    rows: [
      { key: "time", name: "Time", cells: clockCells(prediction?.seconds ?? null, goal) },
      {
        key: "pace",
        name: `Pace /${unit}`,
        cells: clockCells(pace, wholePace(goal, race.distanceKm * 1000, unit)),
      },
      {
        key: "cp",
        name: "CP W",
        cells: cpCells(document?.cpWatts ?? null, targetFor(document, race)),
      },
    ],
  });
};

/** The time of each method. A method without a value has an empty cell. */
const methodsTable = <M>(h: Html.H<M>, prediction: RacePrediction) => {
  const row = (name: string, seconds: number | undefined) => ({
    key: name,
    name,
    cells: [seconds === undefined ? "" : clockText(seconds)],
  });
  return compareTable(h, {
    label: "Methods",
    columns: ["Method", "Time"],
    strong: [0],
    rows: [
      row("Power", prediction.seconds),
      row("Riegel", prediction.riegelSeconds),
      row("Daniels", prediction.danielsSeconds),
    ],
  });
};

const RACES_ID = "plan-own-races";

/** The races of the runner with the prediction from the days before each race. */
const racesTable = <M>(h: Html.H<M>, { backtest }: PredictionDocument, unit: DistanceUnit) => {
  const error = backtest.medianAbsErrorPct;
  return h.div.attr("id", RACES_ID).children(
    compareTable(h, {
      label: "Own races",
      columns: [
        "Race",
        `Distance ${unit}`,
        "Predicted",
        "Low",
        "High",
        "Actual",
        "Error %",
        "In range",
      ],
      strong: [4],
      rows: Arr.map(backtest.rows, (row) => ({
        key: row.runId,
        name: dateText(row.date),
        cells: [
          distanceNumber(row.distanceM, unit, 1),
          clockText(row.predictedSeconds),
          clockText(row.lowSeconds),
          clockText(row.highSeconds),
          clockText(row.actualSeconds),
          numberText(row.errorPct, 1),
          row.held ? "Yes" : "No",
        ],
      })),
      foot: {
        key: "sum",
        name: "Median error",
        cells: [
          "",
          "",
          "",
          "",
          "",
          error === undefined ? "" : numberText(error, 1),
          `${backtest.heldCount} of ${backtest.raceCount}`,
        ],
      },
    }),
  );
};

/** Where the range comes from, with the button that shows the races behind it. */
const rangeSource = <M>(
  h: Html.H<M>,
  { document, racesOpen }: GoalView,
  prediction: RacePrediction,
  send: Send<M>,
) => {
  const races = document?.backtest.raceCount ?? 0;
  return h.div.class("rr-plan-range-source").children(
    h.span
      .class("rr-micro")
      .children(
        prediction.rangeSource === "own-races"
          ? `Range from ${races} ${races === 1 ? "race" : "races"}`
          : "Range from published error",
      ),
    races === 0
      ? null
      : h.button
          .attrs({
            type: "button",
            "aria-label": "Own races",
            "aria-expanded": ariaFlag(racesOpen),
            "aria-controls": racesOpen ? RACES_ID : undefined,
          })
          .class("rr-plan-info")
          .on("click", send(GoalMessage.ToggledRaces()))
          .children("i"),
  );
};

/** The goal time and the predicted range in large numbers. The range is olive when the goal is inside it. */
const goalReadouts = <M>(h: Html.H<M>, race: GoalRace, prediction: RacePrediction | null) => {
  const goal = goalSeconds(race);
  const isInside =
    prediction !== null && goal >= prediction.lowSeconds && goal <= prediction.highSeconds;
  return h.dl.class("rr-plan-goal-stats").children(
    h.div.children(h.dt("Goal"), h.dd.class("rr-plan-goal-value").children(clockText(goal))),
    prediction === null
      ? null
      : h.div.children(
          h.dt("Predicted"),
          h.dd
            .class("rr-plan-goal-value")
            .attr("data-tone", isInside ? "in" : undefined)
            .children(
              clockText(prediction.lowSeconds),
              h.small(" to "),
              clockText(prediction.highSeconds),
            ),
        ),
  );
};

/** The range on its axis with its source, or why there is no range. */
const goalRange = <M>(
  h: Html.H<M>,
  view: GoalView,
  race: GoalRace,
  prediction: RacePrediction | null,
  send: Send<M>,
): ReadonlyArray<PredictionView<M> | null> => {
  if (prediction !== null) {
    return [rangeTrack(h, prediction, goalSeconds(race)), rangeSource(h, view, prediction, send)];
  }
  return view.gap === null
    ? [h.p.class("rr-plan-gap", "rr-muted").children("No prediction")]
    : [gapView(h, view.gap)];
};

/** The goal and its prediction beside the tables, and the own races below both. */
const goalBody = <M>(h: Html.H<M>, view: GoalView, race: GoalRace, send: Send<M>) => {
  const { document, unit } = view;
  const prediction = predictionFor(document, race.distanceKm * 1000);
  return [
    h.div
      .key("goal")
      .class("rr-plan-goal-columns")
      .children(
        h.div
          .class("rr-plan-goal-main")
          .children(
            goalHead(h, view, send),
            goalReadouts(h, race, prediction),
            goalRange(h, view, race, prediction, send),
          ),
        h.div
          .class("rr-plan-goal-tables")
          .children(
            needsTable(h, race, document, prediction, unit),
            prediction === null ? null : methodsTable(h, prediction),
          ),
      ),
    prediction !== null && document !== null && view.racesOpen
      ? racesTable(h, document, unit)
      : null,
  ];
};

/** The predictions of the race distances, for a runner without a goal. */
const standardTable = <M>(h: Html.H<M>, document: PredictionDocument, unit: DistanceUnit) =>
  compareTable(h, {
    label: "Predictions",
    columns: ["Distance", "Low", "Predicted", "High"],
    strong: [1],
    rows: Arr.map(document.standard, (prediction) => ({
      key: String(prediction.distanceM),
      name: raceName(prediction.distanceM, unit),
      cells: [
        clockText(prediction.lowSeconds),
        clockText(prediction.seconds),
        clockText(prediction.highSeconds),
      ],
    })),
  });

/** The card of the goal race, or of a runner without one. */
export const goalCard = <M>(h: Html.H<M>, view: GoalView, send: Send<M>): PredictionView<M> => {
  const { race, document, gap, unit } = view;
  return h.section
    .key("goal")
    .class("rr-card", "rr-plan-goal")
    .attr("aria-label", "Race goal")
    .children(
      race !== null
        ? goalBody(h, view, race, send)
        : [
            goalHead(h, view, send),
            gapView(h, gap),
            document === null || document.standard.length === 0
              ? null
              : standardTable(h, document, unit),
          ],
    );
};

/** What the form shows besides its fields. */
interface GoalFormView extends Omit<GoalView, "racesOpen"> {
  readonly form: GoalForm;
  /** `true` when the fields give a goal race that can be stored. */
  readonly canStore: boolean;
  readonly isSending: boolean;
  /** Why the last write did not succeed, or `null`. */
  readonly failure: string | null;
}

/** The distance choices, and the field of another length. */
const distanceFields = <M>(h: Html.H<M>, { form, unit }: GoalFormView, send: Send<M>) => [
  h.div
    .key("distance")
    .class("rr-field")
    .children(
      h.span("Distance"),
      h.div
        .class("rr-tabs")
        .attrs({ role: "group", "aria-label": "Distance" })
        .children(
          Arr.map(DistanceChoice.literals, (distance) =>
            h.button
              .key(distance)
              .class("rr-tab")
              .attrs({ type: "button", "aria-pressed": ariaFlag(distance === form.distance) })
              .on("click", send(GoalMessage.ChoseDistance({ distance })))
              .children(CHOICE_NAMES[distance]),
          ),
        ),
    ),
  form.distance === "other"
    ? h.label
        .key("length")
        .class("rr-field")
        .children(
          `Distance ${unit}`,
          h.input
            .class("rr-input")
            .attrs({
              type: "text",
              inputmode: "decimal",
              "aria-invalid": lengthProblem(form, unit) === null ? undefined : "true",
              "aria-label": `Distance ${unit}`,
              "aria-describedby": LENGTH_NOTE,
            })
            .value(form.length)
            .on("input", ({ value }) => send(GoalMessage.TypedLength({ length: value }))),
          fieldNote(
            h,
            LENGTH_NOTE,
            lengthProblem(form, unit),
            isEmpty(form.length) ? "Enter a distance" : null,
          ),
        )
    : null,
];

const LENGTH_NOTE = "goal-length-note";
const DATE_NOTE = "goal-date-note";
const TIME_NOTE = "goal-time-note";

const isEmpty = (text: string): boolean => Str.trim(text) === "";

/** What is wrong with the typed length, or `null`. An empty field is not wrong yet. */
const lengthProblem = (form: GoalForm, unit: DistanceUnit): string | null =>
  isEmpty(form.length) || goalMetres(form, unit) !== null ? null : "Use a number above 0, like 5.5";

/** The note below a field: a problem, what an empty field needs, or a fact about the value. */
const fieldNote = <M>(h: Html.H<M>, id: string, problem: string | null, fact: string | null) =>
  h.small
    .attrs({ id, "aria-live": "polite" })
    .attr("data-tone", problem === null ? undefined : "problem")
    .children(problem ?? fact);

const dateField = <M>(h: Html.H<M>, { form, today }: GoalFormView, send: Send<M>) => {
  const problem = form.date === "" || isRaceDay(form.date, today) ? null : "Date is in the past";
  const days = today === null ? null : daysBetween(today, form.date);
  return h.label
    .key("date")
    .class("rr-field")
    .children(
      "Race date",
      h.input
        .class("rr-input")
        .attrs({
          type: "date",
          min: today ?? undefined,
          "aria-invalid": problem === null ? undefined : "true",
          "aria-label": "Race date",
          "aria-describedby": DATE_NOTE,
        })
        .value(form.date)
        .on("change", ({ value }) => send(GoalMessage.ChoseDate({ date: value }))),
      fieldNote(
        h,
        DATE_NOTE,
        problem,
        form.date === "" ? "Enter a date" : days === null ? null : `in ${raceInText(days)}`,
      ),
    );
};

const timeField = <M>(h: Html.H<M>, { form, unit }: GoalFormView, send: Send<M>) => {
  const metres = goalMetres(form, unit);
  const seconds = goalTime(form, unit);
  const problem = isEmpty(form.time) ? null : goalClockProblem(form.time, metres);
  return h.label
    .key("time")
    .class("rr-field")
    .children(
      "Target time",
      h.input
        .class("rr-input")
        .attrs({
          type: "text",
          inputmode: "numeric",
          placeholder: "h:mm:ss",
          autocomplete: "off",
          "aria-invalid": problem === null ? undefined : "true",
          "aria-label": "Target time",
          "aria-describedby": TIME_NOTE,
        })
        .value(form.time)
        .on("input", ({ value }) => send(GoalMessage.TypedTime({ time: value }))),
      fieldNote(
        h,
        TIME_NOTE,
        problem,
        isEmpty(form.time)
          ? "Enter a time"
          : seconds === null || metres === null
            ? null
            : `${paceNumber(seconds / (metres / 1000), unit)} /${unit}`,
      ),
    );
};

/** The form of the goal race. It stays open until the server stored its goal. */
export const goalFormCard = <M>(
  h: Html.H<M>,
  view: GoalFormView,
  send: Send<M>,
): View.Content<M> => {
  const { form, race, document, unit, isSending, failure, blocked } = view;
  const metres = goalMetres(form, unit);
  const prediction = metres === null ? null : predictionFor(document, metres);
  const button = (text: string, message: GoalMessage, off: boolean) =>
    h.button
      .key(text)
      .attr("type", "button")
      .class("rr-button", "rr-button-quiet")
      .disabled(off)
      .on("click", send(message))
      .children(text);
  return h.form
    .key("goal-form")
    .class("rr-card", "rr-plan-goal", "rr-plan-goal-form")
    .attrs({ "aria-label": "Race goal", novalidate: "" })
    .on("submit", () => send(GoalMessage.Stored()))
    .children(
      h.div
        .class("rr-plan-card-head")
        .children(
          h.h2.class("rr-plan-card-name").children(race === null ? "New goal" : "Edit goal"),
          race === null
            ? null
            : button(
                "Delete goal",
                GoalMessage.Deleted(),
                blocked || isSending || failure !== null,
              ),
        ),
      h.fieldset
        .class("rr-dialog-fields", "rr-plan-goal-inputs")
        .attr("aria-label", "Goal")
        .disabled(isSending)
        .children(
          h.label
            .key("name")
            .class("rr-field")
            .children(
              "Race",
              h.input
                .ref(GOAL_NAME_REF)
                .class("rr-input")
                .attrs({ type: "text", autocomplete: "off" })
                .value(form.name)
                .on("input", ({ value }) => send(GoalMessage.TypedName({ name: value }))),
            ),
          distanceFields(h, view, send),
          dateField(h, view, send),
          timeField(h, view, send),
        ),
      failure === null ? null : h.p.attr("role", "alert").class("rr-alert").children(failure),
      h.div.class("rr-plan-adapt-foot").children(
        h.p.children(
          prediction === null
            ? null
            : [h.span.class("rr-micro").children("Predicted now"), " ", rangeTextOf(prediction)],
        ),
        h.div.class("rr-plan-adapt-actions").children(
          button("Cancel", GoalMessage.Closed(), isSending),
          h.button
            .key("store")
            .attr("type", "submit")
            .class("rr-button")
            .disabled(isSending || (failure === null && (blocked || !view.canStore)))
            .children(isSending ? "Saving" : failure === null ? "Save goal" : "Retry"),
        ),
      ),
    );
};

/** The values of a goal race in a table of two versions. */
const goalCells = (race: GoalRace | null, unit: DistanceUnit): ReadonlyArray<string> =>
  race === null
    ? ["No goal", MISSING, MISSING, MISSING]
    : [
        race.name,
        dateText(race.date),
        distanceNumber(race.distanceKm * 1000, unit, 1),
        clockText(goalSeconds(race)),
      ];

/**
 * The choice after another device changed the plan first: both versions side
 * by side, the newer plan, and the change of the runner on top of it.
 */
export const conflictCard = <M>(
  h: Html.H<M>,
  view: {
    readonly submission: PlanSubmission;
    readonly newer: TrainingPlan | null;
    readonly unit: DistanceUnit;
    /** `true` when the change has a place on the newer plan. */
    readonly canKeep: boolean;
    /** `true` while the newer plan did not load. */
    readonly blocked: boolean;
  },
  choices: { readonly newer: M; readonly mine: M },
): View.Content<M> => {
  const { submission, newer, unit, blocked } = view;
  const mine = goalCells(submission.goalRace, unit);
  const theirs = goalCells(newer?.goalRace ?? null, unit);
  const weeks = planDiff(seasonOf(newer?.blockWeeks ?? []), seasonOf(submission.block.weeks));
  return h.section
    .key("conflict")
    .ref(CONFLICT_REF)
    .class("rr-card", "rr-plan-conflict")
    .attrs({ "aria-label": "Changed elsewhere", tabindex: "-1" })
    .children(
      h.h2.class("rr-plan-card-name").children("Changed elsewhere"),
      compareTable(h, {
        label: "Plan versions",
        columns: ["Measure", "Yours", "Newer"],
        strong: [0, 1],
        rows: [
          ...Arr.map(["Race", "Race date", `Distance ${unit}`, "Target time"], (name, index) => ({
            key: name,
            name,
            cells: [mine[index] ?? "", theirs[index] ?? ""],
          })),
          {
            key: "adaptations",
            name: "Plan changes",
            cells: [
              String(submission.block.adaptations.length),
              String(newer?.adaptations.length ?? 0),
            ],
          },
          ...Arr.map(weeks, (row) => ({
            key: `week-${row.week}`,
            name: `Week ${row.week} budget`,
            cells: [String(row.after), String(row.before)],
          })),
        ],
      }),
      h.div.class("rr-plan-adapt-actions").children(
        h.button
          .key("newer")
          .attr("type", "button")
          .class("rr-button", view.canKeep && "rr-button-quiet")
          .disabled(blocked)
          .on("click", choices.newer)
          .children("Use newer plan"),
        view.canKeep
          ? h.button
              .key("mine")
              .attr("type", "button")
              .class("rr-button")
              .disabled(blocked)
              .on("click", choices.mine)
              .children("Use my change")
          : null,
      ),
    );
};

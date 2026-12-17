import type {
  CreateStretchRequest,
  PersonalStretch,
  StretchAttempt,
} from "@leveret/contract/Stretches";
import { heartRateMicroBar, resultPill } from "@leveret/ui/components/EffortView";
import { icon } from "@leveret/ui/components/icons";
import { heartRateBar } from "@leveret/ui/geometry/effort";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  type Checked,
  FormState,
  formActions,
  formInput,
  submitForm,
  typedNumber,
} from "../../forms.ts";
import { clockText, numberText } from "../../format.ts";
import {
  LeveretClient,
  ListStretches,
  StretchesTag,
  writeFailureText,
  userQueryArgs,
} from "../../leveret.ts";
import { cardHeading, headCell, loading, numberCell, readFailure } from "../../view.ts";

/** The text fields of the new stretch form. */
const StretchForm = Schema.Struct({
  name: Schema.String,
  distanceM: Schema.String,
  elevationGainM: Schema.String,
  avgGradePct: Schema.String,
});

type StretchForm = typeof StretchForm.Type;

/** The field names of the form. */
const FormField = Schema.Literals(["name", "distanceM", "elevationGainM", "avgGradePct"]);

const EMPTY_FORM: StretchForm = { name: "", distanceM: "", elevationGainM: "", avgGradePct: "" };

const StretchesMessage = UiSchema.TaggedEnum({
  OpenedForm: {},
  ClosedForm: {},
  UpdatedField: { field: FormField, text: Schema.String },
  SubmittedForm: {},
  SavedStretch: { name: Schema.String },
  FailedStretch: { reason: Schema.String },
});

type StretchesMessage = typeof StretchesMessage.Type;

/** Saves one Personal Stretch with `POST /stretches`. */
class CreateStretch extends Command.Service<CreateStretch>()("leveret/CreateStretch", {
  args: {
    name: Schema.NonEmptyString,
    distanceM: Schema.Finite,
    elevationGainM: Schema.Finite,
    avgGradePct: Schema.Finite,
  },
  success: StretchesMessage,
  invalidates: () => [StretchesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return (payload) =>
        client.stretches.create({ payload }).pipe(
          Effect.match({
            onSuccess: ({ stretch }) => StretchesMessage.SavedStretch({ name: stretch.name }),
            onFailure: (error) =>
              StretchesMessage.FailedStretch({ reason: writeFailureText(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The request of a filled form, or the reason that the form is not complete. */
export const stretchRequest = (form: StretchForm): Checked<CreateStretchRequest> => {
  const name = Str.trim(form.name);
  const distanceM = typedNumber(form.distanceM);
  const elevationGainM = typedNumber(form.elevationGainM) ?? 0;
  const avgGradePct = typedNumber(form.avgGradePct) ?? 0;
  if (name === "") {
    return { ok: false, reason: "Enter a name." };
  }
  if (distanceM === null || distanceM <= 0) {
    return { ok: false, reason: "Distance must be a positive number of metres." };
  }
  if (elevationGainM < 0) {
    return { ok: false, reason: "Gain cannot be negative." };
  }
  return { ok: true, request: { name, distanceM, elevationGainM, avgGradePct } };
};

/** The attempts of a stretch, newest first. */
const newestFirst = (attempts: ReadonlyArray<StretchAttempt>): ReadonlyArray<StretchAttempt> =>
  Arr.sort(
    attempts,
    Order.flip(Order.mapInput(Order.String, (attempt: StretchAttempt) => attempt.date)),
  );

/** The fastest time of a stretch, in seconds, or `null` without attempts. */
const bestSeconds = (attempts: ReadonlyArray<StretchAttempt>): number | null =>
  attempts.length === 0
    ? null
    : Arr.reduce(attempts, Infinity, (best, attempt) => Math.min(best, attempt.elapsedSeconds));

/** The highest value of a field over the attempts, or `null`. */
const highest = (
  attempts: ReadonlyArray<StretchAttempt>,
  field: (attempt: StretchAttempt) => number | null,
): number | null => {
  let high: number | null = null;
  for (const attempt of attempts) {
    const value = field(attempt);
    if (value !== null) {
      high = high === null ? value : Math.max(high, value);
    }
  }
  return high;
};

/** The change of an attempt against the best time: a best, or the seconds behind it. */
const deltaPill = <M>(h: Html.H<M>, attempt: StretchAttempt, best: number | null) => {
  if (best === null) {
    return null;
  }
  const behind = attempt.elapsedSeconds - best;
  return behind <= 0
    ? resultPill(h, "pr", clockText(attempt.elapsedSeconds), "Best")
    : resultPill(h, "under", `+${clockText(behind)}`, "vs best");
};

/** The efficiency bar of an attempt: its W/bpm as a share of the best W/bpm of the stretch. */
const efficiencyCell = <M>(h: Html.H<M>, value: number | null, best: number | null) =>
  h.td.class("rr-num").children(
    h.span.class("rr-cell-bar").children(
      numberText(value, 2),
      value === null || best === null || best <= 0
        ? null
        : h.span
            .class("rr-eff-bar")
            .attr("aria-hidden", "true")
            .children(h.span.style({ width: `${Math.round((value / best) * 100)}%` })),
    ),
  );

/** The heart rate cell of an attempt: the number and its micro-bar. */
const heartRateCell = <M>(h: Html.H<M>, bpm: number | null, highestBpm: number | null) => {
  const bar = heartRateBar(bpm, highestBpm);
  return h.td
    .class("rr-num")
    .children(
      h.span
        .class("rr-cell-bar")
        .children(numberText(bpm), bar === null ? null : heartRateMicroBar(h, bar)),
    );
};

const ATTEMPT_COLUMNS: ReadonlyArray<readonly [string, boolean]> = [
  ["Date", false],
  ["Time", true],
  ["Power W", true],
  ["HR bpm", true],
  ["W/bpm", true],
  ["vs best", true],
];

/** The attempts table of one stretch, newest first. */
const attemptsTable = <M>(h: Html.H<M>, stretch: PersonalStretch) => {
  const best = bestSeconds(stretch.attempts);
  const bestEfficiency = highest(stretch.attempts, (attempt) => attempt.efficiencyWPerBpm);
  const highestBpm = highest(stretch.attempts, (attempt) => attempt.averageHeartRateBpm);
  return h.div
    .class("rr-table-wrap")
    .attrs({ tabindex: "0", role: "region", "aria-label": `${stretch.name} attempts` })
    .children(
      h.table
        .class("rr-table")
        .attr("aria-label", `${stretch.name} attempts`)
        .children(
          h.thead(
            h.tr(Arr.map(ATTEMPT_COLUMNS, ([label, numeric]) => headCell(h, label, numeric))),
          ),
          h.tbody(
            Arr.map(newestFirst(stretch.attempts), (attempt) =>
              h.tr
                .key(attempt.id)
                .children(
                  h.td(attempt.date),
                  numberCell(h, clockText(attempt.elapsedSeconds), attempt.elapsedSeconds === best),
                  numberCell(h, numberText(attempt.averagePowerW)),
                  heartRateCell(h, attempt.averageHeartRateBpm, highestBpm),
                  efficiencyCell(h, attempt.efficiencyWPerBpm, bestEfficiency),
                  h.td.class("rr-num").children(deltaPill(h, attempt, best)),
                ),
            ),
          ),
        ),
    );
};

/** One stretch: the name, the numbers, and the attempts table. */
const stretchCard = <M>(h: Html.H<M>, stretch: PersonalStretch) =>
  h.article
    .key(stretch.id)
    .class("rr-card", "rr-card-pad")
    .attr("aria-label", stretch.name)
    .children(
      h.div
        .class("rr-card-head")
        .children(
          h.h3.class("rr-card-title").children(stretch.name),
          h.dl
            .class("rr-stat-line")
            .children(
              h.div(h.dt("Distance"), h.dd(`${numberText(stretch.distanceM)} m`)),
              h.div(h.dt("Gain"), h.dd(`${numberText(stretch.elevationGainM)} m`)),
              h.div(h.dt("Grade"), h.dd(`${numberText(stretch.avgGradePct, 1)}%`)),
              h.div(h.dt("Best"), h.dd(clockText(bestSeconds(stretch.attempts)))),
            ),
        ),
      stretch.attempts.length === 0
        ? h.p.class("rr-muted").style({ margin: "0" }).children("No attempts.")
        : attemptsTable(h, stretch),
    );

/** The new stretch form. */
const stretchForm = (h: Html.H<StretchesMessage>, form: StretchForm, state: FormState) =>
  h.form
    .class("rr-card", "rr-card-pad", "rr-form")
    .attrs({ "aria-label": "New stretch", novalidate: "" })
    .on("submit", () => StretchesMessage.SubmittedForm())
    .children(
      formInput(h, { name: "name", label: "Name", numeric: false }, form.name, (text) =>
        StretchesMessage.UpdatedField({ field: "name", text }),
      ),
      formInput(
        h,
        { name: "distanceM", label: "Distance (m)", numeric: true },
        form.distanceM,
        (text) => StretchesMessage.UpdatedField({ field: "distanceM", text }),
      ),
      formInput(
        h,
        { name: "elevationGainM", label: "Gain (m)", numeric: true },
        form.elevationGainM,
        (text) => StretchesMessage.UpdatedField({ field: "elevationGainM", text }),
      ),
      formInput(
        h,
        { name: "avgGradePct", label: "Grade (%)", numeric: true },
        form.avgGradePct,
        (text) => StretchesMessage.UpdatedField({ field: "avgGradePct", text }),
      ),
      formActions(h, state, "Save stretch", StretchesMessage.ClosedForm()),
    );

/**
 * The Personal Stretches: each stretch with its distance, gain, grade and
 * best time, and its attempts with power, heart rate, efficiency and the
 * gap to the best time. A form adds a new stretch.
 */
export const StretchesLibrary = Html.component({
  name: "StretchesLibrary",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({
    form: StretchForm,
    state: FormState,
    saved: Schema.NullOr(Schema.String),
  }),
  message: StretchesMessage,
  queries: {
    stretches: { query: ListStretches, args: userQueryArgs },
  },
})
  .make({
    init: () => ({ form: EMPTY_FORM, state: FormState.Closed(), saved: null }),
    update: {
      OpenedForm: ($) => $.evolve({ state: FormState.Open(), saved: null }),
      UpdatedField: ($, { field, text }) =>
        $.evolve({ form: (form) => ({ ...form, [field]: text }) }),
      ClosedForm: ($) => $.evolve({ state: FormState.Closed(), form: EMPTY_FORM }),
      SubmittedForm: ($) =>
        submitForm($.model.state, stretchRequest($.model.form), {
          ignore: () => $.evolve({}),
          send: (request) =>
            $.evolve({ state: FormState.Saving() }).run(CreateStretch.make(request)),
          fail: (reason) => $.evolve({ state: FormState.Failed({ reason }) }),
        }),
      SavedStretch: ($, { name }) =>
        $.evolve({ state: FormState.Closed(), form: EMPTY_FORM, saved: name }),
      FailedStretch: ($, { reason }) => $.evolve({ state: FormState.Failed({ reason }) }),
    },
    view: (h, model) =>
      h.section
        .class("rr-stack")
        .attr("aria-label", "Stretches")
        .children(
          h.div
            .class("rr-card-head")
            .style({ margin: "0" })
            .children(
              cardHeading(h, "Personal Stretches"),
              model.state._tag === "Closed"
                ? h.button
                    .attr("type", "button")
                    .class("rr-button")
                    .on("click", StretchesMessage.OpenedForm())
                    .children(icon(h, "plus", 16), "New stretch")
                : null,
            ),
          model.saved === null
            ? null
            : h.p.attr("role", "status").class("rr-status").children(`Saved: ${model.saved}`),
          model.state._tag === "Closed" ? null : stretchForm(h, model.form, model.state),
          AsyncResult.match(h.queries.stretches, {
            onInitial: () => loading(h),
            onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
            onSuccess: ({ value }) =>
              value.stretches.length === 0
                ? h.p.class("rr-muted").children("No stretches.")
                : h.div
                    .class("rr-stack")
                    .children(Arr.map(value.stretches, (stretch) => stretchCard(h, stretch))),
          }),
        ),
  })
  .pipe(Component.provide(Layer.mergeAll(ListStretches.layer, CreateStretch.layer)));

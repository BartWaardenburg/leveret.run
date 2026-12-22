/**
 * The button that makes the weeks and the runs of the plan, and its dialog.
 * The server first gives the difference without a write. The runner applies
 * that difference with its token. A difference that changed in the meantime
 * shows again before anything is stored.
 */
import { PlanRefusedError } from "@leveret/contract/Errors";
import {
  type GeneratePlanResponse,
  GeneratePlanResponse as GeneratePlanResponseSchema,
  type PlanRun,
} from "@leveret/contract/Generation";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { dayMonthText } from "../../dateText.ts";
import { numberText, signedTenths, signedWhole } from "../../format.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import {
  GetPlan,
  isConflict,
  LeveretClient,
  PlanTag,
  ScheduleTag,
  withAnswerLimit,
  writeFailureText,
} from "../../leveret.ts";
import { asUser } from "../../pageUser.ts";
import { PHASE_NAMES } from "../../plan.ts";
import { AppRoute } from "../../routes.ts";
import { NO_ANSWER } from "../../scheduled.ts";
import { distanceNumber } from "../../units.ts";

/** Why the server makes no plan. */
const RefusalReason = PlanRefusedError.fields.reason;

type RefusalReason = typeof RefusalReason.Type;

const GenerateAnswer = UiSchema.TaggedEnum({
  Planned: { response: GeneratePlanResponseSchema },
  /** The difference is not the one of the token any more. */
  Conflicted: {},
  Refused: { reason: RefusalReason },
  Failed: { reason: Schema.String },
});

type GenerateAnswer = typeof GenerateAnswer.Type;

/** Asks for a difference, or writes the difference of a token, with `POST /plan/generate`. */
class GeneratePlan extends Command.Service<GeneratePlan>()("leveret/GeneratePlan", {
  args: { userId: Schema.String, applyToken: Schema.NullOr(Schema.String) },
  success: GenerateAnswer,
  mode: "queue",
  invalidates: ({ applyToken }) => (applyToken === null ? [] : [PlanTag, ScheduleTag]),
  writes: (answer, { userId }) =>
    answer._tag === "Planned" && answer.response.applied
      ? [GetPlan.set({ userId }, { version: 1, plan: answer.response.plan })]
      : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, applyToken }) =>
        client.plan.generate({ payload: applyToken === null ? {} : { applyToken } }).pipe(
          withAnswerLimit,
          Effect.match({
            onSuccess: (response) => GenerateAnswer.Planned({ response }),
            onFailure: (error) => {
              if (Schema.is(PlanRefusedError)(error)) {
                return GenerateAnswer.Refused({ reason: error.reason });
              }
              return isConflict(error)
                ? GenerateAnswer.Conflicted()
                : GenerateAnswer.Failed({ reason: writeFailureText(error) });
            },
          }),
          asUser(userId),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The dialog: closed, a difference on its way, the difference, its write, or the reason of an end. */
const Generation = UiSchema.TaggedEnum({
  Closed: {},
  Previewing: { changed: Schema.Boolean },
  Preview: { response: GeneratePlanResponseSchema, changed: Schema.Boolean },
  Applying: { response: GeneratePlanResponseSchema },
  Refused: { reason: RefusalReason },
  /** `response` is the difference that was not written, or `null` when no difference arrived. */
  Failed: { response: Schema.NullOr(GeneratePlanResponseSchema), reason: Schema.String },
});

type Generation = typeof Generation.Type;

const GenerateMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Applied: {},
  Retried: {},
  Answered: { request: Schema.Int, answer: GenerateAnswer },
});

type GenerateMessage = typeof GenerateMessage.Type;

/** The short text of each refusal. */
const REFUSALS: Readonly<Record<RefusalReason, string>> = {
  "no-goal": "No goal race",
  "race-in-past": "Race date is in the past",
  "race-too-far": "Race is more than 52 weeks away",
  "no-cp": "No CP",
  "invalid-date": "Plan has a date that does not exist",
};

/** Tells if a difference changes nothing. */
const isEmpty = ({ weeks, added, changed, removed }: GeneratePlanResponse): boolean =>
  added.length + changed.length + removed.length === 0 &&
  Arr.every(
    weeks,
    (week) =>
      Math.round(week.loadBefore) === Math.round(week.loadAfter) &&
      week.longKmBefore === week.longKmAfter,
  );

/** The change of each week. */
const weeksTable = <M>(h: Html.H<M>, { weeks }: GeneratePlanResponse, unit: DistanceUnit) => {
  const long = (km: number): string => distanceNumber(km * 1000, unit, 1);
  return compareTable(h, {
    label: "Plan change",
    columns: [
      "Week",
      "Phase",
      "Load before",
      "Load after",
      `Long ${unit} before`,
      `Long ${unit} after`,
      "Runs before",
      "Runs after",
      "Kept",
      "Fitness rise",
    ],
    strong: [2, 4, 6],
    rows: Arr.map(weeks, (week) => ({
      key: week.weekStart,
      name: dayMonthText(week.weekStart),
      cells: [
        PHASE_NAMES[week.phase],
        numberText(week.loadBefore),
        numberText(week.loadAfter),
        long(week.longKmBefore),
        long(week.longKmAfter),
        String(week.runsBefore),
        String(week.runsAfter),
        String(week.kept),
        signedTenths(week.fitnessRise),
      ],
    })),
  });
};

/** The runs that the difference adds or removes. */
const runsTable = <M>(h: Html.H<M>, label: string, runs: ReadonlyArray<PlanRun>) =>
  runs.length === 0
    ? null
    : compareTable(h, {
        label,
        columns: [label, "Workout", "Time min", "Load"],
        strong: [0],
        rows: Arr.map(runs, ({ id, date, name, totals }) => ({
          key: id,
          name: dayMonthText(date),
          cells: [
            name,
            totals.seconds === undefined ? "" : numberText(totals.seconds / 60),
            totals.load === undefined ? "" : numberText(totals.load),
          ],
        })),
      });

/** The runs that get another day or workout. */
const changedTable = <M>(h: Html.H<M>, { changed }: GeneratePlanResponse) =>
  changed.length === 0
    ? null
    : compareTable(h, {
        label: "Changed",
        columns: ["Changed", "Workout", "New day", "New workout", "Load change"],
        strong: [1, 2],
        rows: Arr.map(changed, ({ before, after }) => ({
          key: before.id,
          name: dayMonthText(before.date),
          cells: [
            before.name,
            dayMonthText(after.date),
            after.name,
            before.totals.load === undefined || after.totals.load === undefined
              ? ""
              : signedWhole(after.totals.load - before.totals.load),
          ],
        })),
      });

const difference = <M>(h: Html.H<M>, response: GeneratePlanResponse, unit: DistanceUnit) =>
  isEmpty(response)
    ? h.p.class("rr-muted").children("No changes")
    : h.div
        .class("rr-plan-difference")
        .children(
          weeksTable(h, response, unit),
          runsTable(h, "Added", response.added),
          changedTable(h, response),
          runsTable(h, "Removed", response.removed),
        );

/** The reason of a refusal. A missing CP links to the settings. */
const refusalText = (h: Html.H<GenerateMessage>, reason: keyof typeof REFUSALS) =>
  h.p
    .attr("role", "alert")
    .class("rr-alert")
    .children(
      reason === "no-cp"
        ? h.a.attr("href", AppRoute.Settings.href()).children(REFUSALS["no-cp"])
        : REFUSALS[reason],
    );

/** Tells that the difference is new because the plan changed after the first one. */
const changedNotice = (h: Html.H<GenerateMessage>, response: GeneratePlanResponse) =>
  isEmpty(response)
    ? null
    : h.p.attr("role", "alert").class("rr-alert").children("Changed elsewhere");

/** The content of the dialog for its state. */
const dialogBody = (
  h: Html.H<GenerateMessage>,
  generation: Generation,
  unit: DistanceUnit,
): View.Input<GenerateMessage> => {
  switch (generation._tag) {
    case "Closed":
      return null;
    case "Previewing":
      return h.div
        .class("rr-plan-gap")
        .attrs({ "aria-busy": "true", role: "group", "aria-label": "Plan change" })
        .children(h.i.class("rr-skeleton"), h.i.class("rr-skeleton"), h.i.class("rr-skeleton"));
    case "Preview":
      return [
        generation.changed ? changedNotice(h, generation.response) : null,
        difference(h, generation.response, unit),
      ];
    case "Applying":
      return difference(h, generation.response, unit);
    case "Refused":
      return refusalText(h, generation.reason);
    case "Failed":
      return [
        generation.response === null ? null : difference(h, generation.response, unit),
        h.p.attr("role", "alert").class("rr-alert").children(generation.reason),
      ];
  }
};

/** The buttons of the dialog. */
const dialogActions = (h: Html.H<GenerateMessage>, generation: Generation) => {
  const isApplying = generation._tag === "Applying";
  const canApply = generation._tag === "Preview" && !isEmpty(generation.response);
  const main = (text: string, message: GenerateMessage, off: boolean) =>
    h.button
      .key("main")
      .attr("type", "button")
      .class("rr-button")
      .disabled(off)
      .on("click", message)
      .children(text);
  return h.div.class("rr-dialog-actions").children(
    h.button
      .key("cancel")
      .attr("type", "button")
      .class("rr-button", "rr-button-quiet")
      .disabled(isApplying)
      .on("click", GenerateMessage.Closed())
      .children(isApplying || canApply || generation._tag === "Previewing" ? "Cancel" : "Close"),
    generation._tag === "Failed" ? main("Retry", GenerateMessage.Retried(), false) : null,
    canApply || isApplying
      ? main(isApplying ? "Saving" : "Apply plan change", GenerateMessage.Applied(), isApplying)
      : null,
  );
};

const ask = (userId: string, request: number, applyToken: string | null) =>
  GeneratePlan.make({ userId, applyToken }).pipe(
    Command.map((answer) => GenerateMessage.Answered({ request, answer })),
  );

/** The button of the season card and the dialog of the difference. */
export const GenerateCard = Html.component({
  name: "GenerateCard",
  props: Schema.Struct({
    userId: Schema.String,
    /** The state of the last generation, or `none` for a plan that no generation made. */
    generated: Schema.Literals(["none", "current", "stale"]),
    unit: Schema.Literals(["km", "mi"]),
    /** `true` while a change of the plan is open. */
    blocked: Schema.Boolean,
    shown: Schema.Boolean,
  }),
  model: Schema.Struct({
    generation: Generation,
    /** The number of the last request. Only its answer counts. */
    request: Schema.Int,
  }),
  message: GenerateMessage,
  // No command waits for an answer after Back or Forward.
  restore: ({ generation, request }) => ({
    generation:
      generation._tag === "Applying"
        ? Generation.Failed({ response: generation.response, reason: NO_ANSWER })
        : generation._tag === "Previewing"
          ? Generation.Closed()
          : generation,
    request,
  }),
})
  .make({
    init: () => ({ generation: Generation.Closed(), request: 0 }),
    update: {
      Opened: ($) => {
        const request = $.model.request + 1;
        return $.props.blocked || $.model.generation._tag !== "Closed"
          ? $.evolve({})
          : $.set({ generation: Generation.Previewing({ changed: false }), request }).run(
              ask($.props.userId, request, null),
            );
      },
      Closed: ($) =>
        $.model.generation._tag === "Applying"
          ? $.evolve({})
          : $.set({ generation: Generation.Closed(), request: $.model.request + 1 }),
      Applied: ($) => {
        const { generation } = $.model;
        const request = $.model.request + 1;
        return generation._tag === "Preview"
          ? $.set({
              generation: Generation.Applying({ response: generation.response }),
              request,
            }).run(ask($.props.userId, request, generation.response.applyToken))
          : $.evolve({});
      },
      Retried: ($) => {
        const { generation } = $.model;
        if (generation._tag !== "Failed") {
          return $.evolve({});
        }
        const { response } = generation;
        const request = $.model.request + 1;
        return $.set({
          generation:
            response === null
              ? Generation.Previewing({ changed: false })
              : Generation.Applying({ response }),
          request,
        }).run(ask($.props.userId, request, response?.applyToken ?? null));
      },
      Answered: ($, { request, answer }) => {
        const { generation } = $.model;
        if (request !== $.model.request) {
          return $.evolve({});
        }
        switch (answer._tag) {
          case "Planned":
            return $.evolve({
              generation: () =>
                answer.response.applied
                  ? Generation.Closed()
                  : Generation.Preview({
                      response: answer.response,
                      changed: generation._tag === "Previewing" && generation.changed,
                    }),
            });
          case "Conflicted":
            return $.set({
              generation: Generation.Previewing({ changed: true }),
              request: request + 1,
            }).run(ask($.props.userId, request + 1, null));
          case "Refused":
            return $.evolve({ generation: () => Generation.Refused({ reason: answer.reason }) });
          case "Failed":
            return $.evolve({
              generation: () =>
                Generation.Failed({
                  response: generation._tag === "Applying" ? generation.response : null,
                  reason: answer.reason,
                }),
            });
        }
      },
    },
    view: (h, { generation }) => {
      const { generated, blocked, unit, shown } = h.props;
      const isOpen = generation._tag !== "Closed" && shown;
      return h.div.class("rr-plan-generate").children(
        generated === "stale" ? h.span.class("rr-plan-tag").children("Changed") : null,
        h.button
          .attrs({ type: "button", "aria-haspopup": "dialog" })
          .class("rr-button", generated === "current" && "rr-button-quiet", "rr-button-sm")
          .disabled(blocked)
          .on("click", GenerateMessage.Opened())
          .children(generated === "none" ? "Build plan" : "Rebuild plan"),
        h.dialog
          .class("rr-dialog", "rr-plan-dialog")
          .attr("aria-label", "Plan change")
          .modal(isOpen)
          .on("cancel", () => GenerateMessage.Closed(), { preventDefault: true })
          .children(
            isOpen
              ? h.div
                  .class("rr-dialog-body")
                  .children(
                    h.h2("Plan change"),
                    dialogBody(h, generation, unit),
                    dialogActions(h, generation),
                  )
              : null,
          ),
        unsavedChanges(h, shown && generation._tag === "Applying"),
      );
    },
  })
  .pipe(Component.provide(GeneratePlan.layer));

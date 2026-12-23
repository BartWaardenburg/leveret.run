/**
 * The first steps of a new runner on the runs page: the runs, the Watch and
 * the critical power. Each step shows what is done or the actions that do it.
 */
import type { AccountSessionsDocument } from "@leveret/contract/Account";
import type { FitnessReportDocument } from "@leveret/contract/Runs";
import type { ScheduledRunListDocument } from "@leveret/contract/ScheduledRuns";
import type { SettingsDocument } from "@leveret/contract/Settings";
import { icon, type IconName } from "@leveret/ui/components/icons";
import * as Arr from "effect/Array";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { effectiveCp } from "../../criticalPower.ts";
import { dayMonthText } from "../../dateText.ts";
import { finite, numberText } from "../../format.ts";
import {
  GetFitness,
  GetSettings,
  ListAccountSessions,
  ListScheduledRuns,
  shownSettings,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { OfflineBanner } from "../../OfflineBanner.ts";
import { AppRoute } from "../../routes.ts";
import { POWER_SOURCE_NAMES } from "../../runStats.ts";
import { todayOf } from "../../scheduled.ts";
import { CP_TEST_HREF, plannedTest, testDaysArgs } from "../../startCp.ts";
import { oldBanner } from "../../view.ts";

type Read<A> = AsyncResult.AsyncResult<A, unknown>;

/** What a done step shows: a text, with the page that it opens. */
interface StepResult {
  readonly text: string;
  readonly href?: string;
}

/** The state of a step. `waiting` holds until each read of the step has an answer. */
type StepState = "waiting" | "open" | StepResult;

/** The reads of the steps. */
interface StepReads {
  readonly settings: Read<SettingsDocument>;
  readonly fitness: Read<FitnessReportDocument>;
  readonly sessions: Read<AccountSessionsDocument>;
  readonly scheduled: Read<ScheduledRunListDocument>;
}

/** The step of the Watch: done with an active Watch session. */
const watchState = (sessions: StepReads["sessions"]): StepState => {
  const document = shownValue(sessions);
  return document === null
    ? "waiting"
    : Option.match(
        Arr.findFirst(document.sessions, ({ scope }) => scope === "watch"),
        { onNone: () => "open", onSome: ({ label }) => ({ text: label }) },
      );
};

/** The step of the critical power: done with a CP, or with a planned CP test. */
const cpState = ({ settings, fitness, scheduled }: StepReads): StepState => {
  const report = shownValue(fitness);
  const stored = shownSettings(settings);
  if (report === null || stored === null) {
    return "waiting";
  }
  const cp = effectiveCp(stored, finite(report.latestCpWatts));
  if (cp !== null) {
    const source = cp.source === "manual" ? stored.manualCpSource : report.powerSource;
    const watts = `${numberText(cp.watts)} W`;
    return {
      text: source === undefined ? watts : `${watts}, ${POWER_SOURCE_NAMES[source]}`,
      href: AppRoute.Fitness.href(),
    };
  }
  const week = shownValue(scheduled);
  const test = week === null ? null : plannedTest(week.runs);
  return week === null
    ? "waiting"
    : test === null
      ? "open"
      : { text: `CP test, ${dayMonthText(test.date)}`, href: AppRoute.Plan.href() };
};

/** An action of an open step. */
interface StepAction {
  readonly name: string;
  readonly href: string;
  readonly icon: IconName;
}

interface Step {
  readonly name: string;
  readonly state: StepState;
  readonly actions: ReadonlyArray<StepAction>;
}

const stepsOf = (hasRuns: boolean, reads: StepReads): ReadonlyArray<Step> => [
  {
    name: "Import or record a run",
    state: hasRuns ? { text: "" } : "open",
    actions: [{ name: "Import FIT files", href: AppRoute.Import.href(), icon: "import" }],
  },
  {
    name: "Pair your Watch",
    state: watchState(reads.sessions),
    actions: [{ name: "Pair Watch", href: AppRoute.Watch.href(), icon: "watch" }],
  },
  {
    name: "Set critical power",
    state: cpState(reads),
    actions: [
      { name: "Schedule CP test", href: CP_TEST_HREF, icon: "calendar" },
      { name: "Enter start CP", href: AppRoute.Fitness.href(), icon: "power" },
    ],
  },
];

const isDone = ({ state }: Step): boolean => typeof state !== "string";

/** What a step shows below its name: its result, or its actions with at most one primary button. */
const stepBody = <M>(h: Html.H<M>, { state, actions }: Step, isNext: boolean) => {
  if (state === "waiting") {
    return h.i.class("rr-skeleton");
  }
  if (state === "open") {
    return h.div.class("rr-actions").children(
      Arr.map(actions, (action, index) =>
        h.a
          .key(action.name)
          .class("rr-button", "rr-button-sm", !(isNext && index === 0) && "rr-button-quiet")
          .attr("href", action.href)
          .children(icon(h, action.icon, 14), action.name),
      ),
    );
  }
  return state.text === ""
    ? null
    : state.href === undefined
      ? h.span.class("rr-muted").children(state.text)
      : h.a.attr("href", state.href).children(state.text);
};

/** One step: its number or a check mark, its name, and what it shows. */
const stepItem = <M>(
  h: Html.H<M>,
  step: Step,
  index: number,
  { isNext, hasFailed }: { readonly isNext: boolean; readonly hasFailed: boolean },
) =>
  h.li
    .key(step.name)
    .attrs({
      "data-done": isDone(step) ? "true" : undefined,
      "aria-busy": step.state === "waiting" && !hasFailed ? "true" : undefined,
    })
    .children(
      h.span
        .attr("aria-hidden", "true")
        .children(isDone(step) ? icon(h, "check", 12) : String(index + 1)),
      h.b(step.name),
      isDone(step) ? h.span.class("rr-visually-hidden").children("Done") : null,
      stepBody(h, step, isNext),
    );

/**
 * The steps with the number of done ones. The number shows when each step has
 * an answer. With runs, the steps stand in a row above the list, and they go
 * away when all are done.
 */
export const StartSteps = Html.component({
  name: "StartSteps",
  props: Schema.Struct({
    userId: Schema.String,
    hasRuns: Schema.Boolean,
    now: Schema.NullOr(Schema.Finite),
  }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    settings: { query: GetSettings, args: userQueryArgs },
    fitness: { query: GetFitness, args: userQueryArgs },
    sessions: { query: ListAccountSessions, args: userQueryArgs },
    scheduled: {
      query: ListScheduledRuns,
      args: ({ props, queries }) =>
        testDaysArgs(props.userId, todayOf(props.now, queries.settings)),
    },
  },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => {
      const { hasRuns } = h.props;
      const steps = stepsOf(hasRuns, h.queries);
      const done = Arr.filter(steps, isDone).length;
      const next = Arr.findFirstIndex(steps, ({ state }) => state === "open");
      const reads: ReadonlyArray<Read<unknown>> = [
        h.queries.settings,
        h.queries.fitness,
        h.queries.sessions,
        h.queries.scheduled,
      ];
      const isWaiting = Arr.some(steps, ({ state }) => state === "waiting");
      const hasFailed = Arr.some(
        reads,
        (read) => AsyncResult.isFailure(read) && shownValue(read) === null,
      );
      return h.div.children(
        hasRuns && done === steps.length
          ? null
          : h.div
              .class("rr-start")
              .attr("data-layout", hasRuns ? "row" : "column")
              .children(
                h.div
                  .class("rr-start-head")
                  .children(
                    h.h2.class("rr-card-title").children("Getting started"),
                    isWaiting
                      ? null
                      : h.span
                          .class("rr-micro")
                          .attr("data-start-progress", "true")
                          .children(`${done} of ${steps.length}`),
                  ),
                isWaiting && hasFailed
                  ? OfflineBanner(h, { key: "steps", props: { loss: "list" } })
                  : oldBanner(h, reads),
                h.ol
                  .class("rr-checklist")
                  .attr("aria-label", "Getting started")
                  .children(
                    Arr.map(steps, (step, index) =>
                      stepItem(h, step, index, { isNext: Option.contains(next, index), hasFailed }),
                    ),
                  ),
              ),
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        GetSettings.layer,
        GetFitness.layer,
        ListAccountSessions.layer,
        ListScheduledRuns.layer,
      ),
    ),
  );

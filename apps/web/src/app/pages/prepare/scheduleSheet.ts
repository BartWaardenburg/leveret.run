/** The sheet that plans the workout of the builder on a day with a route. */
import type { SavedRoute } from "@leveret/contract/Routes";
import type { ScheduledRunListDocument, WorkoutSource } from "@leveret/contract/ScheduledRuns";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { OfflineBanner } from "../../OfflineBanner.ts";
import { addDays } from "../../plan.ts";
import {
  planRun,
  replacedRun,
  replacesUnseen,
  ScheduleWrite,
  SeenRun,
  type Submission,
} from "../../scheduled.ts";
import { writeFailure } from "../../write.ts";
import {
  cancelButton,
  dateField,
  type DayRange,
  isDayIn,
  routeField,
  sheet,
} from "../plan/scheduleFields.ts";
import { BuilderMessage } from "./workoutCommands.ts";

/** The open sheet. */
export const ScheduleSheet = Schema.Struct({
  /** The number of this visit to the sheet. */
  visit: Schema.Int,
  /** The identifier of the new run. */
  id: Schema.String,
  /** The chosen day, or `null` for today. */
  date: Schema.NullOr(Schema.String),
  /** The identifier of the route, or an empty text for no route. */
  routeId: Schema.String,
  /** The chosen day as the runner saw it first, or `null` until it loads. */
  seen: Schema.NullOr(Schema.Struct({ replaces: Schema.NullOr(SeenRun) })),
});

export type ScheduleSheet = typeof ScheduleSheet.Type;

/** What the sheet reads. */
interface ScheduleContext {
  readonly today: string | null;
  /** The runs of the chosen day. */
  readonly day: AsyncResult.AsyncResult<ScheduledRunListDocument, unknown>;
  /** The workout to plan, or `null` while the builder holds no current workout. */
  readonly source: WorkoutSource | null;
  readonly write: ScheduleWrite;
}

/** The number of days after today that the builder can plan. */
const PLAN_AHEAD_DAYS = 365;

/** The days that the sheet accepts: today and later. */
const plannableDays = (today: string): DayRange => ({
  from: today,
  to: addDays(today, PLAN_AHEAD_DAYS),
});

/** The day of the sheet, or `null` for a day that the sheet does not accept. */
export const plannedDay = (view: ScheduleSheet | null, today: string | null): string | null => {
  const date = view?.date ?? today;
  return view === null || today === null || date === null || !isDayIn(date, plannableDays(today))
    ? null
    : date;
};

/** Tells if the runner changed the sheet. */
export const isSheetChanged = (view: ScheduleSheet): boolean =>
  view.date !== null || view.routeId !== "";

/**
 * The submission of the primary button, or `null` while it can send nothing.
 * After a failure it is the same submission. A day that did not load can hold
 * a run, so it takes no plan.
 */
export const planSubmission = (
  view: ScheduleSheet,
  { today, day, source, write }: ScheduleContext,
  id: number,
): typeof Submission.Type | null => {
  if (write._tag === "Sending" || source === null) {
    return null;
  }
  if (write._tag === "Failed") {
    return write.submission;
  }
  const date = plannedDay(view, today);
  const routeId = view.routeId === "" ? null : view.routeId;
  return date === null || !AsyncResult.isSuccess(day)
    ? null
    : {
        id,
        visit: view.visit,
        operations: [planRun(day.value.runs, { id: view.id, date, source, routeId })],
      };
};

/**
 * The write state of a submission of the sheet. A plan that replaces a run
 * the runner did not see waits for a second press, without a request.
 */
export const planWrite = (
  { date, seen }: ScheduleSheet,
  submission: typeof Submission.Type,
  { today, day, write }: ScheduleContext,
): ScheduleWrite =>
  write._tag !== "Failed" &&
  AsyncResult.isSuccess(day) &&
  replacesUnseen(day.value.runs, date ?? today ?? "", seen?.replaces ?? null)
    ? ScheduleWrite.Conflicted({ submission })
    : ScheduleWrite.Sending({ submission });

/** The text of the primary button. */
const planText = (view: ScheduleSheet, { today, day, write }: ScheduleContext): string => {
  if (write._tag === "Failed") {
    return "Retry";
  }
  const date = plannedDay(view, today);
  return date !== null && AsyncResult.isSuccess(day) && replacedRun(day.value.runs, date) !== null
    ? "Replace"
    : "Add to week";
};

/** The sheet, or a closed sheet without a view. */
export const scheduleSheet = (
  h: Html.H<BuilderMessage>,
  view: ScheduleSheet | null,
  context: ScheduleContext,
  routes: ReadonlyArray<SavedRoute>,
  changedElsewhere: boolean,
): View.Content<BuilderMessage> =>
  sheet(
    h,
    view === null || context.today === null
      ? null
      : {
          title: "Schedule",
          isSending: context.write._tag === "Sending",
          body: [
            AsyncResult.isFailure(context.day)
              ? OfflineBanner(h, { key: "week", props: { loss: "week" } })
              : null,
            dateField(h, view.date ?? context.today, plannableDays(context.today), (date) =>
              BuilderMessage.ChoseDate({ date }),
            ),
            routeField(h, routes, view.routeId, (routeId) =>
              BuilderMessage.ChoseRoute({ routeId }),
            ),
          ],
          failure: changedElsewhere ? "Changed elsewhere" : writeFailure(context.write),
          actions: [
            cancelButton(h, BuilderMessage.ClosedSchedule()),
            h.button
              .attr("type", "button")
              .class("rr-button")
              .disabled(planSubmission(view, context, 0) === null)
              .on("click", BuilderMessage.ConfirmedSchedule())
              .children(planText(view, context)),
          ],
        },
    BuilderMessage.ClosedSchedule(),
  );

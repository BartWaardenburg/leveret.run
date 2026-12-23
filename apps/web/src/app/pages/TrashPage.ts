import type { RunTrashDocument, RunTrashItem } from "@leveret/contract/Runs";
import { icon } from "@leveret/ui/components/icons";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { runClock, timeZoneOf } from "../days.ts";
import { clockText, runTitle, shortDayText } from "../format.ts";
import {
  GetSettings,
  keptResult,
  ListRunTrash,
  shownSettings,
  shownValue,
  userQueryArgs,
} from "../leveret.ts";
import {
  DeletedRun,
  keptNotice,
  focusAfterRestore,
  restoreButtonRef,
  restoredNotice,
  restoreRun,
  restoreRunLayer,
  TrashNotice,
} from "../runTrash.ts";
import { distanceNumber, UNIT_HEADS, unitOf } from "../units.ts";
import {
  headCell,
  loading,
  numberCell,
  oldBanner,
  pageHeading,
  readFailure,
  rowHead,
  unreadableNotice,
} from "../view.ts";

const TrashMessage = UiSchema.TaggedEnum({
  ClickedRestore: { run: DeletedRun },
  AnsweredRestore: { notice: TrashNotice },
});

type TrashMessage = typeof TrashMessage.Type;

/** How the rows show a distance and the day of a delete. */
interface RowUnits {
  readonly unit: DistanceUnit;
  readonly timeZone: string;
}

/** The run of a notice, or `null` without one. */
const noticeRunId = (notice: TrashNotice): string | null => {
  switch (notice._tag) {
    case "None":
      return null;
    case "Restored":
      return notice.runId;
    default:
      return notice.run.runId;
  }
};

/** One deleted run with its Restore button. */
const trashRow = (
  h: Html.H<TrashMessage>,
  run: RunTrashItem,
  notice: TrashNotice,
  { unit, timeZone }: RowUnits,
) => {
  const title = runTitle(run);
  const deleted = { runId: run.id, changeSeq: run.changeSeq };
  const day = shortDayText(runClock(run));
  const mine = noticeRunId(notice) === run.id ? notice._tag : "None";
  return h.tr.key(run.id).children(
    // A narrow screen has no room for a date column, so the day goes below the title.
    rowHead(h).children(title, h.small.attr("data-narrow", "true").children(day)),
    h.td.attr("data-wide", "true").children(day),
    numberCell(h, distanceNumber(run.distanceM, unit)).attr("data-wide", "true"),
    numberCell(h, clockText(run.durationSec)).attr("data-wide", "true"),
    h.td
      .attr("data-wide", "true")
      .children(shortDayText(runClock({ startedAt: run.deletedAt, timeZone }))),
    numberCell(h, String(run.daysLeft), true),
    h.td.class("rr-num").children(
      h.button
        .ref(restoreButtonRef(deleted))
        .attrs({ type: "button", "aria-label": `Restore ${title}, ${day}` })
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        // A restored run keeps its row until the list is fresh.
        .disabled(notice._tag === "Restoring" || mine === "Restored")
        .on("click", TrashMessage.ClickedRestore({ run: deleted }))
        .children(icon(h, "restore", 14), mine === "Restoring" ? "Restoring" : "Restore"),
    ),
  );
};

/** The deleted runs, the last deleted run first. */
const trashTable = (
  h: Html.H<TrashMessage>,
  runs: ReadonlyArray<RunTrashItem>,
  notice: TrashNotice,
  units: RowUnits,
) =>
  h.div
    .class("rr-card", "rr-card-pad", "rr-table-wrap")
    .attrs({ tabindex: "0", role: "region", "aria-label": "Deleted runs" })
    .children(
      h.table
        .class("rr-table", "rr-trash")
        .attr("aria-label", "Deleted runs")
        .children(
          h.thead(
            h.tr(
              headCell(h, "Run", false),
              headCell(h, "Date", false).attr("data-wide", "true"),
              headCell(h, UNIT_HEADS[units.unit], true).attr("data-wide", "true"),
              headCell(h, "Time", true).attr("data-wide", "true"),
              headCell(h, "Deleted", false).attr("data-wide", "true"),
              headCell(h, "Days left", true),
              h.th
                .key("action")
                .attr("scope", "col")
                .children(h.span.class("rr-visually-hidden").children("Action")),
            ),
          ),
          h.tbody(Arr.map(runs, (run) => trashRow(h, run, notice, units))),
        ),
    );

/** The reason of a failed restore, with the title of its run while the list has it. */
const failureText = (runId: string, reason: string, document: RunTrashDocument | null): string =>
  Option.match(
    Arr.findFirst(document?.runs ?? [], ({ id }) => id === runId),
    { onNone: () => reason, onSome: (run) => `${runTitle(run)}: ${reason}` },
  );

/** The deleted runs of the last 30 days, with the days until the permanent removal and a restore. */
export const TrashPage = Html.component({
  name: "TrashPage",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({ notice: TrashNotice }),
  message: TrashMessage,
  restore: ({ notice }) => ({ notice: keptNotice(notice) }),
  queries: {
    trash: { query: ListRunTrash, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
  },
})
  .make({
    init: () => ({ notice: TrashNotice.None() }),
    update: {
      ClickedRestore: ($, { run }) =>
        $.model.notice._tag === "Restoring"
          ? $.evolve({})
          : $.evolve({ notice: () => TrashNotice.Restoring({ run }) }).run(
              restoreRun($.props.userId, run, (notice) => TrashMessage.AnsweredRestore({ notice })),
            ),
      AnsweredRestore: ($, { notice }) =>
        $.evolve({ notice: () => notice }).run(focusAfterRestore(notice)),
    },
    head: () => [Head.title("Trash")],
    view: (h, { notice }) => {
      const document = shownValue(h.queries.trash);
      const units = {
        unit: unitOf(h.queries.settings),
        timeZone: timeZoneOf(shownSettings(h.queries.settings)),
      };
      return h.section.class("rr-page").children(
        pageHeading(h, "Trash"),
        notice._tag === "Restored" ? restoredNotice(h, notice.runId) : null,
        notice._tag === "Failed"
          ? h.p
              .key("failed")
              .attr("role", "alert")
              .class("rr-alert")
              .children(failureText(notice.run.runId, notice.reason, document))
          : null,
        oldBanner(h, [h.queries.trash, h.queries.settings]),
        unreadableNotice(h, "run", document?.unreadableIds),
        AsyncResult.match(keptResult(h.queries.trash), {
          onInitial: () => loading(h),
          onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
          onSuccess: ({ value }) =>
            value.runs.length === 0
              ? h.div
                  .class("rr-card", "rr-card-pad")
                  .children(
                    h.p.class("rr-muted").style({ margin: "0" }).children("Trash is empty."),
                  )
              : trashTable(h, value.runs, notice, units),
        }),
      );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(ListRunTrash.layer, GetSettings.layer, restoreRunLayer)));

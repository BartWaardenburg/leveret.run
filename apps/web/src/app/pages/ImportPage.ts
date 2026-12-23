import { colorValue } from "@leveret/tokens/tokens";
import { icon } from "@leveret/ui/components/icons";
import { Unauthorized } from "@leveret/contract/Errors";
import { MAX_FIT_BASE64_LENGTH } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html, HtmlFiles } from "effect/ui/html";
import { bytesToBase64 } from "../base64.ts";
import { DeviceTimeZone } from "../days.ts";
import { focusWhenLost } from "../focus.ts";
import { unsavedChanges } from "../leaveGuard.ts";
import { ApiUnavailable, LeveretClient, RunsTag, withAnswerLimit } from "../leveret.ts";
import { isSameSession, Writer } from "../pageUser.ts";
import { NO_ANSWER, send, writerOf } from "../write.ts";
import { AppRoute } from "../routes.ts";
import {
  baseName,
  fileZipSource,
  importStravaArchive,
  settledCount,
  StravaReport,
} from "../stravaImport.ts";
import { ariaFlag, headCell, numberCell, pageHeading, rowHead } from "../view.ts";

/** The import state of one chosen file. */
const FileStatus = Schema.Literals(["importing", "imported", "duplicate", "failed"]);

const ImportRow = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  status: FileStatus,
  runId: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
});

type ImportRow = typeof ImportRow.Type;

/** A `File` is no plain data: a message carries it, the Model keeps only its name. */
const Files = Schema.Array(Schema.instanceOf(File));

const ImportMessage = UiSchema.TaggedEnum({
  UpdatedCp: { text: Schema.String },
  ChoseFiles: { files: Files },
  SucceededImportFit: { key: Schema.String, runId: Schema.String, deduplicated: Schema.Boolean },
  FailedImportFit: { key: Schema.String, reason: Schema.String },
  ChoseStravaArchive: { files: Files },
  ProgressedStrava: { report: StravaReport },
  CancelledStrava: {},
  ImportedStrava: { report: StravaReport },
  FailedStrava: { reason: Schema.String },
});

/**
 * The state of the Strava export import.
 *
 * - `Importing`: `report` is `null` until the directory of the ZIP is read.
 *   After a cancel, the import waits for the answer of the sent files.
 * - `Ended`: each activity has a result, or the runner cancelled before that.
 * - `Stopped`: the import cannot go on, for `reason`. `report` holds what it
 *   did, or `null` when it did not start.
 */
const StravaState = Schema.Union([
  Schema.TaggedStruct("Importing", {
    id: Schema.String,
    name: Schema.String,
    report: Schema.NullOr(StravaReport),
    cancelling: Schema.Boolean,
  }),
  Schema.TaggedStruct("Ended", { name: Schema.String, report: StravaReport }),
  Schema.TaggedStruct("Stopped", {
    name: Schema.String,
    reason: Schema.String,
    report: Schema.NullOr(StravaReport),
  }),
]);

type StravaState = typeof StravaState.Type;

/** The Stryd CP that the user typed: empty, a positive number of watts, or invalid. */
const parseCp = (
  text: string,
): { readonly ok: true; readonly watts: number | null } | { readonly ok: false } => {
  const trimmed = Str.trim(text);
  if (trimmed === "") {
    return { ok: true, watts: null };
  }
  const watts = Number(trimmed);
  return Number.isFinite(watts) && watts > 0 ? { ok: true, watts } : { ok: false };
};

/** The largest FIT file that fits in `MAX_FIT_BASE64_LENGTH` once encoded: 12 MB. */
const MAX_FIT_BYTES = (MAX_FIT_BASE64_LENGTH / 4) * 3;

/** Why a chosen file cannot be imported, or `null` when its size is in range. */
const sizeProblem = (file: File): string | null => {
  if (file.size === 0) {
    return "The file is empty. Export it again.";
  }
  return file.size > MAX_FIT_BYTES
    ? "The file is larger than 12 MB. Choose the file of one run."
    : null;
};

/** The time that one upload waits for its answer. A repeat gives the stored run. */
const UPLOAD_LIMIT = "2 minutes";

/** The time for all batches of a Strava export. Each batch has its own `UPLOAD_LIMIT`. */
const ARCHIVE_LIMIT = "2 hours";

/** A chosen FIT file with the key of its row. */
const FitUpload = Schema.Struct({ key: Schema.String, file: Schema.instanceOf(File) });

/**
 * Reads the chosen FIT files in the browser and posts them to the API as
 * base64, one after the other. The queries read the runs again one time,
 * after the last file: a refresh for each file stops the refresh before it.
 */
class ImportFitFiles extends Command.Service<ImportFitFiles>()("leveret/ImportFitFiles", {
  args: {
    writer: Writer,
    uploads: Schema.Array(FitUpload),
    strydCpWatts: Schema.NullOr(Schema.Finite),
  },
  success: ImportMessage,
  mode: "queue",
  stream: true,
  invalidates: () => [RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      const timeZone = yield* DeviceTimeZone;
      return ({ writer, uploads, strydCpWatts }) =>
        Stream.fromIterable(uploads).pipe(
          Stream.mapEffect(({ key, file }) =>
            send(
              writer,
              Effect.flatMap(HtmlFiles.readAsBytes(file), (bytes) =>
                client.imports.importFit({
                  payload: {
                    filename: file.name === "" ? "run.fit" : file.name,
                    fitBase64: bytesToBase64(bytes),
                    timeZone,
                    ...(strydCpWatts === null ? {} : { strydCpWatts }),
                  },
                }),
              ),
              {
                stored: ({ runId, deduplicated }) =>
                  ImportMessage.SucceededImportFit({ key, runId, deduplicated }),
                refused: (reason) => ImportMessage.FailedImportFit({ key, reason }),
              },
              UPLOAD_LIMIT,
            ),
          ),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The identifiers of the Strava imports that the runner cancelled. */
class CancelledImports extends Context.Service<CancelledImports, Ref.Ref<ReadonlyArray<string>>>()(
  "@leveret/web/CancelledImports",
) {
  static readonly layer = Layer.effect(CancelledImports, Ref.make<ReadonlyArray<string>>([]));
}

/** Asks a Strava import to end before its next request. */
class CancelStravaImport extends Command.Service<CancelStravaImport>()(
  "leveret/CancelStravaImport",
  { args: { id: Schema.String } },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const cancelled = yield* CancelledImports;
      return ({ id }) => Ref.update(cancelled, (ids) => [...ids, id]);
    }),
  ).pipe(Layer.provide(CancelledImports.layer));
}

/** Reads a Strava export ZIP in the browser, imports its runs in batches, and reports after each one. */
class ImportStravaFile extends Command.Service<ImportStravaFile>()("leveret/ImportStravaFile", {
  args: { writer: Writer, id: Schema.String, file: Schema.instanceOf(File) },
  success: ImportMessage,
  mode: "queue",
  stream: true,
  invalidates: () => [RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      const timeZone = yield* DeviceTimeZone;
      const cancelled = yield* CancelledImports;
      return ({ writer, id, file }) =>
        Stream.callback<typeof ImportMessage.Type>((queue) =>
          send(
            writer,
            importStravaArchive(
              fileZipSource(file),
              (activities) =>
                client.imports
                  .importStrava({
                    payload: {
                      activities: Arr.map(activities, (activity) => ({ ...activity, timeZone })),
                    },
                  })
                  .pipe(
                    withAnswerLimit(UPLOAD_LIMIT),
                    Effect.mapError((error) =>
                      isSameSession(writer) ? error : new Unauthorized({ message: "Signed out." }),
                    ),
                  ),
              {
                onProgress: (report) =>
                  Effect.asVoid(Queue.offer(queue, ImportMessage.ProgressedStrava({ report }))),
                isCancelled: Effect.map(Ref.get(cancelled), Arr.contains(id)),
              },
            ),
            {
              stored: (report) => ImportMessage.ImportedStrava({ report }),
              refused: (reason, error) =>
                ImportMessage.FailedStrava({
                  reason: Schema.is(ApiUnavailable)(error) ? reason : error.message,
                }),
            },
            ARCHIVE_LIMIT,
          ).pipe(
            Effect.flatMap((message) => Queue.offer(queue, message)),
            Effect.andThen(Queue.end(queue)),
          ),
        );
    }),
  ).pipe(Layer.provide([LeveretClient.layer, CancelledImports.layer]));
}

/** The status line of a Strava import, which takes the focus from the Cancel button. */
const STRAVA_STATUS = Html.ref("StravaStatus", "p");

/** The place of an import in its export, for example `120 of 300`. */
const placeText = (report: StravaReport): string => `${settledCount(report)} of ${report.total}`;

/** The outcome of an import that ended. It says "Imported" only when a run is new. */
const endedText = (name: string, report: StravaReport): string => {
  if (settledCount(report) < report.total) {
    return `Cancelled at ${placeText(report)}`;
  }
  return report.imported === 0 ? `Nothing imported from ${name}` : `Imported ${name}`;
};

/** What the status line of a Strava import says. */
const stravaStatus = (state: StravaState): string => {
  switch (state._tag) {
    case "Importing":
      return state.cancelling ? `Cancelling ${state.name}` : `Importing ${state.name}`;
    case "Ended":
      return endedText(state.name, state.report);
    case "Stopped":
      return state.report === null
        ? `${state.name}: ${state.reason}`
        : `Stopped at ${placeText(state.report)}: ${state.reason}`;
  }
};

/** The number of settled activities with a bar, and the Cancel button. */
const stravaProgress = (
  h: Html.H<typeof ImportMessage.Type>,
  report: StravaReport | null,
  cancelling: boolean,
) =>
  h.div
    .key("progress")
    .class("rr-imp-progress")
    .children(
      report === null
        ? null
        : h.progress.attrs({
            max: String(report.total),
            value: String(settledCount(report)),
            "aria-label": "Activities",
          }),
      report === null ? null : h.span.class("rr-imp-count").children(placeText(report)),
      h.button
        .attrs({ type: "button", "aria-busy": ariaFlag(cancelling) })
        .class("rr-button", "rr-button-quiet")
        .disabled(cancelling)
        .on("click", ImportMessage.CancelledStrava())
        .children(cancelling ? "Cancelling" : "Cancel"),
    );

/** The totals of a Strava import: one row per result, counts aligned on the right. */
const stravaTotals = <M>(h: Html.H<M>, name: string, report: StravaReport) => {
  const rows: ReadonlyArray<readonly [string, number]> = [
    ["Imported", report.imported],
    ["Skipped", report.skipped],
    ["Failed", report.failures.length],
  ];
  return h.table
    .key("totals")
    .class("rr-table")
    .attr("aria-label", `Strava import of ${name}`)
    .children(
      h.thead(h.tr(headCell(h, "Result", false), headCell(h, "Activities", true))),
      h.tbody(
        Arr.map(rows, ([label, count]) =>
          h.tr.key(label).children(rowHead(h).children(label), numberCell(h, String(count))),
        ),
      ),
    );
};

/** The failed files of a Strava import with their reasons. A long list scrolls under its head. */
const stravaFailures = <M>(h: Html.H<M>, { failures }: StravaReport) =>
  failures.length === 0
    ? null
    : h.div
        .key("failures")
        .class("rr-imp-failures")
        .attrs({ tabindex: "0", role: "region", "aria-label": "Failed files" })
        .children(
          h.table
            .class("rr-table")
            .attr("aria-label", "Failed files")
            .children(
              h.thead(h.tr(headCell(h, "Failed file", false), headCell(h, "Reason", false))),
              h.tbody(
                Arr.map(failures, ({ path, reason }, index) =>
                  h.tr
                    .key(`${index} ${path}`)
                    .children(rowHead(h).children(baseName(path)), h.td.children(reason)),
                ),
              ),
            ),
        );

/** The state of a Strava import: its status, the progress while it runs, and the totals after it. */
const stravaSummary = (h: Html.H<typeof ImportMessage.Type>, state: StravaState) =>
  h.div.class("rr-imp-strava").children(
    h.p
      .key("status")
      .ref(STRAVA_STATUS)
      .class("rr-imp-status")
      .attrs({ role: state._tag === "Stopped" ? "alert" : "status", tabindex: "-1" })
      .children(stravaStatus(state)),
    state._tag === "Importing" ? stravaProgress(h, state.report, state.cancelling) : null,
    state._tag === "Importing" || state.report === null
      ? null
      : stravaTotals(h, state.name, state.report),
    state._tag === "Importing" || state.report === null ? null : stravaFailures(h, state.report),
  );

/** The commands after the end of an import. After a cancel, the focus goes from the removed Cancel button to the result. */
const afterImport = (before: StravaState | null) =>
  before?._tag === "Importing" && before.cancelling ? [focusWhenLost(STRAVA_STATUS)] : [];

const updateRow = (
  rows: ReadonlyArray<ImportRow>,
  key: string,
  change: Partial<Omit<ImportRow, "key" | "name">>,
): ReadonlyArray<ImportRow> =>
  Arr.map(rows, (row) => (row.key === key ? { ...row, ...change } : row));

const STATUS_TEXT: Readonly<Record<ImportRow["status"], string>> = {
  importing: "Importing",
  imported: "Imported",
  duplicate: "Duplicate",
  failed: "Failed",
};

/** The colour of the text of each import state. */
const STATUS_COLORS: Readonly<Record<ImportRow["status"], string>> = {
  importing: colorValue("muted"),
  imported: colorValue("deepOlive"),
  duplicate: colorValue("muted"),
  failed: colorValue("deepHeather"),
};

const statusCell = <M>(h: Html.H<M>, row: ImportRow) =>
  h.td.attr("data-status", row.status).children(
    h.span
      .class("rr-file-status")
      .style({ color: STATUS_COLORS[row.status] })
      .children(
        row.reason === null ? STATUS_TEXT[row.status] : `${STATUS_TEXT[row.status]}: ${row.reason}`,
      ),
  );

/** The import of Stryd FIT files: each chosen file becomes a run. */
export const ImportPage = Html.component({
  name: "ImportPage",
  props: Schema.Struct({ userId: Schema.String, shown: Schema.Boolean }),
  model: Schema.Struct({
    cp: Schema.String,
    nextKey: Schema.Int,
    rows: Schema.Array(ImportRow),
    strava: Schema.NullOr(StravaState),
  }),
  message: ImportMessage,
  // After Back or Forward, no command waits for the answer of an import.
  restore: (model) => ({
    ...model,
    rows: Arr.map(model.rows, (row) =>
      row.status === "importing" ? { ...row, status: "failed" as const, reason: NO_ANSWER } : row,
    ),
    strava:
      model.strava?._tag === "Importing"
        ? {
            _tag: "Stopped" as const,
            name: model.strava.name,
            reason: NO_ANSWER,
            report: model.strava.report,
          }
        : model.strava,
  }),
})
  .make({
    init: () => ({ cp: "", nextKey: 0, rows: [], strava: null }),
    update: {
      UpdatedCp: ($, { text }) => $.evolve({ cp: text }),
      ChoseFiles: ($, { files }) => {
        const cp = parseCp($.model.cp);
        const chosen = Arr.map(files, (file, index) => ({
          file,
          key: String($.model.nextKey + index),
          reason: cp.ok
            ? sizeProblem(file)
            : "The Stryd CP is not a number above 0. Correct it or leave it empty.",
        }));
        const rows = Arr.map(chosen, ({ file, key, reason }): ImportRow => ({
          key,
          name: file.name,
          status: reason === null ? "importing" : "failed",
          runId: null,
          reason,
        }));
        const next = $.evolve({
          nextKey: $.model.nextKey + files.length,
          rows: (current) => [...rows, ...current],
        });
        const uploads = Arr.filterMap(chosen, ({ file, key, reason }) =>
          reason === null ? Result.succeed({ key, file }) : Result.failVoid,
        );
        return uploads.length === 0
          ? next
          : next.run(
              ImportFitFiles.make({
                writer: writerOf($.props.userId),
                uploads,
                strydCpWatts: cp.ok ? cp.watts : null,
              }),
            );
      },
      SucceededImportFit: ($, { key, runId, deduplicated }) =>
        $.evolve({
          rows: (rows) =>
            updateRow(rows, key, { status: deduplicated ? "duplicate" : "imported", runId }),
        }),
      FailedImportFit: ($, { key, reason }) =>
        $.evolve({ rows: (rows) => updateRow(rows, key, { status: "failed", reason }) }),
      ChoseStravaArchive: ($, { files }) => {
        const [file] = files;
        if (file === undefined || $.model.strava?._tag === "Importing") {
          return $;
        }
        const id = `${$.props.userId} ${$.model.nextKey}`;
        return $.evolve({
          nextKey: $.model.nextKey + 1,
          strava: () => ({
            _tag: "Importing" as const,
            id,
            name: file.name,
            report: null,
            cancelling: false,
          }),
        }).run(ImportStravaFile.make({ writer: writerOf($.props.userId), id, file }));
      },
      ProgressedStrava: ($, { report }) =>
        $.evolve({
          strava: (state) => (state?._tag === "Importing" ? { ...state, report } : state),
        }),
      CancelledStrava: ($) => {
        const { strava } = $.model;
        return strava?._tag !== "Importing" || strava.cancelling
          ? $.evolve({})
          : $.evolve({ strava: () => ({ ...strava, cancelling: true }) }).run(
              CancelStravaImport.make({ id: strava.id }),
            );
      },
      ImportedStrava: ($, { report }) => {
        const { strava } = $.model;
        const name = strava?.name ?? "";
        return $.evolve({
          strava: () =>
            report.stop === null
              ? { _tag: "Ended" as const, name, report }
              : { _tag: "Stopped" as const, name, reason: report.stop, report },
        }).run(...afterImport(strava));
      },
      FailedStrava: ($, { reason }) => {
        const { strava } = $.model;
        return $.evolve({
          strava: () => ({
            _tag: "Stopped" as const,
            name: strava?.name ?? "",
            reason,
            report: strava?.report ?? null,
          }),
        }).run(...afterImport(strava));
      },
    },
    head: () => [Head.title("Import")],
    view: (h, model) =>
      h.section.class("rr-page").children(
        pageHeading(h, "Import runs"),
        h.div.class("rr-imp-card").children(
          h.label.class("rr-imp-drop").children(
            h.span
              .class("rr-imp-mark")
              .attr("aria-hidden", "true")
              .children(icon(h, "import", 24)),
            h.span.class("rr-imp-title").attr("id", "fit-files-name").children("FIT files"),
            h.span
              .class("rr-imp-detail")
              .attr("aria-hidden", "true")
              .children(".fit, up to 12 MB each"),
            h.span.class("rr-imp-choose").attr("aria-hidden", "true").children("Choose files"),
            h.input
              .attrs({
                type: "file",
                accept: ".fit",
                multiple: "",
                "aria-labelledby": "fit-files-name",
              })
              .value("")
              .on("change", ({ files }) => ImportMessage.ChoseFiles({ files })),
          ),
          h.div.class("rr-set-field", "rr-imp-cp").children(
            h.label
              .class("rr-set-field-name")
              .attr("for", "import-stryd-cp")
              .children("Stryd CP (W)"),
            h.span.class("rr-set-well").children(
              h.input
                .attrs({
                  id: "import-stryd-cp",
                  type: "number",
                  min: "1",
                  step: "1",
                  inputmode: "numeric",
                })
                .value(model.cp)
                .on("input", ({ value }) => ImportMessage.UpdatedCp({ text: value })),
              h.span.attr("aria-hidden", "true").children("W"),
            ),
          ),
        ),
        h.div.class("rr-imp-card").children(
          h.label.class("rr-imp-drop").children(
            h.span
              .class("rr-imp-mark")
              .attr("aria-hidden", "true")
              .children(icon(h, "import", 24)),
            h.span.class("rr-imp-title").attr("id", "strava-export-name").children("Strava export"),
            h.span
              .class("rr-imp-detail")
              .attr("aria-hidden", "true")
              .children("Account export ZIP"),
            h.span.class("rr-imp-choose").attr("aria-hidden", "true").children("Choose export"),
            h.input
              .attrs({
                type: "file",
                accept: ".zip,application/zip",
                "aria-labelledby": "strava-export-name",
                ...(model.strava?._tag === "Importing" ? { disabled: "" } : {}),
              })
              .value("")
              .on("change", ({ files }) => ImportMessage.ChoseStravaArchive({ files })),
          ),
          model.strava === null ? null : stravaSummary(h, model.strava),
        ),
        model.rows.length === 0
          ? null
          : h.div
              .class("rr-imp-card", "rr-imp-results", "rr-table-wrap")
              .attrs({ tabindex: "0", role: "region", "aria-label": "Import results" })
              .children(
                h.table
                  .class("rr-table")
                  .attr("aria-label", "Imports")
                  .children(
                    h.thead(
                      h.tr(
                        headCell(h, "File", false),
                        headCell(h, "Status", false),
                        headCell(h, "Run", false),
                      ),
                    ),
                    h.tbody(
                      Arr.map(model.rows, (row) =>
                        h.tr
                          .key(row.key)
                          .children(
                            rowHead(h)
                              .class("rr-imp-file")
                              .style({ fontWeight: "500" })
                              .children(row.name),
                            statusCell(h, row),
                            h.td.children(
                              row.runId === null
                                ? null
                                : h.a
                                    .attr(
                                      "href",
                                      AppRoute.RunReview.href({ params: { runId: row.runId } }),
                                    )
                                    .children("Open run"),
                            ),
                          ),
                      ),
                    ),
                  ),
              ),
        unsavedChanges(h, h.props.shown && model.strava?._tag === "Importing"),
      ),
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(ImportFitFiles.layer, ImportStravaFile.layer, CancelStravaImport.layer),
    ),
  );

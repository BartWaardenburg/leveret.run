import { colorValue } from "@leveret/tokens/tokens";
import { icon } from "@leveret/ui/components/icons";
import { MAX_FIT_BASE64_LENGTH } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html, HtmlFiles } from "effect/ui/html";
import { bytesToBase64 } from "../base64.ts";
import { DeviceTimeZone } from "../days.ts";
import { ApiUnavailable, LeveretClient, RunsTag, withAnswerLimit } from "../leveret.ts";
import { Writer } from "../pageUser.ts";
import { NO_ANSWER, send, writerOf } from "../write.ts";
import { AppRoute } from "../routes.ts";
import { fileZipSource, importStravaArchive } from "../stravaImport.ts";
import { headCell, numberCell, pageHeading } from "../view.ts";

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
  ImportedStrava: { imported: Schema.Int, skipped: Schema.Int, failed: Schema.Int },
  FailedStrava: { reason: Schema.String },
});

/** The state of the Strava export import: the counts when it is done, or the reason it stopped. */
const StravaState = Schema.Union([
  Schema.TaggedStruct("Importing", { name: Schema.String }),
  Schema.TaggedStruct("Done", {
    name: Schema.String,
    imported: Schema.Int,
    skipped: Schema.Int,
    failed: Schema.Int,
  }),
  Schema.TaggedStruct("Stopped", { name: Schema.String, reason: Schema.String }),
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

/** Reads one FIT file in the browser and posts it to the API as base64. */
class ImportFitFile extends Command.Service<ImportFitFile>()("leveret/ImportFitFile", {
  args: {
    writer: Writer,
    key: Schema.String,
    file: Schema.instanceOf(File),
    strydCpWatts: Schema.NullOr(Schema.Finite),
  },
  success: ImportMessage,
  mode: "queue",
  invalidates: () => [RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      const timeZone = yield* DeviceTimeZone;
      return ({ writer, key, file, strydCpWatts }) =>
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
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Reads a Strava export ZIP in the browser and imports its runs in batches. */
class ImportStravaFile extends Command.Service<ImportStravaFile>()("leveret/ImportStravaFile", {
  args: { writer: Writer, file: Schema.instanceOf(File) },
  success: ImportMessage,
  mode: "queue",
  invalidates: () => [RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      const timeZone = yield* DeviceTimeZone;
      return ({ writer, file }) =>
        send(
          writer,
          importStravaArchive(fileZipSource(file), (activities) =>
            client.imports
              .importStrava({
                payload: {
                  activities: Arr.map(activities, (activity) => ({ ...activity, timeZone })),
                },
              })
              .pipe(withAnswerLimit(UPLOAD_LIMIT)),
          ),
          {
            stored: (totals) => ImportMessage.ImportedStrava(totals),
            refused: (reason, error) =>
              ImportMessage.FailedStrava({
                reason: Schema.is(ApiUnavailable)(error) ? reason : error.message,
              }),
          },
          ARCHIVE_LIMIT,
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The summary of a Strava import: one row per result, counts aligned on the right. */
const stravaSummary = <M>(h: Html.H<M>, state: StravaState) => {
  if (state._tag === "Importing") {
    return h.p.class("rr-imp-detail").attr("role", "status").children(`Importing ${state.name}`);
  }
  if (state._tag === "Stopped") {
    return h.p
      .class("rr-imp-detail")
      .attr("role", "alert")
      .style({ color: colorValue("deepHeather") })
      .children(`${state.name}: ${state.reason}`);
  }
  const rows: ReadonlyArray<readonly [string, number]> = [
    ["Imported", state.imported],
    ["Skipped", state.skipped],
    ["Failed", state.failed],
  ];
  return h.table
    .class("rr-table")
    .attr("aria-label", `Strava import of ${state.name}`)
    .children(
      h.thead(h.tr(headCell(h, "Result", false), headCell(h, "Activities", true))),
      h.tbody(
        Arr.map(rows, ([label, count]) =>
          h.tr.key(label).children(h.td.children(label), numberCell(h, String(count))),
        ),
      ),
    );
};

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
  props: Schema.Struct({ userId: Schema.String }),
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
        ? { _tag: "Stopped" as const, name: model.strava.name, reason: NO_ANSWER }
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
        const watts = cp.ok ? cp.watts : null;
        return next.run(
          ...Arr.filterMap(chosen, ({ file, key, reason }) =>
            reason === null
              ? Result.succeed(
                  ImportFitFile.make({
                    writer: writerOf($.props.userId),
                    key,
                    file,
                    strydCpWatts: watts,
                  }),
                )
              : Result.failVoid,
          ),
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
        return $.evolve({ strava: { _tag: "Importing", name: file.name } }).run(
          ImportStravaFile.make({ writer: writerOf($.props.userId), file }),
        );
      },
      ImportedStrava: ($, { imported, skipped, failed }) =>
        $.evolve({
          strava: (state) => ({
            _tag: "Done",
            name: state?.name ?? "",
            imported,
            skipped,
            failed,
          }),
        }),
      FailedStrava: ($, { reason }) =>
        $.evolve({
          strava: (state) => ({ _tag: "Stopped", name: state?.name ?? "", reason }),
        }),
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
              .children("Drop .fit files or choose them, up to 12 MB each"),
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
              .children("Drop the ZIP of a Strava account export or choose it"),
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
              .class("rr-imp-card", "rr-table-wrap")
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
                            h.td.style({ fontWeight: "500" }).children(row.name),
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
      ),
  })
  .pipe(Component.provide(Layer.mergeAll(ImportFitFile.layer, ImportStravaFile.layer)));

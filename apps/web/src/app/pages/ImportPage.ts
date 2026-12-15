import { colorValue, spacing, typeScale } from "@leveret/tokens/tokens";
import { BadRequestError, Unauthorized } from "@leveret/contract/Errors";
import { MAX_FIT_BASE64_LENGTH } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html, HtmlFiles } from "effect/ui/html";
import { bytesToBase64 } from "../base64.ts";
import { GetSession, LeveretClient, RunsTag } from "../leveret.ts";
import { AppRoute } from "../routes.ts";
import {
  apiAlert,
  cellStyle,
  headCellStyle,
  linkStyle,
  loading,
  pageHeading,
  signInPrompt,
  tableStyle,
} from "../view.ts";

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
});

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

/** The text of a failed import. */
const failureReason = (error: unknown): string => {
  if (Schema.is(BadRequestError)(error)) {
    return error.message;
  }
  if (Schema.is(Unauthorized)(error)) {
    return "Signed out.";
  }
  if (error instanceof HtmlFiles.FileReadError) {
    return "The file could not be read.";
  }
  return "The API does not answer.";
};

/** Reads one FIT file in the browser and posts it to the API as base64. */
class ImportFitFile extends Command.Service<ImportFitFile>()("leveret/ImportFitFile", {
  args: {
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
      return ({ key, file, strydCpWatts }) =>
        HtmlFiles.readAsBytes(file).pipe(
          Effect.map(bytesToBase64),
          Effect.flatMap((fitBase64) =>
            fitBase64.length > MAX_FIT_BASE64_LENGTH
              ? Effect.fail(new BadRequestError({ message: "The file is larger than 12 MB." }))
              : client.imports.importFit({
                  payload: {
                    filename: file.name === "" ? "run.fit" : file.name,
                    fitBase64,
                    ...(strydCpWatts === null ? {} : { strydCpWatts }),
                  },
                }),
          ),
          Effect.match({
            onSuccess: (result) =>
              ImportMessage.SucceededImportFit({
                key,
                runId: result.runId,
                deduplicated: result.deduplicated,
              }),
            onFailure: (error) =>
              ImportMessage.FailedImportFit({ key, reason: failureReason(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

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

const statusCell = <M>(h: Html.H<M>, row: ImportRow) =>
  h.td
    .attr("data-status", row.status)
    .style({
      ...cellStyle,
      color: row.status === "failed" ? colorValue("deepHeather") : colorValue("ink"),
    })
    .children(
      row.reason === null ? STATUS_TEXT[row.status] : `${STATUS_TEXT[row.status]}: ${row.reason}`,
    );

const fieldStyle = {
  display: "grid",
  gap: `${spacing.xs}px`,
  margin: `0 0 ${spacing.md}px`,
  maxWidth: "20rem",
  fontSize: `${typeScale.sm}px`,
  color: colorValue("muted"),
};

const inputStyle = {
  fontSize: `${typeScale.md}px`,
  padding: `${spacing.xs}px ${spacing.sm}px`,
  border: `1px solid ${colorValue("line")}`,
  borderRadius: "4px",
  background: colorValue("paper"),
  color: colorValue("ink"),
};

/** The import of Stryd FIT files: each chosen file becomes a run. */
export const ImportPage = Html.component({
  name: "ImportPage",
  model: Schema.Struct({
    cp: Schema.String,
    nextKey: Schema.Int,
    rows: Schema.Array(ImportRow),
  }),
  message: ImportMessage,
  queries: { session: { query: GetSession, args: () => ({}) } },
})
  .make({
    init: () => ({ cp: "", nextKey: 0, rows: [] }),
    update: {
      UpdatedCp: ($, { text }) => $.evolve({ cp: text }),
      ChoseFiles: ($, { files }) => {
        const cp = parseCp($.model.cp);
        const chosen = Arr.map(files, (file, index) => ({
          file,
          key: String($.model.nextKey + index),
        }));
        const rows = Arr.map(chosen, ({ file, key }): ImportRow => ({
          key,
          name: file.name,
          status: cp.ok ? "importing" : "failed",
          runId: null,
          reason: cp.ok ? null : "Stryd CP must be a positive number of watts.",
        }));
        const next = $.evolve({
          nextKey: $.model.nextKey + files.length,
          rows: (current) => [...rows, ...current],
        });
        return cp.ok
          ? next.run(
              ...Arr.map(chosen, ({ file, key }) =>
                ImportFitFile.make({ key, file, strydCpWatts: cp.watts }),
              ),
            )
          : next;
      },
      SucceededImportFit: ($, { key, runId, deduplicated }) =>
        $.evolve({
          rows: (rows) =>
            updateRow(rows, key, { status: deduplicated ? "duplicate" : "imported", runId }),
        }),
      FailedImportFit: ($, { key, reason }) =>
        $.evolve({ rows: (rows) => updateRow(rows, key, { status: "failed", reason }) }),
    },
    head: () => [Head.title("Import")],
    view: (h, model) =>
      h.section(
        pageHeading(h, "Import"),
        AsyncResult.match(h.queries.session, {
          onInitial: () => loading(h),
          onFailure: () => apiAlert(h),
          onSuccess: ({ value }) =>
            value === null
              ? signInPrompt(h)
              : h.div(
                  h.label.style(fieldStyle).children(
                    "Stryd CP (W)",
                    h.input
                      .attrs({ type: "number", min: "1", step: "1", inputmode: "numeric" })
                      .style(inputStyle)
                      .value(model.cp)
                      .on("input", ({ value }) => ImportMessage.UpdatedCp({ text: value })),
                  ),
                  h.label.style(fieldStyle).children(
                    "FIT files",
                    h.input
                      .attrs({ type: "file", accept: ".fit", multiple: "" })
                      .style(inputStyle)
                      .value("")
                      .on("change", ({ files }) => ImportMessage.ChoseFiles({ files })),
                  ),
                  model.rows.length === 0
                    ? null
                    : h.table
                        .attr("aria-label", "Imports")
                        .style(tableStyle)
                        .children(
                          h.thead(
                            h.tr(
                              h.th.attr("scope", "col").style(headCellStyle).children("File"),
                              h.th.attr("scope", "col").style(headCellStyle).children("Status"),
                              h.th.attr("scope", "col").style(headCellStyle).children("Run"),
                            ),
                          ),
                          h.tbody(
                            Arr.map(model.rows, (row) =>
                              h.tr.key(row.key).children(
                                h.td.style(cellStyle).children(row.name),
                                statusCell(h, row),
                                h.td.style(cellStyle).children(
                                  row.runId === null
                                    ? null
                                    : h.a
                                        .attr(
                                          "href",
                                          AppRoute.RunReview.href({ params: { runId: row.runId } }),
                                        )
                                        .style(linkStyle)
                                        .children("Open run"),
                                ),
                              ),
                            ),
                          ),
                        ),
                ),
        }),
      ),
  })
  .pipe(Component.provide(Layer.mergeAll(GetSession.layer, ImportFitFile.layer)));

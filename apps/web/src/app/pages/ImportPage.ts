import { colorValue } from "@leveret/tokens/tokens";
import { icon } from "@leveret/ui/components/icons";
import { BadRequestError, Unauthorized } from "@leveret/contract/Errors";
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
import { LeveretClient, RunsTag } from "../leveret.ts";
import { AppRoute } from "../routes.ts";
import { headCell, pageHeading } from "../view.ts";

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

/** The largest FIT file that fits in `MAX_FIT_BASE64_LENGTH` once encoded: 12 MB. */
const MAX_FIT_BYTES = (MAX_FIT_BASE64_LENGTH / 4) * 3;

/** Why a chosen file cannot be imported, or `null` when its size is in range. */
const sizeProblem = (file: File): string | null => {
  if (file.size === 0) {
    return "The file is empty.";
  }
  return file.size > MAX_FIT_BYTES ? "The file is larger than 12 MB." : null;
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
            client.imports.importFit({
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
  model: Schema.Struct({
    cp: Schema.String,
    nextKey: Schema.Int,
    rows: Schema.Array(ImportRow),
  }),
  message: ImportMessage,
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
          reason: cp.ok ? sizeProblem(file) : "Stryd CP must be a positive number of watts.",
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
              ? Result.succeed(ImportFitFile.make({ key, file, strydCpWatts: watts }))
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
    },
    head: () => [Head.title("Import")],
    view: (h, model) =>
      h.section.class("rr-page").children(
        pageHeading(h, "Import runs"),
        h.div
          .class("rr-card", "rr-card-pad")
          .style({ display: "grid", gap: "18px", maxWidth: "760px" })
          .children(
            h.div.class("rr-dropzone").children(
              icon(h, "import", 24),
              h.span
                .class("rr-dropzone-title")
                .attr("aria-hidden", "true")
                .children("Drop .fit files or choose them"),
              h.span
                .class("rr-muted")
                .attr("aria-hidden", "true")
                .children("Up to 12 MB each · Watch runs arrive on their own"),
              h.input
                .attrs({ type: "file", accept: ".fit", multiple: "", "aria-label": "FIT files" })
                .value("")
                .on("change", ({ files }) => ImportMessage.ChoseFiles({ files })),
            ),
            h.label
              .class("rr-field")
              .style({ maxWidth: "240px" })
              .children(
                "Stryd CP (W)",
                h.input
                  .class("rr-input")
                  .attrs({ type: "number", min: "1", step: "1", inputmode: "numeric" })
                  .value(model.cp)
                  .on("input", ({ value }) => ImportMessage.UpdatedCp({ text: value })),
              ),
          ),
        model.rows.length === 0
          ? null
          : h.div
              .class("rr-card", "rr-card-pad", "rr-table-wrap")
              .style({ maxWidth: "760px" })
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
  .pipe(Component.provide(ImportFitFile.layer));

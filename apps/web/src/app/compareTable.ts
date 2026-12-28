/**
 * The table for values that a runner compares, such as before and after. Each
 * value has its own column, so the numbers of all rows line up. The unit is in
 * the column head or in the row name.
 */
import * as Arr from "effect/Array";
import type { Html } from "effect/ui/html";
import { MISSING } from "./format.ts";
import { type ValueText, valueText } from "./view.ts";

/** One row: its name, an optional note after the name, and one text per value column. An empty text in a body row shows as `noValue`. */
interface CompareRow {
  readonly key: string;
  readonly name: string;
  /** The page that the name opens. */
  readonly href?: string | undefined;
  readonly note?: string | undefined;
  readonly cells: ReadonlyArray<string | ValueText>;
  /** The state of the row, for its style. */
  readonly tone?: string | undefined;
}

interface CompareTable {
  readonly label: string;
  /** The head of the name column, then the head of each value column. */
  readonly columns: readonly [string, ...ReadonlyArray<string>];
  readonly rows: ReadonlyArray<CompareRow>;
  /** The row that sums up the others, below them. A column without a sum stays empty. */
  readonly foot?: CompareRow | undefined;
  /** The value columns that show in ink and bold, from 0. The other columns are muted. */
  readonly strong: ReadonlyArray<number>;
  /** The value columns that hold text, from 0. They go to the left, and numbers go to the right. */
  readonly text?: ReadonlyArray<number> | undefined;
  /** The text of a body cell without a value. The default is `-`. */
  readonly noValue?: string | undefined;
}

/** `true` for a value column that holds text, for its alignment. */
const textFlag = ({ text }: CompareTable, index: number): string | undefined =>
  text !== undefined && Arr.contains(text, index) ? "true" : undefined;

/** One row of the table. */
const compareRow = <M>(h: Html.H<M>, row: CompareRow, table: CompareTable, noValue: string) =>
  h.tr
    .key(row.key)
    .attr("data-tone", row.tone)
    .children(
      h.th
        .attr("scope", "row")
        .children(
          row.href === undefined ? row.name : h.a.attr("href", row.href).children(row.name),
          row.note === undefined ? null : [" ", h.small(row.note)],
        ),
      Arr.map(row.cells, (cell, index) =>
        h.td
          .key(String(index))
          .attrs({
            "data-strong": Arr.contains(table.strong, index) ? "true" : undefined,
            "data-text": textFlag(table, index),
          })
          .children(typeof cell === "string" ? cell || noValue : valueText(h, cell)),
      ),
    );

/** A table of compared values, in a region that scrolls on a narrow screen. */
export const compareTable = <M>(
  h: Html.H<M>,
  table: CompareTable,
): Html.Element<M, never, Html.Events, HTMLDivElement, "div"> =>
  h.div
    .class("rr-table-wrap")
    .attrs({ tabindex: "0", role: "region", "aria-label": table.label })
    .children(
      h.table
        .class("rr-compare")
        .attr("aria-label", table.label)
        .children(
          h.thead(
            h.tr(
              Arr.map(table.columns, (column, index) =>
                h.th
                  .key(column)
                  .attrs({ scope: "col", "data-text": textFlag(table, index - 1) })
                  .children(column),
              ),
            ),
          ),
          h.tbody(
            Arr.map(table.rows, (row) => compareRow(h, row, table, table.noValue ?? MISSING)),
          ),
          table.foot === undefined ? null : h.tfoot(compareRow(h, table.foot, table, "")),
        ),
    );

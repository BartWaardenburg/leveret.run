/**
 * The reps of a run against the newest equal session: a row for each planned
 * rep with its power in both runs, the change and a bar, then the averages and
 * the target of each run.
 */
import type { PowerUnit } from "@leveret/ui/geometry/timeSeries";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { numberText, signedWhole } from "../../format.ts";
import { AppRoute } from "../../routes.ts";
import { changeTone, runNames, shownChange } from "./change.ts";
import { STATE_NAMES } from "./planSteps.ts";
import { hasSameReps, repText, type Session, type SessionRep, targetText } from "./sessions.ts";
import type { PowerRange } from "./steps.ts";

/** The size of the bar of one rep in the comparison, in pixels. */
const REP_BAR = { width: 120, height: 14 } as const;

/** The powers that the rep bars span: the target with room for every rep. */
const repDomain = (now: Session, before: Session, powerUnit: PowerUnit): PowerRange | null => {
  const values = Arr.flatMap([...now.reps, ...before.reps], (rep) => [
    ...(rep.power === null ? [] : [rep.power]),
    ...(rep.target === null ? [] : [rep.target.min, rep.target.max]),
  ]);
  if (values.length === 0) {
    return null;
  }
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = Math.max(powerUnit === "W" ? 8 : 3, (high - low) * 0.25);
  return { min: low - pad, max: high + pad };
};

/** One rep of the comparison: the target band, the earlier power and this power. */
const repBar = <M>(
  h: Html.H<M>,
  domain: PowerRange,
  target: PowerRange | null,
  now: number | null,
  before: number | null,
) => {
  const x = (watts: number): number =>
    Math.round(((watts - domain.min) / (domain.max - domain.min)) * REP_BAR.width * 10) / 10;
  const middle = String(REP_BAR.height / 2);
  return h.svg
    .attrs({
      viewBox: `0 0 ${REP_BAR.width} ${REP_BAR.height}`,
      width: String(REP_BAR.width),
      height: String(REP_BAR.height),
      "aria-hidden": "true",
    })
    .children(
      h.line.attrs({
        x1: "0",
        x2: String(REP_BAR.width),
        y1: middle,
        y2: middle,
        stroke: "var(--color-border)",
      }),
      target === null
        ? null
        : h.rect.attrs({
            x: String(x(target.min)),
            y: "2",
            width: String(Math.max(2, x(target.max) - x(target.min))),
            height: "10",
            rx: "2",
            fill: "rgb(86 99 63 / 14%)",
          }),
      now === null || before === null
        ? null
        : h.line.attrs({
            x1: String(x(before)),
            x2: String(x(now)),
            y1: middle,
            y2: middle,
            stroke: "rgb(31 29 26 / 35%)",
            "stroke-width": "1.5",
          }),
      before === null
        ? null
        : h.circle.attrs({
            cx: String(x(before)),
            cy: middle,
            r: "3.2",
            fill: "var(--color-surface)",
            stroke: "rgb(31 29 26 / 35%)",
            "stroke-width": "1.3",
          }),
      now === null
        ? null
        : h.circle.attrs({ cx: String(x(now)), cy: middle, r: "3.6", fill: "var(--color-olive)" }),
    );
};

/** The power of a rep in a cell, with a mark for a rep that is cut short or trimmed. */
const repCell = <M>(h: Html.H<M>, rep: SessionRep | undefined) => {
  const text = repText(rep, rep?.power ?? null);
  const mark = rep === undefined || rep.state === "done" ? null : STATE_NAMES[rep.state];
  return h.td.children(text, mark === null || mark === text ? null : h.small.children(` ${mark}`));
};

/** The power of a rep that compares with a full one, or `null`. */
const fullPower = (rep: SessionRep | undefined): number | null =>
  rep?.state === "done" ? rep.power : null;

/** The name of a rep without the number of reps, which the table shows by its rows. */
const shortName = ({ name }: SessionRep): string => Str.replace(/ \/ \d+$/u, "")(name);

/** The change between two powers. */
const changeCell = <M>(h: Html.H<M>, now: number | null, before: number | null) => {
  const delta = shownChange(now, before);
  return h.td
    .attr("data-tone", changeTone(delta, true))
    .children(delta === null ? "-" : signedWhole(delta));
};

/** The rows of the comparison: each rep with its power in both runs, the change and a bar. */
export const repRows = <M>(
  h: Html.H<M>,
  now: Session,
  before: Session,
  powerUnit: PowerUnit,
): View.Content<M> => {
  const domain = repDomain(now, before, powerUnit);
  const [today, day] = runNames(now.startedAt, before.startedAt);
  return h.table
    .class("rr-rv-compare-rows")
    .attr("aria-label", `Rep power in ${powerUnit}`)
    .children(
      h.thead(
        h.tr(
          h.th.attr("scope", "col").children(h.span.class("rr-visually-hidden").children("Rep")),
          h.th.attrs({ scope: "col", "data-run": "now" }).children(today),
          h.th.attrs({ scope: "col", "data-run": "before" }).children(day),
          h.th.attr("scope", "col").children("Change"),
          h.td.attr("aria-hidden", "true"),
        ),
      ),
      h.tbody(
        Arr.map(now.reps, (rep, index) => {
          const old = before.reps[index];
          const oldPower = old?.power ?? null;
          return h.tr
            .key(String(index))
            .children(
              h.th.attr("scope", "row").children(shortName(rep)),
              repCell(h, rep),
              repCell(h, old),
              changeCell(h, fullPower(rep), fullPower(old)),
              h.td.children(
                domain === null ? null : repBar(h, domain, rep.target, rep.power, oldPower),
              ),
            );
        }),
      ),
      h.tfoot(
        h.tr.children(
          h.th.attr("scope", "row").children("Average"),
          h.td.children(numberText(now.power)),
          h.td.children(numberText(before.power)),
          hasSameReps(now, before) ? changeCell(h, now.power, before.power) : h.td.children("-"),
          h.td(),
        ),
        now.hasTarget || before.hasTarget
          ? h.tr
              .attr("data-row", "target")
              .children(
                h.th.attr("scope", "row").children("Target"),
                h.td.children(targetText(now)),
                h.td.children(targetText(before)),
                h.td(),
                h.td(),
              )
          : null,
      ),
    );
};

/** The card of the reps of a run against the reps of an equal session. */
export const repTable = <M>(
  h: Html.H<M>,
  now: Session,
  before: Session,
  powerUnit: PowerUnit,
): View.Content<M> => {
  const [, day] = runNames(now.startedAt, before.startedAt);
  return h.section
    .class("rr-card", "rr-rv-compare")
    .attr("aria-label", `Reps against ${day}`)
    .children(
      h.div
        .class("rr-rv-compare-head")
        .children(
          h.h2
            .class("rr-card-title")
            .children(
              "Reps vs ",
              h.a
                .attr("href", AppRoute.RunReview.href({ params: { runId: before.runId } }))
                .children(day),
            ),
          h.span.class("rr-rv-compare-unit").children(`Power ${powerUnit}`),
        ),
      repRows(h, now, before, powerUnit),
    );
};

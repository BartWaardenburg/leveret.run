/**
 * The telemetry ribbon of a run review, as the Paper review draws it: the
 * state of the run, its family, its plan, its time, its distance, its load
 * and its power source. It reads the same run query as the review, so it adds no request.
 */
import type { RunDetailDocument, RunStepResult } from "@leveret/contract/Runs";
import type { PlannedExtent } from "@leveret/models/Comparison";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import { plannedWork } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { clockText, finite, isRep, numberText } from "../../format.ts";
import { runPowerDisplay } from "../../criticalPower.ts";
import { GetRun, GetSettings, shownSettings, shownValue } from "../../leveret.ts";
import { FAMILY_NAMES, isEstimatedLoad, POWER_SOURCE_NAMES } from "../../runStats.ts";
import { valueText } from "../../view.ts";
import {
  distanceText,
  type PowerDisplay,
  powerNumber,
  unitOf,
  withPowerUnit,
} from "../../units.ts";

/** The text of a value that is not loaded yet. */
const MISSING = "-";

/** A duration in whole minutes as `4 min`, or as a clock text below one minute. */
const durationText = (seconds: number): string =>
  seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60} min` : clockText(seconds);

/**
 * The plan of a workout as the ribbon names it, such as `5 x 4 min @ 285–300 W`:
 * the number of work steps, their shared duration and their shared target.
 * `null` without work steps or when the work steps differ in duration.
 * `scheduled` are the work steps of the scheduled workout, because a run that
 * stopped early did not record each one.
 */
export const planText = (
  steps: ReadonlyArray<RunStepResult>,
  display: PowerDisplay,
  scheduled?: ReadonlyArray<Pick<PlannedExtent, "durationSec">>,
): string | null => {
  const work = Arr.filter(steps, isRep);
  const extents =
    scheduled ?? Arr.map(work, ({ plannedDurationSec }) => ({ durationSec: plannedDurationSec }));
  const first = Arr.head(work);
  if (Option.isNone(first)) {
    return null;
  }
  const planned = first.value.plannedDurationSec;
  if (planned === null || !Arr.every(extents, ({ durationSec }) => durationSec === planned)) {
    return null;
  }
  const min = finite(first.value.plannedMinPowerW);
  const max = finite(first.value.plannedMaxPowerW);
  const shared = Arr.every(
    work,
    (step) => step.plannedMinPowerW === min && step.plannedMaxPowerW === max,
  );
  const target =
    min !== null && max !== null && shared
      ? ` @ ${withPowerUnit(`${powerNumber(min, display)}\u2013${powerNumber(max, display)}`, display.unit)}`
      : "";
  return `${extents.length} x ${durationText(planned)}${target}`;
};

/** One cell of the ribbon: an uppercase micro label and the value in ink. An estimate starts with `~`. */
const cell = <M>(h: Html.H<M>, key: string, label: string, value: string, estimated = false) =>
  h.div
    .key(key)
    .class("rr-ribbon-cell")
    .attr("data-cell", key)
    .children(h.dt(label), h.dd(valueText(h, { text: value, estimated })));

/** The cells of a loaded run. */
const runCells = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  unit: DistanceUnit,
  display: PowerDisplay,
) => {
  const run = detail.run;
  const plan = planText(
    detail.stepResults ?? [],
    display,
    detail.planned === undefined ? undefined : plannedWork(detail.planned.workout),
  );
  return [
    run.family === undefined ? null : cell(h, "family", "Family", FAMILY_NAMES[run.family]),
    plan === null ? null : cell(h, "plan", "Plan", plan),
    cell(h, "elapsed", "Elapsed", clockText(run.durationSec)),
    cell(h, "distance", "Distance", distanceText(run.distanceM, unit)),
    run.load === undefined
      ? null
      : cell(h, "load", "Load", numberText(run.load), isEstimatedLoad(run)),
    run.powerSource === undefined || finite(run.averagePowerW) === null
      ? null
      : cell(h, "power-source", "Power source", POWER_SOURCE_NAMES[run.powerSource]),
  ];
};

/**
 * The ribbon of the review of one run. The first cell carries the live dot:
 * olive with `Complete` for a stored run, ochre while the run loads, and
 * deep heather when the read fails.
 */
export const RunRibbon = Html.component({
  name: "RunRibbon",
  model: Schema.Null,
  message: Schema.Never,
  props: Schema.Struct({ userId: Schema.String, runId: Schema.String }),
  queries: {
    run: {
      query: GetRun,
      args: ({ props }) => ({ userId: props.userId, runId: props.runId }),
    },
    settings: { query: GetSettings, args: ({ props }) => ({ userId: props.userId }) },
  },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => {
      const result = h.queries.run;
      const detail = shownValue(result);
      const state = AsyncResult.isSuccess(result)
        ? "synced"
        : AsyncResult.isFailure(result)
          ? "offline"
          : "waiting";
      const status = detail !== null ? "Complete" : state === "offline" ? "Not loaded" : MISSING;
      return h.div
        .class("rr-ribbon")
        .attrs({ role: "region", "aria-label": "Run telemetry", tabindex: "0" })
        .children(
          h.dl(
            h.div
              .key("state")
              .class("rr-ribbon-cell")
              .attr("data-cell", "state")
              .children(
                h.dt(
                  h.span.class("rr-live").attrs({ "aria-hidden": "true", "data-state": state }),
                  h.span.class("rr-visually-hidden").children("Run"),
                ),
                h.dd(status),
              ),
            ...(detail === null
              ? []
              : runCells(
                  h,
                  detail,
                  unitOf(h.queries.settings),
                  runPowerDisplay(detail.run, shownSettings(h.queries.settings)),
                )),
          ),
        );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(GetRun.layer, GetSettings.layer)));

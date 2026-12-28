/**
 * The workspace header of a run review, as in the Paper design: the link to
 * the runs, the name and the day of the run, its time, its distance, its load
 * and its power source. It reads the same run query as the review, so it adds
 * no request.
 */
import type { RunDetailDocument } from "@leveret/contract/Runs";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { runClock } from "../../days.ts";
import { clockText, finite, numberText, rowDayText, runTitle } from "../../format.ts";
import { GetRun, GetSettings, shownValue } from "../../leveret.ts";
import { isEstimatedLoad, POWER_SOURCE_NAMES } from "../../runStats.ts";
import { distanceText, unitOf } from "../../units.ts";
import {
  HeaderPlace,
  type HeaderReadout,
  readSync,
  workspaceHeader,
} from "../../workspaceHeader.ts";

/** The readouts of a loaded run. A load and a power source show only when the run has them. */
const runReadouts = (
  { run }: RunDetailDocument,
  unit: DistanceUnit,
): ReadonlyArray<HeaderReadout> => [
  { key: "elapsed", label: "Elapsed", value: clockText(run.durationSec) },
  { key: "distance", label: "Distance", value: distanceText(run.distanceM, unit) },
  {
    key: "load",
    label: "Load",
    value: { text: numberText(run.load), estimated: isEstimatedLoad(run) },
  },
  ...(run.powerSource === undefined || finite(run.averagePowerW) === null
    ? []
    : [
        {
          key: "power-source",
          label: "Power from",
          value: POWER_SOURCE_NAMES[run.powerSource],
        },
      ]),
];

/** The header of the review of one run. */
export const RunHeader = Html.component({
  name: "RunHeader",
  model: Schema.Null,
  message: Schema.Never,
  props: Schema.Struct({ userId: Schema.String, runId: Schema.String, place: HeaderPlace }),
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
      const place = h.props.place;
      // The server answered that it has no such run, so the page is not offline.
      const isMissing = Option.exists(
        AsyncResult.error(result),
        ({ _tag }) => _tag === "@leveret/web/RunMissing",
      );
      return workspaceHeader(h, {
        label: "Run status",
        place: detail === null ? place : { ...place, page: runTitle(detail.run) },
        note: detail === null ? null : rowDayText(runClock(detail.run)),
        readouts: detail === null ? [] : runReadouts(detail, unitOf(h.queries.settings)),
        sync: isMissing ? null : readSync(result),
      });
    },
  })
  .pipe(Component.provide(Layer.mergeAll(GetRun.layer, GetSettings.layer)));

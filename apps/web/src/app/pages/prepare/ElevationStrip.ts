/**
 * The elevation strip of the route builder, and its plot for other profiles:
 * the profile as an area over the distance, with the grade bands of the Paper
 * design under the line. A synthetic profile shows the line only and no
 * climb, because it is not terrain.
 */
import type { ElevationProfile } from "@leveret/contract/Routing";
import { palette } from "@leveret/tokens/tokens";
import { distanceStep } from "@leveret/ui/geometry/route";
import { type DistanceUnit, METRES_PER_UNIT } from "@leveret/ui/geometry/units";
import { ScrubCursor } from "@leveret/ui/scrub/ScrubCursor";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { Html } from "effect/ui/html";
import { numberText } from "../../format.ts";
import { RouteReadout } from "../../map/scrubReadouts.ts";
import { distanceText } from "../../units.ts";

/**
 * The drawing frame of the profile. CSS stretches it to the column at a fixed
 * height, so the axis texts are HTML around it: they keep their size at each width.
 */
const FRAME = { width: 1000, height: 92, top: 2 };

/** A grade band: under 2%, 2 to 5%, or over 5%. */
type GradeBand = "flat" | "mid" | "steep";

/** The name and the fill of each grade band. */
const BANDS: Readonly<Record<GradeBand, { readonly name: string; readonly fill: string }>> = {
  flat: { name: "Under 2%", fill: palette.line },
  mid: { name: "2 to 5%", fill: palette.wheat },
  steep: { name: "Over 5%", fill: palette.heather },
};

/** The band of a grade in percent. */
const bandOf = (gradePct: number): GradeBand =>
  gradePct > 5 ? "steep" : gradePct >= 2 ? "mid" : "flat";

/** The x and y of each sample in the frame. */
interface Plot {
  readonly xs: ReadonlyArray<number>;
  readonly ys: ReadonlyArray<number>;
  readonly lowM: number;
  readonly highM: number;
  /** The altitude at the top of the frame. */
  readonly topM: number;
  readonly totalM: number;
}

/** The two columns of a profile. */
type ProfileLine = Pick<ElevationProfile, "distanceM" | "elevationM">;

/**
 * The samples of a profile in the frame, or `null` with fewer than two samples.
 * The value axis covers at least `minAxisM` metres.
 */
const plotOf = (profile: ProfileLine, minAxisM: number): Plot | null => {
  const count = Math.min(profile.distanceM.length, profile.elevationM.length);
  if (count < 2) {
    return null;
  }
  const distances = profile.distanceM.slice(0, count);
  const elevations = profile.elevationM.slice(0, count);
  const totalM = Math.max(1, distances[count - 1] ?? 1);
  const lowM = Math.min(...elevations);
  const highM = Math.max(...elevations);
  const topM = Math.max(lowM + minAxisM, highM);
  return {
    xs: Arr.map(distances, (distanceM) => (distanceM / totalM) * FRAME.width),
    ys: Arr.map(
      elevations,
      (elevationM) =>
        FRAME.top + (1 - (elevationM - lowM) / (topM - lowM)) * (FRAME.height - FRAME.top),
    ),
    lowM,
    highM,
    topM,
    totalM,
  };
};

/** The points from sample `from` to sample `to` along the line, as SVG coordinates. */
const linePoints = (plot: Plot, from: number, to: number): string =>
  Arr.join(
    Arr.map(Arr.range(from, to), (index) => {
      const x = plot.xs[index] ?? 0;
      const y = plot.ys[index] ?? FRAME.height;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }),
    " ",
  );

/** One area under the line from sample `from` to sample `to`, as polygon points. */
const areaPoints = (plot: Plot, from: number, to: number): string =>
  `${(plot.xs[from] ?? 0).toFixed(1)},${FRAME.height} ${linePoints(plot, from, to)} ${(plot.xs[to] ?? 0).toFixed(1)},${FRAME.height}`;

/** One run of samples with the same grade band. */
interface BandRun {
  readonly band: GradeBand;
  readonly from: number;
  readonly to: number;
}

/** The runs of samples that share a grade band, in order. */
const bandRuns = (profile: ProfileLine, count: number): ReadonlyArray<BandRun> => {
  const runs: Array<BandRun> = [];
  for (let index = 1; index < count; index += 1) {
    const run = (profile.distanceM[index] ?? 0) - (profile.distanceM[index - 1] ?? 0);
    const rise = (profile.elevationM[index] ?? 0) - (profile.elevationM[index - 1] ?? 0);
    const band = run > 0 ? bandOf((Math.abs(rise) / run) * 100) : "flat";
    const last = runs[runs.length - 1];
    if (last !== undefined && last.band === band) {
      runs[runs.length - 1] = { ...last, to: index };
    } else {
      runs[runs.length] = { band, from: index - 1, to: index };
    }
  }
  return runs;
};

/** The most steps on the axis of a way under 2 units. */
const MAX_SHORT_STEPS = 5;

/**
 * The step of the distance axis in hundredths of a unit. A way under 2 units
 * has a step of a part of a unit, so the axis shows a scale.
 */
const axisStep = (total: number): number =>
  total < 200
    ? Option.getOrElse(
        Arr.findFirst([1, 2, 5, 10, 20], (step) => total / step <= MAX_SHORT_STEPS),
        () => 50,
      )
    : distanceStep(total / 100) * 100;

/** The distance axis: a number at each step, at its share of the width. The first one has the unit. */
const distanceAxis = <M>(h: Html.H<M>, plot: Plot, unit: DistanceUnit) => {
  // Whole hundredths keep each division exact, so a tick at the end of the way stays.
  const total = Math.max(1, Math.round((plot.totalM / METRES_PER_UNIT[unit]) * 100));
  const step = axisStep(total);
  return h.div.class("rr-builder-plot-x").children(
    Arr.map(Arr.range(0, Math.floor(total / step)), (index) =>
      h.span
        .key(String(index))
        .style({ left: `${((index * step * 100) / total).toFixed(2)}%` })
        .children(index === 0 ? `0 ${unit}` : String((index * step) / 100)),
    ),
  );
};

/** The summary line of the strip: the climb and the descent, or nothing for a synthetic profile. */
const summaryText = (profile: ElevationProfile, gainM: number, lossM: number): string | null =>
  profile.source === "synthetic"
    ? null
    : `+${numberText(gainM)} m climb, -${numberText(lossM)} m descent`;

/** The legend of the grade bands. */
export const bandLegend = <M>(
  h: Html.H<M>,
): Html.Element<M, never, Html.Events, HTMLUListElement, "ul"> =>
  h.ul
    .class("rr-builder-bands")
    .attr("aria-label", "Grade")
    .children(
      Arr.map(["flat", "mid", "steep"] as const, (band) =>
        h.li.key(band).children(h.i.style({ background: BANDS[band].fill }), BANDS[band].name),
      ),
    );

/**
 * The drawing of a profile with its two axes, or an empty frame without one. A
 * synthetic profile has no grade bands. The value axis covers at least `minAxisM` metres.
 * With `scrubKey`, the pointer over the drawing chooses a point of that channel.
 */
export const profilePlot = <M>(
  h: Html.H<M>,
  profile: ProfileLine | null,
  synthetic: boolean,
  unit: DistanceUnit,
  minAxisM = 1,
  scrubKey: string | null = null,
): Html.Element<M, never, Html.Events, HTMLDivElement, "div"> => {
  const plot = profile === null ? null : plotOf(profile, minAxisM);
  const count = plot === null ? 0 : plot.xs.length;
  return h.div.class("rr-builder-plot").children(
    plot === null
      ? null
      : h.div
          .class("rr-builder-plot-y")
          .children(
            h.span.children(`${numberText(plot.topM)} m`),
            h.span.children(`${numberText(plot.lowM)} m`),
          ),
    h.div.class("rr-builder-plot-area").children(
      h.svg
        .attrs({
          viewBox: `0 0 ${FRAME.width} ${FRAME.height}`,
          preserveAspectRatio: "none",
          role: "img",
          "aria-label":
            plot === null
              ? "No profile"
              : `Elevation from ${numberText(plot.lowM)} to ${numberText(plot.highM)} m over ${distanceText(plot.totalM, unit)}`,
        })
        .children(
          plot === null || profile === null
            ? null
            : h.g.children(
                synthetic
                  ? h.polygon.attrs({
                      points: areaPoints(plot, 0, count - 1),
                      fill: palette.well,
                    })
                  : h.g.children(
                      Arr.map(bandRuns(profile, count), (run) =>
                        h.polygon.key(`band${run.from}`).attrs({
                          points: areaPoints(plot, run.from, run.to),
                          fill: BANDS[run.band].fill,
                        }),
                      ),
                    ),
                h.polyline.attrs({
                  points: linePoints(plot, 0, count - 1),
                  fill: "none",
                  stroke: palette.ink,
                  "stroke-width": "1.2",
                  "stroke-linejoin": "round",
                  "vector-effect": "non-scaling-stroke",
                }),
              ),
        ),
      plot === null || profile === null || scrubKey === null
        ? null
        : h.div
            .key("scrub")
            .class("rr-scrub")
            .onMount(
              ScrubCursor({
                args: {
                  scrubKey,
                  source: "strip",
                  xs: Arr.map(plot.xs, (x) => x / FRAME.width),
                  bottom: 1,
                  lanes: [{ chip: "strip", ys: Arr.map(plot.ys, (y) => y / FRAME.height) }],
                  keys: false,
                },
              }),
            ),
    ),
    plot === null ? null : distanceAxis(h, plot, unit),
  );
};

/**
 * The elevation strip: the micro label, the climb and the descent, the
 * legend of the grade bands, and the profile. Without a profile, the strip
 * shows the label and an empty frame.
 */
export const elevationStrip = <M>(
  h: Html.H<M>,
  profile: ElevationProfile | null,
  gainM: number,
  lossM: number,
  unit: DistanceUnit,
  scrubKey: string,
): Html.Element<M, never, Html.Events, HTMLElement, "section"> => {
  const synthetic = profile?.source === "synthetic";
  const summary = profile === null ? null : summaryText(profile, gainM, lossM);
  const hasBands = !synthetic && profile !== null && plotOf(profile, 1) !== null;
  return h.section
    .class("rr-card", "rr-builder-strip")
    .attr("aria-label", "Elevation profile")
    .children(
      h.div
        .class("rr-builder-strip-head")
        .children(
          h.span
            .class("rr-micro")
            .children(synthetic ? "Elevation profile, synthetic" : "Elevation profile"),
          summary === null ? null : h.b(summary),
          hasBands ? bandLegend(h) : null,
        ),
      profilePlot(h, profile, synthetic, unit, 1, scrubKey),
      profile === null
        ? null
        : h.div
            .key("readout")
            .attr("hidden", "")
            .onMount(
              RouteReadout({
                scrubKey,
                distanceM: profile.distanceM,
                elevationM: synthetic ? [] : profile.elevationM,
                unit,
              }),
            ),
    );
};

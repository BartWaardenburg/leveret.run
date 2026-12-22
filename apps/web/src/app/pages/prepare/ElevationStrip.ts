/**
 * The elevation strip of the route builder: the profile of the route as an
 * area over the distance, with the grade bands of the Paper
 * design under the line. A synthetic profile shows the line only and no
 * climb, because it is not terrain.
 */
import type { ElevationProfile } from "@leveret/contract/Routing";
import { palette } from "@leveret/tokens/tokens";
import { distanceStep } from "@leveret/ui/geometry/route";
import { type DistanceUnit, METRES_PER_UNIT } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import { Html } from "effect/ui/html";
import { numberText } from "../../format.ts";
import { distanceText } from "../../units.ts";

/** The drawing frame of the strip, in pixels. CSS scales it to the column. */
const FRAME = { width: 1000, height: 120, left: 34, right: 8, top: 8, bottom: 20 };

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
  readonly totalM: number;
}

/** The samples of a profile in the frame, or `null` with fewer than two samples. */
const plotOf = (profile: ElevationProfile): Plot | null => {
  const count = Math.min(profile.distanceM.length, profile.elevationM.length);
  if (count < 2) {
    return null;
  }
  const distances = profile.distanceM.slice(0, count);
  const elevations = profile.elevationM.slice(0, count);
  const totalM = Math.max(1, distances[count - 1] ?? 1);
  const lowM = Math.min(...elevations);
  const highM = Math.max(lowM + 1, ...elevations);
  const plotWidth = FRAME.width - FRAME.left - FRAME.right;
  const plotHeight = FRAME.height - FRAME.top - FRAME.bottom;
  return {
    xs: Arr.map(distances, (distanceM) => FRAME.left + (distanceM / totalM) * plotWidth),
    ys: Arr.map(
      elevations,
      (elevationM) => FRAME.top + (1 - (elevationM - lowM) / (highM - lowM)) * plotHeight,
    ),
    lowM,
    highM,
    totalM,
  };
};

/** The baseline of the plot. */
const BASELINE = FRAME.height - FRAME.bottom;

/** The points from sample `from` to sample `to` along the line, as SVG coordinates. */
const linePoints = (plot: Plot, from: number, to: number): string =>
  Arr.join(
    Arr.map(Arr.range(from, to), (index) => {
      const x = plot.xs[index] ?? 0;
      const y = plot.ys[index] ?? BASELINE;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }),
    " ",
  );

/** One area under the line from sample `from` to sample `to`, as polygon points. */
const areaPoints = (plot: Plot, from: number, to: number): string =>
  `${(plot.xs[from] ?? 0).toFixed(1)},${BASELINE} ${linePoints(plot, from, to)} ${(plot.xs[to] ?? 0).toFixed(1)},${BASELINE}`;

/** One run of samples with the same grade band. */
interface BandRun {
  readonly band: GradeBand;
  readonly from: number;
  readonly to: number;
}

/** The runs of samples that share a grade band, in order. */
const bandRuns = (profile: ElevationProfile, count: number): ReadonlyArray<BandRun> => {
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

/** The ticks of the distance axis. */
const distanceTicks = <M>(h: Html.H<M>, plot: Plot, unit: DistanceUnit) => {
  const total = plot.totalM / METRES_PER_UNIT[unit];
  const step = distanceStep(total);
  const plotWidth = FRAME.width - FRAME.left - FRAME.right;
  return Arr.map(Arr.range(0, Math.floor(total / step)), (index) => {
    const distance = index * step;
    return h.svgText
      .key(`distance${distance}`)
      .attrs({
        x: (FRAME.left + (distance / total) * plotWidth).toFixed(1),
        y: String(FRAME.height - 6),
        "text-anchor": "middle",
        class: "rr-builder-axis",
      })
      .children(String(distance));
  });
};

/** The summary line of the strip: the climb and the descent, or nothing for a synthetic profile. */
const summaryText = (profile: ElevationProfile, gainM: number, lossM: number): string | null =>
  profile.source === "synthetic"
    ? null
    : `+${numberText(gainM)} m climb, -${numberText(lossM)} m descent`;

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
): Html.Element<M, never, Html.Events, HTMLElement, "section"> => {
  const synthetic = profile?.source === "synthetic";
  const plot = profile === null ? null : plotOf(profile);
  const count = plot === null ? 0 : plot.xs.length;
  const summary = profile === null ? null : summaryText(profile, gainM, lossM);
  return h.section
    .class("rr-card", "rr-builder-strip")
    .attr("aria-label", "Elevation profile")
    .children(
      h.div.class("rr-builder-strip-head").children(
        h.span
          .class("rr-micro")
          .children(synthetic ? "Elevation profile, synthetic" : "Elevation profile"),
        summary === null ? null : h.b(summary),
        synthetic || plot === null
          ? null
          : h.ul
              .class("rr-builder-bands")
              .attr("aria-label", "Grade")
              .children(
                Arr.map(["flat", "mid", "steep"] as const, (band) =>
                  h.li
                    .key(band)
                    .children(h.i.style({ background: BANDS[band].fill }), BANDS[band].name),
                ),
              ),
      ),
      h.svg
        .attrs({
          viewBox: `0 0 ${FRAME.width} ${FRAME.height}`,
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
                  ? h.polygon.attrs({ points: areaPoints(plot, 0, count - 1), fill: palette.well })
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
                }),
                h.svgText
                  .attrs({ x: "2", y: String(FRAME.top + 8), class: "rr-builder-axis" })
                  .children(`${numberText(plot.highM)} m`),
                h.svgText
                  .attrs({ x: "2", y: String(BASELINE), class: "rr-builder-axis" })
                  .children(`${numberText(plot.lowM)} m`),
                ...distanceTicks(h, plot, unit),
              ),
        ),
    );
};

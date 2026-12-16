import { describe, expect, it } from "@effect/vitest";
import { targetOverlay } from "../src/geometry/targetBand.ts";
import { laneY, timeSeriesLane } from "../src/geometry/timeSeries.ts";

/** A power lane of 11 samples, 1 s apart, on a 100 by 50 frame. */
const lane = (values: ReadonlyArray<number | null>) =>
  timeSeriesLane(
    { kind: "power", values, sampleSeconds: 1 },
    { width: 100, height: 50, yTickCount: 4, xTickCount: 6 },
  );

describe("the target overlay of a chart lane", () => {
  const values = [200, 200, 250, 320, 330, 300, 280, 260, 200, 200, 200];
  const geometry = lane(values);
  const target = { startSeconds: 2, endSeconds: 8, min: 290, max: 310 };

  it("draws one band over the time span and value range of each target", () => {
    const overlay = targetOverlay(geometry, values, 1, [target]);
    expect(overlay.bands).toStrictEqual([
      {
        x: 20,
        y: laneY(geometry, 310),
        width: 60,
        height: (laneY(geometry, 290) ?? 0) - (laneY(geometry, 310) ?? 0),
        startSeconds: 2,
      },
    ]);
  });

  it("draws the samples above the range as over and below it as under", () => {
    const overlay = targetOverlay(geometry, values, 1, [target]);
    // Seconds 3 and 4 are over 310. Second 5 is in range. Seconds 2, 6 and 7 are under 290.
    expect(overlay.over).toBe(`M30 ${laneY(geometry, 320)}L40 ${laneY(geometry, 330)}`);
    expect(overlay.under).toBe(
      `M20 ${laneY(geometry, 250)}h0M60 ${laneY(geometry, 280)}L70 ${laneY(geometry, 260)}`,
    );
  });

  it("ignores a broken target and a lane without data", () => {
    const broken = [
      { startSeconds: 5, endSeconds: 5, min: 1, max: 2 },
      { startSeconds: 0, endSeconds: 4, min: 300, max: 200 },
      { startSeconds: Number.NaN, endSeconds: 4, min: 1, max: 2 },
    ];
    expect(targetOverlay(geometry, values, 1, broken)).toStrictEqual({
      bands: [],
      over: "",
      under: "",
    });
    expect(targetOverlay(lane([null, null]), [null, null], 1, [target])).toStrictEqual({
      bands: [],
      over: "",
      under: "",
    });
  });

  it("clips a band outside the range of the lane to the lane", () => {
    const overlay = targetOverlay(geometry, values, 1, [
      { startSeconds: 0, endSeconds: 10, min: 900, max: 1000 },
    ]);
    expect(overlay.bands[0]?.y).toBe(0);
    expect(overlay.bands[0]?.height).toBe(1);
  });
});

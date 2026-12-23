import { describe, expect, it } from "@effect/vitest";
import type { RunStepResult } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import {
  clockText,
  dayText,
  fileSizeText,
  shortDayText,
  timeText,
  numberText,
  averagePace,
  paceSecPerKm,
  runPace,
  runTitle,
  signatureBars,
  signedText,
  structureText,
  startText,
} from "../src/app/format.ts";

describe("the view formats", () => {
  it("prints numbers, clocks and starts, and `-` for missing values", () => {
    expect(numberText(281.4)).toBe("281");
    expect(numberText(null)).toBe("-");
    expect(numberText(-0.04, 1)).toBe("0.0");
    expect(numberText(-0.05, 1)).toBe("-0.1");
    expect(numberText(-0.4)).toBe("0");
    expect(numberText(Number.NaN)).toBe("-");
    expect(clockText(3725)).toBe("1:02:05");
    expect(clockText(75)).toBe("1:15");
    expect(clockText(-1)).toBe("-");
    expect(startText(1_792_049_400_000)).toBe("2026-10-15 07:30");
    expect(startText(Number.NaN)).toBe("-");
    expect(dayText(1_792_049_400_000)).toBe("Thursday, 15 October 2026");
    expect(shortDayText(1_792_049_400_000)).toBe("15 Oct 2026");
    expect(timeText(1_792_049_400_000)).toBe("07:30");
    expect(dayText(Number.NaN)).toBe("-");
    expect(timeText(Number.POSITIVE_INFINITY)).toBe("-");
  });

  it("prints the size of a file in the unit that fits", () => {
    expect(
      Arr.map([0, 900, 312_400, 999_999, 8_449_000, 84_200_000, 1_042_000_000], fileSizeText),
    ).toStrictEqual(["0 B", "900 B", "312 KB", "1.0 MB", "8.4 MB", "84 MB", "1.0 GB"]);
  });

  it("derives pace from speed and leaves slow or missing samples empty", () => {
    expect(paceSecPerKm(4)).toBe(250);
    expect(paceSecPerKm(0.5)).toBeNull();
    expect(paceSecPerKm(0)).toBeNull();
    expect(paceSecPerKm(null)).toBeNull();
    expect(paceSecPerKm(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("derives the pace of a run from its distance and time, not from its speed samples", () => {
    // 2.5 km in 12:30 is 5:00 per km. The speed samples say 4 m/s, which is 4:10 per km.
    expect(runPace({ distanceM: 2500, durationSec: 750, averageSpeedMps: 4 })).toBe(300);
    expect(averagePace(0, 750, 4)).toBe(250);
    expect(averagePace(2500, 0, 4)).toBe(250);
    expect(averagePace(null, null, null)).toBeNull();
    // A runner who stands still has no pace.
    expect(averagePace(20, 600, 3)).toBeNull();
  });

  it("normalises a signature so the fastest pace and the highest heart rate reach 1", () => {
    const bars = signatureBars({
      paceSecPerKm: [300, 240, null, 270, 0],
      heartRateBpm: [140, 170, 155, Number.NaN, null],
    });
    expect(bars.pace).toStrictEqual([0.2, 1, null, 0.6000000000000001, null]);
    expect(bars.heartRate).toStrictEqual([0.2, 1, 0.6000000000000001, null, null]);
  });

  it("draws a full bar for a flat series and no bar for an empty one", () => {
    const bars = signatureBars({
      paceSecPerKm: Arr.makeBy(64, () => 300),
      heartRateBpm: Arr.makeBy(64, () => null),
    });
    expect(Arr.every(bars.pace, (value) => value === 1)).toBe(true);
    expect(Arr.every(bars.heartRate, (value) => value === null)).toBe(true);
  });
});

describe("the title of a run", () => {
  /** 07:30 UTC on Thursday 15 October 2026. */
  const morning = 1_792_049_400_000;
  const hour = 3_600_000;

  it("names a run file of the watch or the API by the part of the day and the family", () => {
    expect(runTitle({ filename: "run_0195b6e0.lvrr", family: "reps", startedAt: morning })).toBe(
      "Morning reps",
    );
    expect(
      runTitle({ filename: "run_demo_threshold_today.lvrr", family: "long", startedAt: morning }),
    ).toBe("Morning long run");
    expect(runTitle({ filename: "run_0195b6e0.lvrr", startedAt: morning + 6 * hour })).toBe(
      "Afternoon run",
    );
    expect(
      runTitle({ filename: "run_abc.lvrr", family: "steady_hard", startedAt: morning + 11 * hour }),
    ).toBe("Evening steady hard run");
    expect(
      runTitle({ filename: "run_abc.lvrr", family: "easy", startedAt: morning - 6 * hour }),
    ).toBe("Night easy run");
    expect(runTitle({ filename: "run_abc.lvrr", family: "test", startedAt: Number.NaN })).toBe(
      "Test run",
    );
  });

  it("names a FIT file with an id or a date as a machine name", () => {
    expect(runTitle({ filename: "8412339012.fit", startedAt: morning })).toBe("Morning run");
    expect(runTitle({ filename: "2026-10-15_07-30-00.fit", startedAt: morning })).toBe(
      "Morning run",
    );
    expect(
      runTitle({ filename: "0195b6e0-7c1a-7d2e-9f00-1a2b3c4d5e6f.fit", startedAt: morning }),
    ).toBe("Morning run");
    expect(runTitle({ filename: ".fit", startedAt: morning })).toBe("Morning run");
  });

  it("keeps a name that a person chose, without its extension", () => {
    expect(runTitle({ filename: "tempo.fit", startedAt: morning })).toBe("Tempo");
    expect(runTitle({ filename: "sunday_long-run.FIT", family: "long", startedAt: morning })).toBe(
      "Sunday long run",
    );
    expect(runTitle({ filename: "Track 5x1000.fit", startedAt: morning })).toBe("Track 5x1000");
    expect(runTitle({ filename: "Hill reps", startedAt: morning })).toBe("Hill reps");
  });

  it("prefers the title that a person gave the run", () => {
    expect(runTitle({ filename: "tempo.fit", title: "Canal tempo", startedAt: morning })).toBe(
      "Canal tempo",
    );
    expect(
      runTitle({
        filename: "run_abc.lvrr",
        family: "reps",
        title: "Track 8x400",
        startedAt: morning,
      }),
    ).toBe("Track 8x400");
    expect(runTitle({ filename: "tempo.fit", title: "  ", startedAt: morning })).toBe("Tempo");
  });
});

describe("the structure line of a workout", () => {
  /** A step of `kind` with a planned duration or distance. */
  const step = (
    kind: RunStepResult["kind"],
    planned: { readonly seconds?: number; readonly metres?: number },
    actualDurationSec = 60,
  ): RunStepResult => ({
    stepIndex: 0,
    name: kind,
    kind,
    startedAtSec: 0,
    endedAtSec: actualDurationSec,
    actualDurationSec,
    actualDistanceM: 0,
    averagePowerW: null,
    averageHeartRateBpm: null,
    averageSpeedMps: null,
    plannedDurationSec: planned.seconds ?? null,
    plannedDistanceM: planned.metres ?? null,
    plannedMinPowerW: null,
    plannedMaxPowerW: null,
    inTargetPct: null,
  });

  it("names the warm-up, the reps, the recovery and the cool-down", () => {
    const reps = Arr.makeBy(5, () => step("work", { seconds: 240 }));
    const easy = Arr.makeBy(4, () => step("recovery", { seconds: 120 }));
    expect(
      structureText([
        step("warmUp", { seconds: 720 }),
        ...Arr.flatMap(Arr.range(0, 4), (index) =>
          Arr.filter([reps[index], easy[index]], (item) => item !== undefined),
        ),
        step("coolDown", { seconds: 600 }),
      ]),
    ).toBe("12 min warm-up, 5 x 4 min, 2 min easy, 10 min cool-down");
  });

  it("reads distances, odd durations, mixed reps and open steps", () => {
    expect(
      structureText([
        step("warmUp", {}, 200),
        step("work", { metres: 1000 }),
        step("coolDown", {}, 600),
      ]),
    ).toBe("3:20 warm-up, 1 km, 10 min cool-down");
    expect(structureText([step("work", { metres: 400 }), step("work", { metres: 400 })])).toBe(
      "2 x 400 m",
    );
    expect(
      structureText([
        step("work", { seconds: 240 }),
        step("recovery", { seconds: 60 }),
        step("work", { seconds: 180 }),
        step("recovery", { seconds: 90 }),
      ]),
    ).toBe("2 reps");
    expect(structureText([])).toBeNull();
    expect(structureText([{ ...step("work", { metres: 400 }), isLap: true }])).toBeNull();
  });
});

describe("a signed whole number", () => {
  it("rounds before it signs, so a small negative change is 0 and never -0", () => {
    expect(signedText(-0.4)).toBe("0");
    expect(signedText(270 - 270.5)).toBe("0");
    expect(signedText(-0.6)).toBe("-1");
    expect(signedText(12.4)).toBe("+12");
    expect(signedText(0.6)).toBe("+1");
    expect(signedText(null)).toBe("-");
  });
});

describe("the title of a run with a word after run_", () => {
  /** 07:30 UTC on Thursday 15 October 2026. */
  const morning = 1_792_049_400_000;

  it("keeps a chosen name that starts with run_, and reads an ISO timestamp as a machine name", () => {
    expect(runTitle({ filename: "run_club.fit", startedAt: morning })).toBe("Run club");
    expect(runTitle({ filename: "run_easy.fit", startedAt: morning })).toBe("Run easy");
    expect(runTitle({ filename: "run_0195b6e0.fit", startedAt: morning })).toBe("Morning run");
    expect(runTitle({ filename: "2026-10-15T07:30:00Z.fit", startedAt: morning })).toBe(
      "Morning run",
    );
    expect(runTitle({ filename: "2026-10-15T07:30:00+02:00.fit", startedAt: morning })).toBe(
      "Morning run",
    );
  });
});

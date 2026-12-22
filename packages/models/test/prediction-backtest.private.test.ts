/**
 * The back-test on the private runs of the owner. `LEVERET_PRIVATE_RUNS_DIR`
 * names the folder. Without it, only the tests on made files run.
 *
 * The output holds counts, errors and shares, and no date and no identifier.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { PREDICTION_MODEL } from "../src/Prediction.ts";
import { backtest, type CpChoice } from "../src/PredictionHistory.ts";
import {
  type PrivateHistoryRun,
  type PrivateRunsError,
  readPrivateRuns,
  resampleToSeconds,
} from "./support/privateRuns.ts";

const PRIVATE_RUNS_DIR = "LEVERET_PRIVATE_RUNS_DIR";

type ChooseCp = (date: string, fittedCpWatts: number | null) => CpChoice | null;

const toChoice = (watts: number | null): CpChoice | null =>
  watts === null ? null : { watts, source: "fitted" };

/** The critical power that Stryd gave at the last run up to a day. */
const strydCpOf = (runs: ReadonlyArray<PrivateHistoryRun>): ChooseCp => {
  const byStart = Arr.filter(runs, (run) => run.strydCpWatts !== null).sort(
    (a, b) => a.startedAtMs - b.startedAtMs,
  );
  return (date) =>
    toChoice(
      Option.match(
        Arr.findLast(byStart, (run) => run.date <= date),
        { onNone: () => null, onSome: (run) => run.strydCpWatts },
      ),
    );
};

interface RaceResult {
  /** Above 0 the race was slower than its prediction. */
  readonly errorPct: number;
  readonly held: boolean;
  /** The 10 km power as a share of critical power that gives the actual time. */
  readonly tenKmShareOfCp: number;
}

interface CpReport {
  /** The races with a prediction. */
  readonly raceCount: number;
  readonly heldCount: number;
  readonly medianAbsErrorPct: number | null;
  readonly riegelMedianAbsErrorPct: number | null;
  readonly danielsMedianAbsErrorPct: number | null;
  readonly races: ReadonlyArray<RaceResult>;
}

interface PrivateReport {
  readonly runs: number;
  readonly runsWithoutNeededValues: number;
  readonly markedRaces: number;
  readonly withFittedCp: CpReport;
  readonly withStrydCp: CpReport;
}

const cpReport = (runs: ReadonlyArray<PrivateHistoryRun>, chooseCp: ChooseCp): CpReport => {
  const { rows, ...summary } = backtest({ runs, chooseCp }, PREDICTION_MODEL);
  const { tenKmShareOfCp } = PREDICTION_MODEL.calibration;
  return {
    ...summary,
    races: Arr.map(rows, ({ actualSeconds, errorPct, held, predictedSeconds }) => ({
      errorPct,
      held,
      tenKmShareOfCp: (tenKmShareOfCp * predictedSeconds) / actualSeconds,
    })),
  };
};

const reportOf = ({
  leftOut,
  runs,
}: {
  readonly runs: ReadonlyArray<PrivateHistoryRun>;
  readonly leftOut: number;
}): PrivateReport => ({
  runs: runs.length,
  runsWithoutNeededValues: leftOut,
  markedRaces: Arr.filter(runs, (run) => run.isRace).length,
  withFittedCp: cpReport(runs, (_date, watts) => toChoice(watts)),
  withStrydCp: cpReport(runs, strydCpOf(runs)),
});

const FIRST_START_MS = Date.parse("2026-01-01T23:30:00Z");

const startOf = (index: number): string =>
  DateTime.formatIso(DateTime.makeUnsafe(FIRST_START_MS + index * 2 * 86_400_000));

/**
 * 30 made runs of 1500 seconds at 4 m/s with a sample each 10 seconds. A hard
 * start gives a critical power of about 280 W, and the made Stryd value is
 * 5 % higher until run 20, which is a race. Run 29 has no distance.
 */
const madeFiles = () => {
  const times = Arr.makeBy(151, (index) => index * 10);
  const starts = Arr.makeBy(30, startOf);
  return {
    "stryd-runs.json": Arr.map(starts, (start, index) => ({
      type: index === 20 ? "race" : index === 3 ? null : "easy",
      started_at: start,
      time_zone: "Europe/Amsterdam",
      distance_m: index === 29 ? null : 6000,
      moving_s: 1500,
      elapsed_s: 1510,
      avg_power_w: 280,
      critical_power_w_at_time: index < 20 ? 294 : 400,
    })),
    "stryd-streams.json": Rec.fromEntries(
      Arr.map(starts, (start) => [
        start,
        {
          time_s: times,
          distance_m: Arr.map(times, (time) => time * 4),
          power_w: Arr.map(times, (time) => (time < 120 ? 405 : 280)),
          heart_rate: Arr.map(times, () => null),
        },
      ]),
    ),
  };
};

const encode = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

/** Writes made files, with `changes` in the place of some of them, and reads them. */
const readMade = Effect.fnUntraced(function* (changes: Readonly<Record<string, unknown>> = {}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* fs.makeTempDirectoryScoped();
  for (const [file, content] of Rec.toEntries({ ...madeFiles(), ...changes })) {
    yield* fs.writeFileString(path.join(folder, file), yield* encode(content));
  }
  return yield* readPrivateRuns(folder);
});

describe("the samples on a grid of 1 second", () => {
  it("follows straight lines between samples with another step", () => {
    expect(resampleToSeconds([0, 2, 5], [100, 200, 260], 5)).toEqual([
      100, 150, 200, 220, 240, 260,
    ]);
    expect(resampleToSeconds([0.5, 2.5], [10, 30], 3)).toEqual([null, 15, 25, null]);
  });

  it("has no value in a gap of more than 30 seconds", () => {
    const grid = resampleToSeconds([0, 30, 61, 62], [100, 130, 200, 210], 62);
    expect(grid[15]).toBe(115);
    expect(grid.slice(30, 33)).toEqual([130, null, null]);
    expect(grid.slice(60)).toEqual([null, 200, 210]);
  });

  it("passes over a sample without a time, without a value or out of order", () => {
    expect(resampleToSeconds([0, null, 1, 1, 2], [0, 9, null, 5, 10], 2)).toEqual([0, 5, 10]);
    expect(resampleToSeconds([0, 4, 3, 5], [0, 40, 99, 50], 5)).toEqual([0, 10, 20, 30, 40, 50]);
  });
});

describe("the private back-test on made files", () => {
  it.effect("reports one race with the fitted and with the Stryd critical power", () =>
    Effect.gen(function* () {
      const report = reportOf(yield* readMade());
      expect(report).toMatchObject({ runs: 29, runsWithoutNeededValues: 1, markedRaces: 1 });
      const [fitted] = report.withFittedCp.races;
      const [stryd] = report.withStrydCp.races;
      // 280 W gives 4 m/s and the race was at 4 m/s, so 6 km was at 280 W.
      // The table gives 6 km as 103.04 % of the 10 km power.
      expect(fitted?.tenKmShareOfCp).toBeCloseTo(1 / 1.0304, 2);
      expect(fitted?.held).toBe(true);
      expect(stryd?.tenKmShareOfCp).toBeCloseTo(280 / 294 / 1.0304, 6);
      expect(stryd?.errorPct).toBeCloseTo((1.0304 * (294 / 280) - 1) * 100, 6);
      expect(stryd?.held).toBe(false);
      expect(report.withFittedCp.riegelMedianAbsErrorPct).not.toBeNull();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("takes the day of a run from its time zone", () =>
    Effect.gen(function* () {
      const { runs } = yield* readMade();
      expect(runs[0]).toMatchObject({ date: "2026-01-02", durationSec: 1500, averageSpeedMps: 4 });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("names the file and the place of another form, and no value", () =>
    Effect.gen(function* () {
      const problemWith = (changes: Readonly<Record<string, unknown>>) =>
        readMade(changes).pipe(
          Effect.as(null),
          Effect.catchTag("@leveret/models/test/PrivateRunsError", Effect.succeed),
          Effect.map((error: PrivateRunsError | null) => `${error?.file}: ${error?.problem}`),
        );
      const [run] = madeFiles()["stryd-runs.json"];
      const inRuns = yield* problemWith({
        "stryd-runs.json": [{ ...run, distance_m: "[private-value]" }],
      });
      expect(inRuns).toContain("stryd-runs.json");
      expect(inRuns).toContain("distance_m");
      expect(inRuns).not.toContain("private-value");
      const inStreams = yield* problemWith({
        "stryd-streams.json": { [startOf(0)]: { time_s: [0], distance_m: [0], power_w: ["x"] } },
      });
      expect(inStreams).toContain("power_w");
      expect(inStreams).not.toContain("2026");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("the private back-test", () => {
  // `it.effect` keeps the console output in the test. `it.live` prints it.
  it.live("prints the report of the private runs", (context) =>
    Effect.gen(function* () {
      const folder = yield* Config.option(Config.String(PRIVATE_RUNS_DIR));
      if (Option.isNone(folder) || folder.value === "") {
        const reason = `${PRIVATE_RUNS_DIR} is not set, so the private back-test does not run.`;
        yield* Console.log(reason);
        return context.skip(reason);
      }
      const report = reportOf(yield* readPrivateRuns(folder.value));
      yield* Console.log(yield* encode(report));
      for (const { heldCount, raceCount } of [report.withFittedCp, report.withStrydCp]) {
        expect(raceCount).toBeLessThanOrEqual(report.markedRaces);
        expect(heldCount).toBeLessThanOrEqual(raceCount);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

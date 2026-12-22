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
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { formatEpochDayToIsoDate, parseIsoDateToEpochDay } from "../src/IsoDate.ts";
import { PREDICTION_MODEL, type PredictionModel, quantile } from "../src/Prediction.ts";
import {
  backtest,
  type BacktestReport,
  type CpChoice,
  type HistoryRun,
} from "../src/PredictionHistory.ts";
import { type PrivateRunsError, readPrivateRuns } from "./support/privateRuns.ts";

const PRIVATE_RUNS_DIR = "LEVERET_PRIVATE_RUNS_DIR";

const fitted = (_date: string, watts: number | null): CpChoice | null =>
  watts === null ? null : { watts, source: "fitted" };

/** The model with 10 km at critical power. Its time over the actual time is the share that the race held. */
const UNIT_MODEL: PredictionModel = {
  version: "unit",
  calibration: {
    tenKmShareOfCp: 1,
    publishedErrorShare: { toHalfMarathon: 0, aboveHalfMarathon: 0 },
  },
};

interface PrivateReport {
  readonly markedRaces: number;
  /** Without rows when the model has no calibration. */
  readonly model: Omit<BacktestReport, "rows">;
  /** The two references. They need no calibration. */
  readonly references: Pick<
    BacktestReport,
    "raceCount" | "riegelMedianAbsErrorPct" | "danielsMedianAbsErrorPct"
  >;
  /** For each race: the 10 km power as a share of critical power that gives its actual time. */
  readonly tenKmSharesOfCp: ReadonlyArray<number>;
  readonly medianTenKmShareOfCp: number | null;
}

const reportOf = (runs: ReadonlyArray<HistoryRun>): PrivateReport => {
  const { rows: _rows, ...model } = backtest({ runs, chooseCp: fitted }, PREDICTION_MODEL);
  const unit = backtest({ runs, chooseCp: fitted }, UNIT_MODEL);
  const shares = Arr.map(unit.rows, (row) => row.predictedSeconds / row.actualSeconds);
  return {
    markedRaces: Arr.filter(runs, (run) => run.isRace).length,
    model,
    references: {
      raceCount: unit.raceCount,
      riegelMedianAbsErrorPct: unit.riegelMedianAbsErrorPct,
      danielsMedianAbsErrorPct: unit.danielsMedianAbsErrorPct,
    },
    tenKmSharesOfCp: shares,
    medianTenKmShareOfCp: quantile(shares, 0.5),
  };
};

const FIRST_DAY = parseIsoDateToEpochDay("2026-01-01") ?? 0;

/** 30 made runs of 25 minutes: a hard start gives a critical power of about 280 W. Two are races. */
const madeFiles = () => {
  const seconds = Arr.range(0, 1499);
  const speed = 4;
  const ids = Arr.map(Arr.range(0, 29), (index) => `made-${index}`);
  return {
    "stryd-runs.json": Arr.map(ids, (id, index) => ({
      id,
      localDate: formatEpochDayToIsoDate(FIRST_DAY + index * 2),
      startedAt: (FIRST_DAY + index * 2) * 86_400_000,
      durationSec: 1500,
      distanceM: 1500 * speed,
      averagePowerW: 280,
      averageSpeedMps: speed,
    })),
    "stryd-streams.json": Rec.fromEntries(
      Arr.map(ids, (id) => [
        id,
        {
          elapsedSec: seconds,
          // The mean of the first t seconds is 280 + 15000 / t from 120 seconds on.
          powerW: Arr.map(seconds, (second) => (second < 120 ? 405 : 280)),
          distanceM: Arr.map(seconds, (second) => second * speed),
        },
      ]),
    ),
    "stryd-workouts.json": [
      { runId: "made-20", isRace: true },
      { runId: "made-25", isRace: true },
      { runId: "made-3" },
    ],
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

describe("the private back-test on made files", () => {
  it.effect("reports the references and the share of critical power of each race", () =>
    Effect.gen(function* () {
      const report = reportOf(yield* readMade());
      expect(report.markedRaces).toBe(2);
      expect(report.references.raceCount).toBe(2);
      expect(report.references.riegelMedianAbsErrorPct).not.toBeNull();
      // 280 W gives 4 m/s and the race was at 4 m/s, so 6 km was at the critical power itself.
      // The table gives 6 km as 103.04 % of the 10 km power, so 10 km is 1 / 1.0304.
      expect(report.medianTenKmShareOfCp).toBeCloseTo(1 / 1.0304, 2);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("names the file and the place of another form, and no value", () =>
    Effect.gen(function* () {
      const [run] = madeFiles()["stryd-runs.json"];
      const error: PrivateRunsError | null = yield* readMade({
        "stryd-runs.json": [{ ...run, distanceM: "[private-value]" }],
      }).pipe(
        Effect.as(null),
        Effect.catchTag("@leveret/models/test/PrivateRunsError", Effect.succeed),
      );
      expect(error?.file).toBe("stryd-runs.json");
      expect(error?.problem).toContain("distanceM");
      expect(error?.problem).not.toContain("private-value");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("the private back-test", () => {
  it.effect("prints the report of the private runs", (context) =>
    Effect.gen(function* () {
      const folder = yield* Config.option(Config.String(PRIVATE_RUNS_DIR));
      if (Option.isNone(folder) || folder.value === "") {
        const reason = `${PRIVATE_RUNS_DIR} is not set, so the private back-test does not run.`;
        yield* Console.log(reason);
        return context.skip(reason);
      }
      const report = reportOf(yield* readPrivateRuns(folder.value));
      yield* Console.log(yield* encode(report));
      expect(report.references.raceCount).toBeLessThanOrEqual(report.markedRaces);
      expect(report.model.heldCount).toBeLessThanOrEqual(report.model.raceCount);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

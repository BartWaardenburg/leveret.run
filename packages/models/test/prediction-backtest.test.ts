import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import { formatEpochDayToIsoDate, parseIsoDateToEpochDay } from "../src/IsoDate.ts";
import type { PredictionModel } from "../src/Prediction.ts";
import {
  backtest,
  type CpChoice,
  type HistoryRun,
  predictionHistory,
  type PredictionHistoryInput,
} from "../src/PredictionHistory.ts";

/** Made numbers. They test the arithmetic and say nothing about a runner. */
const MODEL: PredictionModel = {
  version: "made",
  calibration: {
    tenKmShareOfCp: 1,
    publishedErrorShare: { toHalfMarathon: 0.02, aboveHalfMarathon: 0.04 },
  },
};

const FIRST_DAY = parseIsoDateToEpochDay("2026-01-01") ?? 0;
const CP_WATTS = 280;
const SPEED_PER_WATT = 0.0145;

/** The 10 km time of the made runner: the table gives 100 % for 10 km. */
const TEN_KM_SECONDS = 10_000 / (SPEED_PER_WATT * CP_WATTS);

const dayOf = (index: number): string => formatEpochDayToIsoDate(FIRST_DAY + index);

/** A training run of an hour on day `index` with a power curve of the made runner. */
const trainingRun = (index: number, overrides: Partial<HistoryRun> = {}): HistoryRun => ({
  id: `run-${index}`,
  date: dayOf(index),
  startedAtMs: (FIRST_DAY + index) * 86_400_000 + 7 * 3_600_000,
  durationSec: 3600,
  distanceM: 12_789,
  averagePowerW: 245,
  averageSpeedMps: SPEED_PER_WATT * 245,
  isRace: false,
  powerCurve: Arr.map([120, 300, 600, 900], (durationSeconds) => ({
    durationSeconds,
    watts: CP_WATTS + 15_000 / durationSeconds,
  })),
  efforts: [],
  ...overrides,
});

/** A 10 km race that was slower than the prediction by a share. Its power curve is empty. */
const race = (index: number, slowerBy: number): HistoryRun =>
  trainingRun(index, {
    id: `race-${index}`,
    distanceM: 10_000,
    durationSec: TEN_KM_SECONDS * (1 + slowerBy),
    averagePowerW: CP_WATTS,
    averageSpeedMps: SPEED_PER_WATT * CP_WATTS,
    isRace: true,
    powerCurve: [],
  });

const fitted = (_date: string, watts: number | null): CpChoice | null =>
  watts === null ? null : { watts, source: "fitted" };

const training = Arr.makeBy(80, (week) => trainingRun(week * 2));

const historyOf = (overrides: Partial<PredictionHistoryInput>): PredictionHistoryInput => ({
  runs: training,
  distancesM: [10_000],
  stateDates: [],
  chooseCp: fitted,
  from: null,
  priorErrors: [],
  ...overrides,
});

describe("the back-test", () => {
  const slower = [0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.01];
  const races = Arr.map(slower, (share, index) => race(21 + index * 14, share));
  const report = backtest({ runs: [...training, ...races], chooseCp: fitted }, MODEL);

  it("finds the bias of a made history with 8 races", () => {
    expect(report.raceCount).toBe(8);
    expect(report.medianAbsErrorPct).toBeCloseTo(3, 6);
    expect(Arr.map(report.rows, (row) => row.date)).toEqual(Arr.map(races, (run) => run.date));
    expect(report.rows[0]).toMatchObject({ runId: "race-21", distanceM: 10_000 });
    expect(report.rows[0]?.errorPct).toBeCloseTo(3, 6);
  });

  it("holds a race only after the range learned the bias from 5 earlier races", () => {
    // The published 2 % does not hold 3 %. From race 6 on, the range goes to the bias of 3 %.
    expect(Arr.map(report.rows.slice(0, 5), (row) => row.held)).toEqual(Array(5).fill(false));
    const learned = report.rows.at(-1);
    expect(learned?.held).toBe(true);
    expect((learned?.highSeconds ?? 0) / TEN_KM_SECONDS).toBeCloseTo(1.03, 6);
    expect((learned?.lowSeconds ?? 0) / TEN_KM_SECONDS).toBeCloseTo(1, 6);
  });

  it("compares the two references on the same races", () => {
    const withEfforts = Arr.map(training, (run) => ({
      ...run,
      efforts: [{ distanceM: 5000, seconds: 1200 }],
    }));
    const compared = backtest({ runs: [...withEfforts, race(41, 0)], chooseCp: fitted }, MODEL);
    const riegel = 1200 * 2 ** 1.06;
    expect(compared.riegelMedianAbsErrorPct).toBeCloseTo(
      Math.abs(TEN_KM_SECONDS / riegel - 1) * 100,
      6,
    );
    expect(compared.danielsMedianAbsErrorPct).not.toBeNull();
    expect(report.riegelMedianAbsErrorPct).toBeNull();
  });

  it("gives an empty report without a race", () => {
    expect(backtest({ runs: training, chooseCp: fitted }, MODEL)).toEqual({
      raceCount: 0,
      heldCount: 0,
      medianAbsErrorPct: null,
      riegelMedianAbsErrorPct: null,
      danielsMedianAbsErrorPct: null,
      rows: [],
    });
  });
});

describe("the prediction of a race", () => {
  /** A race whose own power, speed and curve are far from those of the training. */
  const strongRace = (durationSec: number): HistoryRun =>
    trainingRun(41, {
      id: "race",
      distanceM: 10_000,
      durationSec,
      isRace: true,
      averagePowerW: 350,
      averageSpeedMps: 10_000 / durationSec,
      powerCurve: Arr.map([120, 300, 600, 900], (durationSeconds) => ({
        durationSeconds,
        watts: 350 + 20_000 / durationSeconds,
      })),
      efforts: [{ distanceM: 5000, seconds: durationSec / 2 }],
    });

  it("does not change with the time, the power or the curve of the race", () => {
    const [fast, slow] = Arr.map([1500, 3000], (seconds) =>
      predictionHistory(historyOf({ runs: [...training, strongRace(seconds)] }), MODEL).races.at(0),
    );
    expect(fast?.actualSeconds).toBe(1500);
    expect(slow?.actualSeconds).toBe(3000);
    expect(fast?.prediction).toEqual(slow?.prediction);
    expect(fast?.cp).toEqual({ watts: CP_WATTS, source: "fitted" });
    expect(fast?.prediction.seconds).toBeCloseTo(TEN_KM_SECONDS, 6);
  });

  it("uses no other run and no other race of the same day", () => {
    const morning = trainingRun(41, { id: "morning", startedAtMs: 1, averageSpeedMps: 9 });
    const other = { ...strongRace(1000), id: "other", startedAtMs: 2 };
    const alone = predictionHistory(historyOf({ runs: [...training, strongRace(2400)] }), MODEL);
    const busy = predictionHistory(
      historyOf({ runs: [...training, morning, other, strongRace(2400)] }),
      MODEL,
    );
    expect(Arr.filter(busy.races, (row) => row.runId === "race").at(0)?.prediction).toEqual(
      alone.races[0]?.prediction,
    );
  });

  it("counts the same days as a prediction on the morning of the race", () => {
    const raceDay = 100;
    const recent = Arr.map([50, 60, 70, 80], (index) =>
      trainingRun(index, { averageSpeedMps: 3 + index / 100 }),
    );
    const secondsWith = (index: number) => {
      const extra = trainingRun(index, { id: "extra", averageSpeedMps: 9 });
      const { points, races } = predictionHistory(
        historyOf({
          runs: [extra, ...recent, { ...strongRace(2400), date: dayOf(raceDay) }],
          stateDates: [dayOf(raceDay)],
        }),
        MODEL,
      );
      const morning = Arr.filter(points, (point) => point.run === null)[0];
      expect(races[0]?.prediction, `run ${raceDay - index} days before`).toEqual(
        morning?.prediction,
      );
      return races[0]?.prediction.seconds;
    };
    expect(secondsWith(raceDay - 90)).not.toBe(secondsWith(raceDay - 92));
    expect(secondsWith(raceDay - 91)).toBe(secondsWith(raceDay - 92));
  });

  it("uses no error of another race of the same day for its range", () => {
    const earlier = Arr.map([21, 35, 49, 63, 77], (day) => race(day, 0.02));
    const later = { ...race(91, 0.02), id: "later", startedAtMs: (FIRST_DAY + 92) * 86_400_000 };
    const rangeOf = (runs: ReadonlyArray<HistoryRun>) =>
      predictionHistory(historyOf({ runs: [...training, ...earlier, ...runs] }), MODEL).races.at(-1)
        ?.prediction;
    expect(rangeOf([later])?.rangeSource).toBe("own-races");
    expect(rangeOf([race(91, 0.3), later])).toEqual(rangeOf([later]));
  });

  it("uses the critical power of the day before the race", () => {
    const dates: Array<string> = [];
    predictionHistory(
      historyOf({
        runs: [...training.slice(0, 10), strongRace(2400)],
        distancesM: [],
        chooseCp: (date, watts) => {
          dates.push(date);
          return fitted(date, watts);
        },
      }),
      MODEL,
    );
    expect(dates).toContain(dayOf(40));
  });
});

describe("the points of a history", () => {
  it("does not change with the order of the runs", () => {
    const runs = [...training, race(41, 0.02), race(71, 0.01)];
    expect(predictionHistory(historyOf({ runs: Arr.reverse(runs) }), MODEL)).toEqual(
      predictionHistory(historyOf({ runs }), MODEL),
    );
  });

  it("puts two runs of one day in the order of their starts", () => {
    const morning = trainingRun(161, { id: "z-morning" });
    const evening = trainingRun(161, { id: "a-evening", startedAtMs: morning.startedAtMs + 1 });
    const { points } = predictionHistory(
      historyOf({ runs: [evening, morning, ...training] }),
      MODEL,
    );
    expect(Arr.map(points.slice(-2), (point) => point.run?.id)).toEqual(["z-morning", "a-evening"]);
  });

  it("gives the same later points from a day on as a full computation", () => {
    const runs = [
      ...training,
      ...Arr.map([21, 35, 49, 63, 77, 91], (day) => race(day, day / 1000)),
    ];
    const from = dayOf(70);
    const full = predictionHistory(historyOf({ runs, stateDates: [dayOf(71)] }), MODEL);
    const priorErrors = Arr.map(
      Arr.filter(full.races, (row) => row.date < from),
      (row) => ({
        date: row.date,
        error: Math.log(row.actualSeconds / row.prediction.seconds),
      }),
    );
    const part = predictionHistory(
      historyOf({ runs, stateDates: [dayOf(71)], from, priorErrors }),
      MODEL,
    );
    expect(part.points).toEqual(Arr.filter(full.points, (point) => point.date >= from));
    expect(part.races).toEqual(Arr.filter(full.races, (row) => row.date >= from));
    expect(part.current).toEqual(full.current);
  });

  it("puts the start of a day before the runs of that day", () => {
    const { points } = predictionHistory(historyOf({ stateDates: [dayOf(20), dayOf(20)] }), MODEL);
    const onDay = Arr.filter(points, (point) => point.date === dayOf(20));
    expect(Arr.map(onDay, (point) => point.run?.id ?? null)).toEqual([null, "run-20"]);
  });

  it("keeps the last fitted critical power when a later fit is refused", () => {
    const flat = trainingRun(300, { powerCurve: [] });
    const later = Arr.map([trainingRun(301), trainingRun(302)], (run) => ({
      ...run,
      powerCurve: [],
    }));
    const { current, points } = predictionHistory(
      historyOf({ runs: [...training, flat, ...later] }),
      MODEL,
    );
    expect(current).toEqual({ cp: { watts: CP_WATTS, source: "fitted" }, refusal: null });
    expect(points.at(-1)).toMatchObject({ run: { id: "run-302" }, cp: { watts: CP_WATTS } });
  });

  it("keeps the fit of an earlier day when the runs of the last day refuse theirs", () => {
    const bad = (id: string, watts: ReadonlyArray<number>) =>
      trainingRun(161, {
        id,
        powerCurve: Arr.map(watts, (value, index) => ({
          durationSeconds: [120, 300, 600, 900][index] ?? 0,
          watts: value,
        })),
      });
    const morning = { ...bad("a", [420, 340, 310, 305]), startedAtMs: 1 };
    const evening = { ...bad("b", [300, 300, 300, 900]), startedAtMs: 2 };
    const cpOf = (runs: ReadonlyArray<HistoryRun>) =>
      predictionHistory(historyOf({ runs: [...training, ...runs] }), MODEL).current.cp?.watts;
    expect(cpOf([morning])).not.toBe(CP_WATTS);
    expect(cpOf([morning, evening])).toBe(CP_WATTS);
  });

  it("gives the reason of a refusal and the critical power for the last day", () => {
    expect(predictionHistory(historyOf({ runs: [] }), MODEL).current).toEqual({
      cp: null,
      refusal: "no-cp",
    });
    expect(predictionHistory(historyOf({ runs: training.slice(0, 2) }), MODEL).current).toEqual({
      cp: { watts: CP_WATTS, source: "fitted" },
      refusal: "too-few-runs",
    });
    expect(predictionHistory(historyOf({})).current.refusal).toBeNull();
  });

  it("leaves out a run without a calendar day", () => {
    const odd = trainingRun(5, { id: "odd", date: "2026-13-01" });
    expect(predictionHistory(historyOf({ runs: [...training, odd] }), MODEL)).toEqual(
      predictionHistory(historyOf({}), MODEL),
    );
  });
});

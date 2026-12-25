import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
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

describe("the prediction history of a mixed history", () => {
  const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

  const spreadRun = (index: number, withPower: boolean): HistoryRun => {
    const day = Math.floor((index * 40) / 60);
    return trainingRun(day, {
      id: `mix-${index}`,
      startedAtMs: (FIRST_DAY + day) * 86_400_000 + (7 + (index % 2) * 10) * 3_600_000,
      ...(withPower ? {} : { powerCurve: [] }),
    });
  };

  const mixedRuns: ReadonlyArray<HistoryRun> = [
    ...Arr.makeBy(60, (index) => trainingRun(index, index < 30 ? { powerCurve: [] } : {})),
    race(40, 0.02),
    race(55, 0.03),
  ];

  it.effect("matches the snapshot for 60 runs on 40 days with power curves", () =>
    Effect.gen(function* () {
      const runs = Arr.makeBy(60, (index) => spreadRun(index, true));
      const encoded = yield* toJson(predictionHistory(historyOf({ runs }), MODEL));
      expect(encoded).toMatchInlineSnapshot(
        `"{"points":[{"date":"2026-01-02","run":{"id":"mix-2","startedAtMs":1767337200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-03","run":{"id":"mix-4","startedAtMs":1767423600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-03","run":{"id":"mix-3","startedAtMs":1767459600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-04","run":{"id":"mix-5","startedAtMs":1767546000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-05","run":{"id":"mix-6","startedAtMs":1767596400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-05","run":{"id":"mix-7","startedAtMs":1767632400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-06","run":{"id":"mix-8","startedAtMs":1767682800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-07","run":{"id":"mix-10","startedAtMs":1767769200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-07","run":{"id":"mix-9","startedAtMs":1767805200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-08","run":{"id":"mix-11","startedAtMs":1767891600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-09","run":{"id":"mix-12","startedAtMs":1767942000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-09","run":{"id":"mix-13","startedAtMs":1767978000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-10","run":{"id":"mix-14","startedAtMs":1768028400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-11","run":{"id":"mix-16","startedAtMs":1768114800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-11","run":{"id":"mix-15","startedAtMs":1768150800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-12","run":{"id":"mix-17","startedAtMs":1768237200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-13","run":{"id":"mix-18","startedAtMs":1768287600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-13","run":{"id":"mix-19","startedAtMs":1768323600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-14","run":{"id":"mix-20","startedAtMs":1768374000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-15","run":{"id":"mix-22","startedAtMs":1768460400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-15","run":{"id":"mix-21","startedAtMs":1768496400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-16","run":{"id":"mix-23","startedAtMs":1768582800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-17","run":{"id":"mix-24","startedAtMs":1768633200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-17","run":{"id":"mix-25","startedAtMs":1768669200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-18","run":{"id":"mix-26","startedAtMs":1768719600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-19","run":{"id":"mix-28","startedAtMs":1768806000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-19","run":{"id":"mix-27","startedAtMs":1768842000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-20","run":{"id":"mix-29","startedAtMs":1768928400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-21","run":{"id":"mix-30","startedAtMs":1768978800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-21","run":{"id":"mix-31","startedAtMs":1769014800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-22","run":{"id":"mix-32","startedAtMs":1769065200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-23","run":{"id":"mix-34","startedAtMs":1769151600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-23","run":{"id":"mix-33","startedAtMs":1769187600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-24","run":{"id":"mix-35","startedAtMs":1769274000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-25","run":{"id":"mix-36","startedAtMs":1769324400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-25","run":{"id":"mix-37","startedAtMs":1769360400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-26","run":{"id":"mix-38","startedAtMs":1769410800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-27","run":{"id":"mix-40","startedAtMs":1769497200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-27","run":{"id":"mix-39","startedAtMs":1769533200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-28","run":{"id":"mix-41","startedAtMs":1769619600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-29","run":{"id":"mix-42","startedAtMs":1769670000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-29","run":{"id":"mix-43","startedAtMs":1769706000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-30","run":{"id":"mix-44","startedAtMs":1769756400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-31","run":{"id":"mix-46","startedAtMs":1769842800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-01-31","run":{"id":"mix-45","startedAtMs":1769878800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-01","run":{"id":"mix-47","startedAtMs":1769965200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-02","run":{"id":"mix-48","startedAtMs":1770015600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-02","run":{"id":"mix-49","startedAtMs":1770051600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-03","run":{"id":"mix-50","startedAtMs":1770102000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-04","run":{"id":"mix-52","startedAtMs":1770188400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-04","run":{"id":"mix-51","startedAtMs":1770224400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-05","run":{"id":"mix-53","startedAtMs":1770310800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-06","run":{"id":"mix-54","startedAtMs":1770361200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-06","run":{"id":"mix-55","startedAtMs":1770397200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-07","run":{"id":"mix-56","startedAtMs":1770447600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-08","run":{"id":"mix-58","startedAtMs":1770534000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-08","run":{"id":"mix-57","startedAtMs":1770570000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-09","run":{"id":"mix-59","startedAtMs":1770656400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}}],"races":[],"current":{"cp":{"watts":280,"source":"fitted"},"refusal":null}}"`,
      );
    }),
  );

  it.effect("matches the snapshot for 60 runs on 40 days without power curves", () =>
    Effect.gen(function* () {
      const runs = Arr.makeBy(60, (index) => spreadRun(index, false));
      const encoded = yield* toJson(predictionHistory(historyOf({ runs }), MODEL));
      expect(encoded).toMatchInlineSnapshot(
        `"{"points":[],"races":[],"current":{"cp":null,"refusal":"no-cp"}}"`,
      );
    }),
  );

  it.effect("matches the snapshot for 30 runs without power, 30 with power, and 2 races", () =>
    Effect.gen(function* () {
      const encoded = yield* toJson(predictionHistory(historyOf({ runs: mixedRuns }), MODEL));
      expect(encoded).toMatchInlineSnapshot(
        `"{"points":[{"date":"2026-01-31","run":{"id":"run-30","startedAtMs":1769842800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-01","run":{"id":"run-31","startedAtMs":1769929200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-02","run":{"id":"run-32","startedAtMs":1770015600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-03","run":{"id":"run-33","startedAtMs":1770102000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-04","run":{"id":"run-34","startedAtMs":1770188400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-05","run":{"id":"run-35","startedAtMs":1770274800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-06","run":{"id":"run-36","startedAtMs":1770361200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-07","run":{"id":"run-37","startedAtMs":1770447600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-08","run":{"id":"run-38","startedAtMs":1770534000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-09","run":{"id":"run-39","startedAtMs":1770620400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-10","run":{"id":"race-40","startedAtMs":1770706800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-10","run":{"id":"run-40","startedAtMs":1770706800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-11","run":{"id":"run-41","startedAtMs":1770793200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-12","run":{"id":"run-42","startedAtMs":1770879600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-13","run":{"id":"run-43","startedAtMs":1770966000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-14","run":{"id":"run-44","startedAtMs":1771052400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-15","run":{"id":"run-45","startedAtMs":1771138800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-16","run":{"id":"run-46","startedAtMs":1771225200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-17","run":{"id":"run-47","startedAtMs":1771311600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-18","run":{"id":"run-48","startedAtMs":1771398000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-19","run":{"id":"run-49","startedAtMs":1771484400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-20","run":{"id":"run-50","startedAtMs":1771570800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-21","run":{"id":"run-51","startedAtMs":1771657200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-22","run":{"id":"run-52","startedAtMs":1771743600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-23","run":{"id":"run-53","startedAtMs":1771830000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-24","run":{"id":"run-54","startedAtMs":1771916400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-25","run":{"id":"race-55","startedAtMs":1772002800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-25","run":{"id":"run-55","startedAtMs":1772002800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-26","run":{"id":"run-56","startedAtMs":1772089200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-27","run":{"id":"run-57","startedAtMs":1772175600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-28","run":{"id":"run-58","startedAtMs":1772262000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-03-01","run":{"id":"run-59","startedAtMs":1772348400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}}],"races":[{"date":"2026-02-10","runId":"race-40","distanceM":10000,"actualSeconds":2512.31527093596,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-25","runId":"race-55","distanceM":10000,"actualSeconds":2536.9458128078813,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}}],"current":{"cp":{"watts":280,"source":"fitted"},"refusal":null}}"`,
      );
    }),
  );

  it.effect("matches the snapshot for the mixed history with from and stateDates", () =>
    Effect.gen(function* () {
      const encoded = yield* toJson(
        predictionHistory(
          historyOf({
            runs: mixedRuns,
            from: dayOf(45),
            stateDates: [dayOf(45), dayOf(48), dayOf(55)],
          }),
          MODEL,
        ),
      );
      expect(encoded).toMatchInlineSnapshot(
        `"{"points":[{"date":"2026-02-15","run":null,"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-15","run":{"id":"run-45","startedAtMs":1771138800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-16","run":{"id":"run-46","startedAtMs":1771225200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-17","run":{"id":"run-47","startedAtMs":1771311600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-18","run":null,"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-18","run":{"id":"run-48","startedAtMs":1771398000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-19","run":{"id":"run-49","startedAtMs":1771484400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-20","run":{"id":"run-50","startedAtMs":1771570800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-21","run":{"id":"run-51","startedAtMs":1771657200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-22","run":{"id":"run-52","startedAtMs":1771743600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-23","run":{"id":"run-53","startedAtMs":1771830000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-24","run":{"id":"run-54","startedAtMs":1771916400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-25","run":null,"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-25","run":{"id":"race-55","startedAtMs":1772002800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-25","run":{"id":"run-55","startedAtMs":1772002800000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-26","run":{"id":"run-56","startedAtMs":1772089200000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-27","run":{"id":"run-57","startedAtMs":1772175600000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-02-28","run":{"id":"run-58","startedAtMs":1772262000000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}},{"date":"2026-03-01","run":{"id":"run-59","startedAtMs":1772348400000},"distanceM":10000,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}}],"races":[{"date":"2026-02-25","runId":"race-55","distanceM":10000,"actualSeconds":2536.9458128078813,"cp":{"watts":280,"source":"fitted"},"prediction":{"status":"predicted","seconds":2463.0541871921178,"powerWatts":280,"speedPerWatt":0.0145,"lowSeconds":2413.7931034482754,"highSeconds":2512.31527093596,"rangeSource":"published","riegelSeconds":null,"danielsSeconds":null}}],"current":{"cp":{"watts":280,"source":"fitted"},"refusal":null}}"`,
      );
    }),
  );

  it("reads 2000 runs without power in a short time", () => {
    const runs = Arr.makeBy(2000, (index) => trainingRun(index, { powerCurve: [] }));
    const before = process.cpuUsage();
    const result = predictionHistory(historyOf({ runs }), MODEL);
    const delta = process.cpuUsage(before);
    const cpuMs = (delta.user + delta.system) / 1000;
    expect(result.current).toEqual({ cp: null, refusal: "no-cp" });
    expect(cpuMs).toBeLessThan(1_000);
  });
});

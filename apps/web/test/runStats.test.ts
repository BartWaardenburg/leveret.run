import { describe, expect, it } from "@effect/vitest";
import type { RunSummary } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import {
  BEST_DURATIONS,
  bestEfforts,
  type CpSource,
  cpProvenance,
  criticalPowerFit,
  effortEligibility,
  groupByWeek,
  hoursText,
  matchesFilter,
  personalBest,
  powerAt,
  runLoads,
} from "../src/app/runStats.ts";
import { seasonRoutes, seasonRuns } from "./seasonFake.ts";

/** 2027-01-01 08:00 UTC, a Friday in ISO week 53 of 2026. */
const NEW_YEAR = 1_798_790_400_000;

const runById = (id: string): RunSummary => {
  const run = Arr.findFirst(seasonRuns, (candidate) => candidate.id === id);
  if (run._tag === "None") {
    return expect.unreachable(`no run ${id} in the season`);
  }
  return run.value;
};

const ids = (runs: ReadonlyArray<RunSummary>): ReadonlyArray<string> =>
  Arr.map(runs, (run) => run.id);

describe("the weeks of the runs list", () => {
  it("groups the runs by ISO week from Monday, newest week first", () => {
    const weeks = groupByWeek(Arr.reverse(seasonRuns));
    expect(Arr.map(weeks, (week) => [week.name, week.range, ids(week.runs)])).toStrictEqual([
      ["Week 51", "14 to 20 Dec", ["run_s01", "run_s02"]],
      ["Week 50", "7 to 13 Dec", ["run_s03", "run_s04", "run_s05", "run_s06", "run_s07"]],
      ["Week 49", "30 Nov to 6 Dec", ["run_s08", "run_s09", "run_s10", "run_s11"]],
    ]);
  });

  it("names the week across the new year by the year of its Thursday", () => {
    const run = { ...runById("run_s01"), id: "run_ny", startedAt: NEW_YEAR };
    const [week] = groupByWeek([run]);
    expect(week?.name).toBe("Week 53");
    expect(week?.range).toBe("28 Dec to 3 Jan");
  });

  it("prints a week total in hours and minutes", () => {
    expect(hoursText(7560)).toBe("2h 06m");
    expect(hoursText(2880)).toBe("48m");
    expect(hoursText(-5)).toBe("0m");
  });
});

describe("the load of each run", () => {
  it("gives a run alone on its day the load of the day", () => {
    const loads = runLoads(seasonRuns, seasonRoutes["/fitness"].body.series);
    expect(loads.get("run_s04")).toBeGreaterThan(0);
  });

  it("splits a day with two runs by duration times power squared", () => {
    const first = runById("run_s01");
    const second = { ...first, id: "run_pm", startedAt: first.startedAt + 3_600_000 };
    const date = "2026-12-16";
    const loads = runLoads(
      [first, second],
      [{ date, load: 90, fitness: 50, fatigue: 50, form: 0 }],
    );
    expect(loads.get(first.id)).toBe(45);
    expect(loads.get(second.id)).toBe(45);
    const harder = { ...second, averagePowerW: (first.averagePowerW ?? 0) * 2 };
    const split = runLoads(
      [first, harder],
      [{ date, load: 100, fitness: 50, fatigue: 50, form: 0 }],
    );
    expect(split.get(first.id)).toBe(20);
    expect(split.get(harder.id)).toBe(80);
  });

  it("gives no load to a run on a day outside the report", () => {
    expect(runLoads(seasonRuns, []).get("run_s01")).toBeNull();
  });
});

describe("the best efforts of the loaded runs", () => {
  it("reads a best from the shortest longer point of the curve within 10 %", () => {
    const curve = [
      { durationSec: 600, watts: 330 },
      { durationSec: 780, watts: 320 },
    ];
    expect(powerAt(curve, 720)).toBe(320);
    expect(powerAt(curve, 600)).toBe(330);
    expect(powerAt(curve, 1200)).toBeNull();
  });

  it("finds the best of the season at each standard duration", () => {
    const bests = bestEfforts(seasonRuns);
    expect(Arr.map(bests, (best) => best.name)).toStrictEqual(
      Arr.map(BEST_DURATIONS, (duration) => duration.name),
    );
    expect(Arr.map(bests, (best) => [best.watts, best.run?.id ?? null])).toStrictEqual([
      [600, "run_s10"],
      [400, "run_s10"],
      [360, "run_s10"],
      [325, "run_s10"],
      [315, "run_s10"],
      [250, "run_s04"],
    ]);
  });

  it("names the longest best that a run holds", () => {
    const bests = bestEfforts(seasonRuns);
    expect(personalBest(runById("run_s10"), bests)?.name).toBe("20 min");
    expect(personalBest(runById("run_s04"), bests)?.name).toBe("60 min");
    expect(personalBest(runById("run_s02"), bests)).toBeNull();
  });
});

describe("the filter of the runs list", () => {
  const bests = bestEfforts(seasonRuns);
  const filtered = (query: string, family: RunSummary["family"] | "all", bestsOnly: boolean) =>
    ids(
      Arr.filter(seasonRuns, (run) =>
        matchesFilter(run, { query, family: family ?? "all", bestsOnly }, bests),
      ),
    );

  it("passes every run with an empty filter", () => {
    expect(filtered("  ", "all", false)).toStrictEqual(ids(seasonRuns));
  });

  it("keeps the runs of one family", () => {
    expect(filtered("", "reps", false)).toStrictEqual(["run_s01", "run_s07"]);
  });

  it("matches each word of the search in any case", () => {
    expect(filtered("LONG", "all", false)).toStrictEqual(["run_s04", "run_s09"]);
    expect(filtered("dec easy 15", "all", false)).toStrictEqual(["run_s02"]);
    expect(filtered("tempo", "all", false)).toStrictEqual([]);
  });

  it("keeps the runs that hold a best with PR only", () => {
    expect(filtered("", "all", true)).toStrictEqual(["run_s04", "run_s10"]);
    expect(filtered("", "easy", true)).toStrictEqual([]);
  });
});

describe("the provenance of critical power", () => {
  const rows = cpProvenance(seasonRoutes["/fitness"].body.cpHistory, seasonRuns);

  it("lists the history newest first with the change against the CP before", () => {
    expect(Arr.map(rows, (row) => row.entry.runId)).toStrictEqual(ids(seasonRuns));
    expect(Arr.map(rows, (row) => row.change)).toStrictEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 5, null]);
  });

  it("marks a test run and keeps its 3, 12 and 20 minute efforts", () => {
    const test = rows[9];
    const source: CpSource | undefined = test?.source;
    expect(source).toBe("test");
    expect(test?.efforts).toStrictEqual([
      { seconds: 180, watts: 400 },
      { seconds: 720, watts: 325 },
      { seconds: 1200, watts: 315 },
    ]);
    expect(rows[0]?.source).toBe("auto");
  });

  it("checks the efforts of the fit in the 90 days up to a day", () => {
    const newest = runById("run_s01").startedAt;
    expect(Arr.map(effortEligibility(seasonRuns, newest), (check) => check.ok)).toStrictEqual([
      true,
      true,
      true,
    ]);
    const before = runById("run_s11").startedAt - 1;
    expect(Arr.map(effortEligibility(seasonRuns, before), (check) => check.ok)).toStrictEqual([
      false,
      false,
      false,
    ]);
  });

  it("fits CP and W′ from the power curves of the season", () => {
    expect(criticalPowerFit(seasonRuns)).toStrictEqual({ cpWatts: 300, wPrimeKj: 18 });
    expect(criticalPowerFit([])).toBeNull();
  });
});

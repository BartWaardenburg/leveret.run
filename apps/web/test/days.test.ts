import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import { dayIn, newestRun, runClock, runDay } from "../src/app/days.ts";
import { rowDayText, runTitle, timeText } from "../src/app/format.ts";
import { groupByWeek, relativeWeekName } from "../src/app/runStats.ts";
import { seasonRuns } from "./seasonFake.ts";

/** Monday 14 December 2026 at 00:30 in Amsterdam, which is Sunday 23:30 in UTC. */
const MONDAY_NIGHT = Date.UTC(2026, 11, 13, 23, 30);

const [template] = seasonRuns;

describe("the day of a run", () => {
  it("is the local date of the run and not the UTC day", () => {
    expect(runDay({ startedAt: MONDAY_NIGHT, localDate: "2026-12-14" })).toBe("2026-12-14");
  });

  it("is the UTC day for a run without a local date, and null without a date", () => {
    expect(runDay({ startedAt: MONDAY_NIGHT })).toBe("2026-12-13");
    expect(runDay({ startedAt: Number.NaN })).toBeNull();
  });

  it("prints the start on the wall clock of the run", () => {
    const clock = runClock({
      startedAt: MONDAY_NIGHT,
      localDate: "2026-12-14",
      timeZone: "Europe/Amsterdam",
    });
    expect(`${rowDayText(clock)} ${timeText(clock)}`).toBe("Mon 14 Dec 00:30");
  });

  it("keeps the local date when the time zone is unknown or absent", () => {
    const run = { startedAt: MONDAY_NIGHT, localDate: "2026-12-14" };
    expect(rowDayText(runClock(run))).toBe("Mon 14 Dec");
    expect(rowDayText(runClock({ ...run, timeZone: "Mars/Olympus" }))).toBe("Mon 14 Dec");
    expect(runClock({ startedAt: MONDAY_NIGHT })).toBe(MONDAY_NIGHT);
  });

  it("names the part of the day from the wall clock of the run", () => {
    const title = runTitle({
      filename: "run_0195b6e0.lvrr",
      startedAt: Date.UTC(2026, 11, 14, 22, 30),
      localDate: "2026-12-15",
      timeZone: "Asia/Tokyo",
    });
    expect(title).toBe("Morning run");
  });
});

describe("the day of a moment", () => {
  it("follows the time zone", () => {
    expect(dayIn(MONDAY_NIGHT, "Europe/Amsterdam")).toBe("2026-12-14");
    expect(dayIn(MONDAY_NIGHT, "America/New_York")).toBe("2026-12-13");
    expect(dayIn(Number.NaN, "UTC")).toBeNull();
  });
});

describe("the newest run", () => {
  it("is the run with the latest start, or null without runs", () => {
    expect(newestRun([{ startedAt: 1 }, { startedAt: 3 }, { startedAt: 2 }])).toStrictEqual({
      startedAt: 3,
    });
    expect(newestRun([])).toBeNull();
  });
});

describe("the week of a run", () => {
  it("puts a run in the week of its local date", () => {
    if (template === undefined) {
      return expect.unreachable("the season has no run");
    }
    const monday = {
      ...template,
      id: "run_monday",
      startedAt: MONDAY_NIGHT,
      localDate: "2026-12-14",
      timeZone: "Europe/Amsterdam",
    };
    const sunday = { ...monday, id: "run_sunday", localDate: "2026-12-13", timeZone: "UTC" };
    const weeks = groupByWeek([sunday, monday]);
    expect(
      Arr.map(weeks, (week) => [week.range, Arr.map(week.runs, (run) => run.id)]),
    ).toStrictEqual([
      ["14 to 20 Dec", ["run_monday"]],
      ["7 to 13 Dec", ["run_sunday"]],
    ]);
  });

  it("names this week from the time zone of the settings", () => {
    const week = {
      key: String(Date.UTC(2026, 11, 14) / 86_400_000),
      name: "Week 51",
      range: "",
      runs: [],
    };
    expect(relativeWeekName(week, MONDAY_NIGHT, "Europe/Amsterdam")).toBe("This week");
    expect(relativeWeekName(week, MONDAY_NIGHT, "UTC")).toBe("Week 51");
  });
});

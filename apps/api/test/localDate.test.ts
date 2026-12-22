import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import {
  addDays,
  daysBetween,
  isCalendarDate,
  isTimeZone,
  localDateOf,
} from "../src/time/localDate.ts";
import { getRecords, getSettings, updateSettings } from "../src/userStore/entities.ts";
import {
  deleteRun,
  getFitnessReport,
  getRun,
  listRuns,
  recordRun,
  recordWatchRecording,
} from "../src/userStore/store.ts";
import { runInput } from "./support/runs.ts";
import { openMemoryStore } from "./support/userStore.ts";

const day = (iso: string, zone: string): string => localDateOf(Date.parse(iso), zone);

describe("the local date", () => {
  it("gives a run at 00:30 in Amsterdam the Monday and not the Sunday", () => {
    expect(day("2026-12-20T23:30:00Z", "Europe/Amsterdam")).toBe("2026-12-21");
    expect(day("2026-12-20T23:30:00Z", "UTC")).toBe("2026-12-20");
  });

  it("changes the day at the local midnight to the millisecond", () => {
    expect(day("2026-12-21T22:59:59.999Z", "Europe/Amsterdam")).toBe("2026-12-21");
    expect(day("2026-12-21T23:00:00.000Z", "Europe/Amsterdam")).toBe("2026-12-22");
  });

  it("follows the offset of the moment on both changes of summer time", () => {
    // Summer time starts on 2026-03-29 and ends on 2026-10-25.
    expect(day("2026-03-28T22:59:59Z", "Europe/Amsterdam")).toBe("2026-03-28");
    expect(day("2026-03-28T23:00:00Z", "Europe/Amsterdam")).toBe("2026-03-29");
    expect(day("2026-03-29T21:59:59Z", "Europe/Amsterdam")).toBe("2026-03-29");
    expect(day("2026-03-29T22:00:00Z", "Europe/Amsterdam")).toBe("2026-03-30");
    expect(day("2026-10-24T22:00:00Z", "Europe/Amsterdam")).toBe("2026-10-25");
    expect(day("2026-10-25T22:59:59Z", "Europe/Amsterdam")).toBe("2026-10-25");
    expect(day("2026-10-25T23:00:00Z", "Europe/Amsterdam")).toBe("2026-10-26");
  });

  it("covers zones east of UTC plus 12 and west of UTC", () => {
    expect(day("2026-12-21T10:30:00Z", "Pacific/Kiritimati")).toBe("2026-12-22");
    expect(day("2026-12-21T09:59:59Z", "Pacific/Kiritimati")).toBe("2026-12-21");
    expect(day("2026-12-21T10:30:00Z", "Pacific/Pago_Pago")).toBe("2026-12-20");
  });

  it("knows the names of the runtime and counts another name as UTC", () => {
    expect(isTimeZone("Europe/Amsterdam")).toBe(true);
    expect(isTimeZone("Mars/Olympus")).toBe(false);
    expect(isTimeZone("")).toBe(false);
    expect(day("2026-12-20T23:30:00Z", "Mars/Olympus")).toBe("2026-12-20");
  });

  it("checks and moves calendar days", () => {
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2026-02-29")).toBe(false);
    expect(isCalendarDate("2026-13-01")).toBe(false);
    expect(addDays("2026-12-28", 6)).toBe("2027-01-03");
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(daysBetween("2026-01-01", "2027-02-05")).toBe(400);
  });
});

const MONDAY_0030 = "2026-12-20T23:30:00.000Z";

describe("the local date of a stored run", () => {
  it.effect("puts a run at 00:30 on the Monday with the zone of the client", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordWatchRecording(
        sql,
        runInput("watch", MONDAY_0030, { timeZone: "Europe/Amsterdam" }),
      );
      expect(yield* getRun(sql, "watch")).toMatchObject({
        localDate: "2026-12-21",
        timeZone: "Europe/Amsterdam",
      });
      const report = yield* getFitnessReport(sql);
      expect(Arr.map(report.series, (point) => point.date)).toEqual(["2026-12-21"]);
      expect(report.cpHistory[0]?.date).toBe("2026-12-21");
      const records = yield* getRecords(sql, Date.parse("2026-12-21T12:00:00Z"));
      const dates = Arr.flatMap(records.distances, (entry) =>
        Arr.map(entry.allTime, (record) => record.date),
      );
      expect(dates).toEqual(["2026-12-21"]);
    }).pipe(Effect.scoped),
  );

  it.effect("takes the zone of the settings when the client sends none or an unknown one", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* updateSettings(sql, { timeZone: "Europe/Amsterdam" });
      yield* recordRun(sql, runInput("none", MONDAY_0030));
      yield* recordRun(
        sql,
        runInput("unknown", "2026-12-21T23:30:00.000Z", { timeZone: "Mars/Olympus" }),
      );
      expect(Arr.map(yield* listRuns(sql), (run) => run.localDate)).toEqual([
        "2026-12-22",
        "2026-12-21",
      ]);
      const report = yield* getFitnessReport(sql);
      expect(Arr.map(report.series, (point) => point.date)).toEqual(["2026-12-21", "2026-12-22"]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the stored day when the runner changes the zone later", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* updateSettings(sql, { timeZone: "Europe/Amsterdam" });
      yield* recordRun(sql, runInput("home", MONDAY_0030));
      const before = yield* getRun(sql, "home");
      yield* updateSettings(sql, { timeZone: "America/New_York" });
      expect(yield* getRun(sql, "home")).toEqual(before);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "fills the runs from before migration 10 one time with the first zone and moves their load",
    () =>
      Effect.gen(function* () {
        const sql = yield* openMemoryStore;
        yield* recordRun(sql, runInput("late", MONDAY_0030));
        yield* recordRun(sql, runInput("noon", "2026-12-18T11:00:00.000Z"));
        yield* recordRun(
          sql,
          runInput("travel", "2026-12-16T23:30:00.000Z", { timeZone: "America/New_York" }),
        );
        yield* sql.exec("UPDATE runs SET time_zone = NULL, local_date = NULL WHERE id <> 'travel'");
        const travel = yield* getRun(sql, "travel");
        expect((yield* getRun(sql, "late"))?.localDate).toBe("2026-12-20");

        yield* updateSettings(sql, { distanceUnit: "mi" });
        expect((yield* getRun(sql, "late"))?.localDate).toBe("2026-12-20");

        yield* updateSettings(sql, { timeZone: "Europe/Amsterdam" });
        expect(yield* getRun(sql, "late")).toMatchObject({
          localDate: "2026-12-21",
          timeZone: "Europe/Amsterdam",
        });
        expect((yield* getRun(sql, "noon"))?.localDate).toBe("2026-12-18");
        expect(yield* getRun(sql, "travel")).toEqual(travel);
        const report = yield* getFitnessReport(sql);
        const loaded = Arr.filter(report.series, (point) => point.load > 0);
        expect(Arr.map(loaded, (point) => point.date)).toEqual([
          "2026-12-16",
          "2026-12-18",
          "2026-12-21",
        ]);
        expect(Arr.map(report.cpHistory, (entry) => entry.date)).toEqual([
          "2026-12-16",
          "2026-12-18",
          "2026-12-21",
        ]);

        const runs = yield* listRuns(sql);
        yield* updateSettings(sql, { timeZone: "Europe/Amsterdam" });
        yield* updateSettings(sql, { timeZone: "Asia/Tokyo" });
        expect(yield* listRuns(sql)).toEqual(runs);
        expect(yield* getFitnessReport(sql)).toEqual(report);
      }).pipe(Effect.scoped),
  );

  it.effect("keeps the local day in the daily load after the delete of another run", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* updateSettings(sql, { timeZone: "Europe/Amsterdam" });
      yield* recordRun(sql, runInput("stay", MONDAY_0030));
      yield* recordRun(sql, runInput("gone", "2026-12-19T11:00:00.000Z"));
      yield* deleteRun(sql, "gone");
      const report = yield* getFitnessReport(sql);
      expect(Arr.map(report.series, (point) => point.date)).toEqual(["2026-12-21"]);
    }).pipe(Effect.scoped),
  );

  it.effect("stores the zone boundaries of the settings", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* updateSettings(sql, { zoneBoundariesPct: [70, 82, 94, 105] });
      yield* updateSettings(sql, { tempUnit: "f" });
      expect((yield* getSettings(sql)).zoneBoundariesPct).toEqual([70, 82, 94, 105]);
    }).pipe(Effect.scoped),
  );
});

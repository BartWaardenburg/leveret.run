import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import { FitBaseType, FitEncoder } from "fit-file-parser";
import { gpxActivityType, isGpxRunType, parseGpxText } from "../src/GpxParser.ts";
import {
  activityFileFormat,
  parseStravaActivityFile,
  StravaNotRunError,
} from "../src/StravaActivity.ts";
import {
  isStravaRunType,
  parseCsv,
  parseStravaActivitiesCsv,
  planStravaArchive,
} from "../src/StravaArchive.ts";
import {
  decompressBytes,
  readZipEntries,
  readZipEntry,
  ZipError,
  zipSourceFromBytes,
} from "../src/Zip.ts";
import { buildSyntheticGpx, buildZip, compressBytes } from "./stravaFixtures.ts";

const START_MS = Date.parse("2026-11-02T07:30:00.000Z");

const buildFit = (startDate: Date, seconds: number): Uint8Array => {
  const encoder = new FitEncoder();
  const start = FitEncoder.toFitTimestamp(startDate);
  encoder.writeMessage(0, [
    { number: 0, size: 1, baseType: FitBaseType.Enum, value: 4 },
    { number: 3, size: 4, baseType: FitBaseType.Uint32z, value: 7070 },
    { number: 4, size: 4, baseType: FitBaseType.Uint32, value: start },
  ]);
  for (let sec = 0; sec < seconds; sec += 1) {
    encoder.writeMessage(20, [
      { number: 253, size: 4, baseType: FitBaseType.Uint32, value: start + sec },
      { number: 3, size: 1, baseType: FitBaseType.Uint8, value: 150 },
      { number: 5, size: 4, baseType: FitBaseType.Uint32, value: sec * 300 },
      { number: 6, size: 2, baseType: FitBaseType.Uint16, value: 3000 },
      { number: 7, size: 2, baseType: FitBaseType.Uint16, value: 270 },
    ]);
  }
  return encoder.close();
};

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const ACTIVITIES_CSV = Arr.join(
  [
    "Activity ID,Activity Date,Activity Name,Activity Type,Activity Description,Elapsed Time,Distance,Filename,Distance",
    '101,"Nov 2, 2026, 7:30:00 AM","Easy, with ""strides""",Run,,600,2.0,activities/101.gpx.gz,2000',
    '102,"Nov 3, 2026, 6:00:00 PM",Commute,Ride,,1800,10.0,activities/102.fit.gz,10000',
    '103,"Nov 4, 2026, 7:00:00 AM",Trail loop,Trail Run,,900,3.0,activities/103.fit,3000',
    '104,"Nov 5, 2026, 7:00:00 AM",Manual entry,Run,,1200,4.0,,4000',
    '105,"Nov 6, 2026, 7:00:00 AM",Old watch,Run,,1200,4.0,activities/105.tcx.gz,4000',
    '106,"Nov 7, 2026, 7:00:00 AM",Lost file,Virtual Run,,1200,4.0,activities/106.fit,4000',
  ],
  "\r\n",
);

describe("Strava activities.csv", () => {
  it("splits quoted fields with commas, doubled quotes, and CRLF line ends", () => {
    expect(parseCsv('a,"b,c","d ""e"""\r\nf,,g\n')).toEqual([
      ["a", "b,c", 'd "e"'],
      ["f", "", "g"],
    ]);
  });

  it("keeps line breaks inside quoted fields and drops blank lines", () => {
    expect(parseCsv('id,notes\r\n1,"line one\nline two"\r\n\r\n2,last')).toEqual([
      ["id", "notes"],
      ["1", "line one\nline two"],
      ["2", "last"],
    ]);
    expect(parseCsv("a,b\rc,d\r")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
    expect(parseCsv('x,""\n')).toEqual([["x", ""]]);
    expect(parseCsv("")).toEqual([]);
  });

  it("reads each field from the first column with its name", () => {
    const activities = parseStravaActivitiesCsv(`\uFEFF${ACTIVITIES_CSV}`);
    expect(activities).toHaveLength(6);
    expect(activities[0]).toEqual({
      activityId: "101",
      date: "Nov 2, 2026, 7:30:00 AM",
      name: 'Easy, with "strides"',
      activityType: "Run",
      filename: "activities/101.gpx.gz",
    });
    expect(activities[3]?.filename).toBeNull();
  });

  it("knows the run types of Strava", () => {
    expect(isStravaRunType("Run")).toBe(true);
    expect(isStravaRunType("Trail Run")).toBe(true);
    expect(isStravaRunType("Virtual Run")).toBe(true);
    expect(isStravaRunType("Ride")).toBe(false);
    expect(isStravaRunType("Walk")).toBe(false);
  });

  it("plans an upload for each run with a readable file and gives a reason for the rest", () => {
    const plan = planStravaArchive(parseStravaActivitiesCsv(ACTIVITIES_CSV), [
      "activities.csv",
      "activities/101.gpx.gz",
      "activities/102.fit.gz",
      "activities/103.fit",
      "activities/105.tcx.gz",
    ]);
    expect(plan).toEqual([
      {
        kind: "upload",
        path: "activities/101.gpx.gz",
        activityId: "101",
        name: 'Easy, with "strides"',
        activityType: "Run",
      },
      { kind: "skipped", path: "activities/102.fit.gz", reason: "Ride is not a run." },
      {
        kind: "upload",
        path: "activities/103.fit",
        activityId: "103",
        name: "Trail loop",
        activityType: "Trail Run",
      },
      { kind: "skipped", path: "activity 104", reason: "A manual entry has no activity file." },
      {
        kind: "failed",
        path: "activities/105.tcx.gz",
        reason: "Only FIT and GPX files can be imported.",
      },
      {
        kind: "failed",
        path: "activities/106.fit",
        reason: "The file is missing from the archive.",
      },
    ]);
  });

  it("uploads each readable activity file when the archive has no activities.csv", () => {
    const plan = planStravaArchive(null, [
      "activities/1.fit.gz",
      "activities/2.gpx",
      "activities/3.tcx",
      "media/4.jpg",
    ]);
    expect(Arr.map(plan, (item) => item.path)).toEqual(["activities/1.fit.gz", "activities/2.gpx"]);
  });
});

describe("ZIP reader", () => {
  it.effect("lists files and reads stored and deflated entries", () =>
    Effect.gen(function* () {
      const csv = encode(ACTIVITIES_CSV);
      const gpx = encode(buildSyntheticGpx(START_MS, 600));
      const archive = yield* buildZip([
        { path: "activities.csv", bytes: csv, deflate: false },
        { path: "activities/101.gpx", bytes: gpx, deflate: true },
      ]);
      const source = zipSourceFromBytes(archive);
      const entries = yield* readZipEntries(source);
      expect(Arr.map(entries, (entry) => [entry.path, entry.method])).toEqual([
        ["activities.csv", 0],
        ["activities/101.gpx", 8],
      ]);
      const [csvEntry, gpxEntry] = entries;
      if (csvEntry === undefined || gpxEntry === undefined) {
        return yield* Effect.die("missing entries");
      }
      expect(Array.from(yield* readZipEntry(source, csvEntry))).toEqual(Array.from(csv));
      expect(Array.from(yield* readZipEntry(source, gpxEntry))).toEqual(Array.from(gpx));
    }),
  );

  it.effect("rejects bytes that are not a ZIP archive", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(
        readZipEntries(zipSourceFromBytes(encode("this is not a zip archive at all"))),
      );
      expect(Result.isFailure(result)).toBe(true);
    }),
  );

  it.effect("rejects an archive whose directory points past the end", () =>
    Effect.gen(function* () {
      const archive = yield* buildZip([{ path: "a.txt", bytes: encode("hello"), deflate: false }]);
      const truncated = archive.subarray(20);
      const result = yield* Effect.result(readZipEntries(zipSourceFromBytes(truncated)));
      expect(Result.isFailure(result)).toBe(true);
    }),
  );
});

describe("decompression limit", () => {
  const zeros = new Uint8Array(4096);

  it.effect("stops gzip output that passes the limit with a ZipError", () =>
    Effect.gen(function* () {
      const bomb = yield* compressBytes(zeros, "gzip");
      expect(bomb.byteLength).toBeLessThan(200);
      const result = yield* Effect.result(decompressBytes(bomb, "gzip", 1024));
      expect(result).toEqual(
        Result.fail(new ZipError({ message: "The gzip data expands to more than 1024 bytes." })),
      );
      expect(Array.from(yield* decompressBytes(bomb, "gzip", 4096))).toEqual(Array.from(zeros));
    }),
  );

  it.effect("stops a deflated or stored ZIP entry that passes the limit", () =>
    Effect.gen(function* () {
      const archive = yield* buildZip([
        { path: "deflated.bin", bytes: zeros, deflate: true },
        { path: "stored.bin", bytes: zeros, deflate: false },
      ]);
      const source = zipSourceFromBytes(archive);
      const [deflated, stored] = yield* readZipEntries(source);
      if (deflated === undefined || stored === undefined) {
        return yield* Effect.die("missing entries");
      }
      const tooLarge = yield* Effect.result(readZipEntry(source, deflated, 1024));
      expect(tooLarge).toEqual(
        Result.fail(
          new ZipError({ message: "The deflate-raw data expands to more than 1024 bytes." }),
        ),
      );
      const storedTooLarge = yield* Effect.result(readZipEntry(source, stored, 1024));
      expect(storedTooLarge).toEqual(
        Result.fail(new ZipError({ message: "The entry stored.bin holds more than 1024 bytes." })),
      );
      expect((yield* readZipEntry(source, deflated, 4096)).byteLength).toBe(4096);
    }),
  );
});

describe("GPX parser", () => {
  it.effect("builds 1 Hz columns and the run summary from timed track points", () =>
    Effect.gen(function* () {
      const run = yield* parseGpxText(buildSyntheticGpx(START_MS, 600));
      expect(run.sourceId).toBe(`gpx:${START_MS}`);
      expect(run.startedAtMs).toBe(START_MS);
      expect(run.durationSec).toBe(600);
      expect(run.columns.elapsedSec).toHaveLength(601);
      expect(run.distanceM).toBeGreaterThan(1950);
      expect(run.distanceM).toBeLessThan(2050);
      expect(run.averageHeartRateBpm).toBeGreaterThanOrEqual(140);
      expect(run.averageCadenceSpm).toBe(176);
      expect(run.averagePowerW).toBeCloseTo(254.5, 0);
      expect(run.columns.lat[0]).toBeCloseTo(52.1, 6);
      expect(run.signature64.paceSecPerKm).toHaveLength(64);
      expect(run.bestPowers.length).toBeGreaterThan(0);
    }),
  );

  it.effect("keeps a given source identifier", () =>
    Effect.gen(function* () {
      const run = yield* parseGpxText(buildSyntheticGpx(START_MS, 60), "strava:101");
      expect(run.sourceId).toBe("strava:101");
    }),
  );

  it("reads the declared activity type of a track or its metadata", () => {
    expect(gpxActivityType(buildSyntheticGpx(START_MS, 2, "cycling"))).toBe("cycling");
    expect(gpxActivityType(buildSyntheticGpx(START_MS, 2, null))).toBeNull();
    expect(
      gpxActivityType("<gpx><metadata><type>Ride</type></metadata><trk><trkseg/></trk></gpx>"),
    ).toBe("Ride");
    expect(
      gpxActivityType(
        "<gpx><trk><trkseg><trkpt lat='1' lon='2'><type>x</type></trkpt></trkseg></trk></gpx>",
      ),
    ).toBeNull();
  });

  it("knows the GPX run types", () => {
    expect(Arr.map(["running", "trail_running", "Run", "Virtual Run", "9"], isGpxRunType)).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(
      Arr.map(["cycling", "Ride", "1", "walking", "hiking", "swimming"], isGpxRunType),
    ).toEqual([false, false, false, false, false, false]);
  });

  it.effect("rejects a GPX file without timed track points", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(
        parseGpxText('<gpx><trk><trkseg><trkpt lat="1" lon="2"/></trkseg></trk></gpx>'),
      );
      expect(Result.isFailure(result)).toBe(true);
    }),
  );
});

describe("GPX text that is not whole", () => {
  /** The CPU time of one call in milliseconds. */
  const timeOf = (work: () => unknown): number => {
    const from = process.cpuUsage();
    work();
    const used = process.cpuUsage(from);
    return (used.user + used.system) / 1000;
  };
  const wrap = (body: string): string => `<gpx>${body}</gpx>`;

  it.each([
    ["track points without an end", wrap(Str.repeat(16_000)("<trkpt>"))],
    ["track point tags without an end", wrap(Str.repeat(16_000)("<trkpt "))],
    ["tracks without an end", wrap(Str.repeat(16_000)("<trk>"))],
    ["track tags without an end", wrap(Str.repeat(16_000)("<trk "))],
    ["metadata without an end", wrap(Str.repeat(16_000)("<metadata>"))],
    ["a type of spaces without an end", wrap(`<trk><type>${Str.repeat(1500)(" ")}<trkseg/></trk>`)],
  ])("reads %s in a short time", (_name, xml) => {
    expect(timeOf(() => gpxActivityType(xml))).toBeLessThan(400);
    expect(timeOf(() => Effect.runSync(Effect.result(parseGpxText(xml))))).toBeLessThan(400);
  });

  it.effect("skips a track point without a body and reads the next one", () =>
    Effect.gen(function* () {
      const point = (sec: number): string =>
        `<trkpt lat="52" lon="5.${sec}"><time>2026-12-21T07:00:0${sec}Z</time></trkpt>`;
      const run = yield* parseGpxText(
        wrap(
          `<trk><trkseg><trkpt lat="1" lon="2"/>${point(1)}<trkpt lat="1" lon="2" />${point(3)}`,
        ),
      );
      expect(run.columns.lon).toEqual([5.1, null, 5.3]);
      expect(run.columns.lat).toEqual([52, null, 52]);
    }),
  );
});

describe("Strava activity files", () => {
  it("tells the format and compression from the file name", () => {
    expect(activityFileFormat("activities/1.fit.gz")).toEqual({ format: "fit", gzip: true });
    expect(activityFileFormat("activities/1.GPX")).toEqual({ format: "gpx", gzip: false });
    expect(activityFileFormat("activities/1.tcx.gz")).toBeNull();
  });

  it.effect("reads a gzip-compressed FIT file", () =>
    Effect.gen(function* () {
      const fit = buildFit(DateTime.toDateUtc(DateTime.makeUnsafe(START_MS)), 300);
      const run = yield* parseStravaActivityFile(
        "activities/103.fit.gz",
        yield* compressBytes(fit, "gzip"),
        "103",
      );
      expect(run.startedAtMs).toBe(START_MS);
      expect(run.durationSec).toBeGreaterThanOrEqual(299);
      expect(run.sourceId).not.toBe("strava:103");
    }),
  );

  it.effect("reads a gzip-compressed GPX file with the Strava activity id as its source", () =>
    Effect.gen(function* () {
      const gpx = encode(buildSyntheticGpx(START_MS, 120));
      const run = yield* parseStravaActivityFile(
        "activities/101.gpx.gz",
        yield* compressBytes(gpx, "gzip"),
        "101",
      );
      expect(run.sourceId).toBe("strava:101");
      expect(run.durationSec).toBe(120);
    }),
  );

  it.effect("refuses a GPX track whose type is not a run, and reads an untyped track", () =>
    Effect.gen(function* () {
      const cycling = yield* Effect.result(
        parseStravaActivityFile(
          "activities/201.gpx",
          encode(buildSyntheticGpx(START_MS, 120, "cycling")),
          null,
        ),
      );
      expect(cycling).toEqual(
        Result.fail(
          new StravaNotRunError({ activityType: "cycling", message: "cycling is not a run." }),
        ),
      );
      const untyped = yield* parseStravaActivityFile(
        "activities/202.gpx",
        encode(buildSyntheticGpx(START_MS, 120, null)),
        null,
      );
      expect(untyped.durationSec).toBe(120);
    }),
  );

  it.effect("fails on a TCX file and on damaged gzip data", () =>
    Effect.gen(function* () {
      const tcx = yield* Effect.result(
        parseStravaActivityFile("activities/1.tcx", encode("<tcx/>"), "1"),
      );
      expect(Result.isFailure(tcx)).toBe(true);
      const damaged = yield* Effect.result(
        parseStravaActivityFile("activities/1.gpx.gz", encode("not gzip"), "1"),
      );
      expect(Result.isFailure(damaged)).toBe(true);
    }),
  );
});

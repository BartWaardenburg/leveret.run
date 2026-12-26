import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { Worker } from "node:worker_threads";
import { FitBaseType, FitEncoder } from "fit-file-parser";
import {
  COLUMN_SPECS,
  decodeSampleColumns,
  decodeSampleColumnsRaw,
  encodeSampleColumns,
  encodeSampleColumnsRaw,
  type RunSampleColumns,
} from "../src/ColumnCodec.ts";
import { isDuplicateRun, takesPlaceOf, watchSourceId } from "../src/Duplicate.ts";
import { parseFitBuffer, SIGNATURE_POINTS } from "../src/FitParser.ts";
import { fitPowerSource, type PowerSourceMessages } from "../src/FitPowerSource.ts";

/** Decodes `raw` in a thread with the heap of a Worker, and gives the number of columns or the failure. */
const decodeInSmallHeap = (raw: Uint8Array): Effect.Effect<unknown> =>
  Effect.callback((resume) => {
    const codec = new URL("../src/ColumnCodec.ts", import.meta.url).href;
    const thread = new Worker(
      `const { parentPort, workerData } = require("node:worker_threads");
       Promise.all([import(workerData.codec), import("effect/Effect")])
         .then(([{ decodeSampleColumnsRaw }, { runPromise }]) => runPromise(decodeSampleColumnsRaw(workerData.raw)))
         .then((columns) => parentPort.postMessage({ columns: Object.keys(columns).length }));`,
      { eval: true, workerData: { codec, raw }, resourceLimits: { maxOldGenerationSizeMb: 128 } },
    );
    thread.once("message", (message) => resume(Effect.succeed(message)));
    thread.once("error", (error) => resume(Effect.succeed(String(error))));
  });

const buildSyntheticFit = (
  startDate: Date,
  sampleCount: number,
  serialNumber = 4242,
  stepSec = 1,
  device: { readonly manufacturer: number; readonly type?: number } | null = null,
): Uint8Array => {
  const encoder = new FitEncoder();
  const startFitTs = FitEncoder.toFitTimestamp(startDate);
  const totalSec = sampleCount * stepSec;

  // file_id (global message 0): type=4 (activity), serial_number=3, time_created=4
  encoder.writeMessage(0, [
    { number: 0, size: 1, baseType: FitBaseType.Enum, value: 4 },
    { number: 3, size: 4, baseType: FitBaseType.Uint32z, value: serialNumber },
    { number: 4, size: 4, baseType: FitBaseType.Uint32, value: startFitTs },
  ]);

  // device_info (global message 23): timestamp=253, manufacturer=2, device_type=1
  if (device !== null) {
    encoder.writeMessage(23, [
      { number: 253, size: 4, baseType: FitBaseType.Uint32, value: startFitTs },
      { number: 2, size: 2, baseType: FitBaseType.Uint16, value: device.manufacturer },
      ...(device.type === undefined
        ? []
        : [{ number: 1, size: 1, baseType: FitBaseType.Uint8, value: device.type }]),
    ]);
  }

  // record (global message 20): timestamp=253, distance=5 (scale 100), speed=6 (scale 1000),
  // heart_rate=3, cadence=4, power=7, altitude=2 (scale 5, offset 500)
  for (let i = 0; i < sampleCount; i += 1) {
    const elapsedSec = i * stepSec;
    const speedRaw = Math.round(3.5 * 1000);
    const distanceRaw = Math.round(elapsedSec * 3.5 * 100);
    const power = 260 + (i % 15);
    const hr = 148 + Math.floor(i / 30);
    const altitudeRaw = Math.round((12 + elapsedSec * 0.05 + 500) * 5);

    encoder.writeMessage(20, [
      { number: 253, size: 4, baseType: FitBaseType.Uint32, value: startFitTs + elapsedSec },
      { number: 3, size: 1, baseType: FitBaseType.Uint8, value: hr },
      { number: 4, size: 1, baseType: FitBaseType.Uint8, value: 88 },
      { number: 5, size: 4, baseType: FitBaseType.Uint32, value: distanceRaw },
      { number: 6, size: 2, baseType: FitBaseType.Uint16, value: speedRaw },
      { number: 7, size: 2, baseType: FitBaseType.Uint16, value: power },
      { number: 2, size: 2, baseType: FitBaseType.Uint16, value: altitudeRaw },
    ]);
  }

  // session (global message 18): start_time=2, total_elapsed_time=7 (scale 1000),
  // total_timer_time=8 (scale 1000), total_distance=9 (scale 100)
  encoder.writeMessage(18, [
    { number: 2, size: 4, baseType: FitBaseType.Uint32, value: startFitTs },
    { number: 7, size: 4, baseType: FitBaseType.Uint32, value: totalSec * 1000 },
    { number: 8, size: 4, baseType: FitBaseType.Uint32, value: totalSec * 1000 },
    {
      number: 9,
      size: 4,
      baseType: FitBaseType.Uint32,
      value: Math.round(totalSec * 3.5 * 100),
    },
  ]);

  return encoder.close();
};

describe("column sample codec (ADR 0003)", () => {
  it.effect("round-trips dense and sparse columns with deterministic SHA-256", () =>
    Effect.gen(function* () {
      const columns: RunSampleColumns = {
        elapsedSec: [0, 1, 2, 3, 4],
        powerW: [240, 255, null, 270, 265],
        heartRateBpm: [135, 138, 140, null, 145],
        speedMps: [3.25, 3.312, 3.4, 3.38, null],
        cadenceSpm: [174, 176, 178, 178, 176],
        altitudeM: [10.2, 10.5, 11.0, 10.8, 10.6],
        distanceM: [0, 3.3, 6.7, 10.1, 13.5],
        lat: [52.3676, 52.36763, null, 52.3677, 52.36775],
        lon: [4.9041, 4.90414, null, 4.9042, 4.90425],
        formPowerW: [62, 63, null, 64, 63],
        legSpringStiffness: [10.25, 10.3, null, 10.28, 10.2],
        airPowerW: [4, 5, 5, 6, 5],
        temperatureC: [14.5, 14.5, 14.6, 14.6, 14.7],
      };

      const encodedA = yield* encodeSampleColumns(columns);
      const encodedB = yield* encodeSampleColumns(columns);
      expect(encodedA.sha256).toBe(encodedB.sha256);
      expect(encodedA.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(encodedA.sampleCount).toBe(5);

      const decoded = yield* decodeSampleColumns(encodedA.bytes);
      expect(decoded).toEqual(columns);
    }),
  );

  it.effect("omits optional Stryd columns when absent", () =>
    Effect.gen(function* () {
      const columns: RunSampleColumns = {
        elapsedSec: [0, 1],
        powerW: [250, 252],
        heartRateBpm: [140, 141],
        speedMps: [3.5, 3.5],
        cadenceSpm: [176, 176],
        altitudeM: [5.0, 5.1],
        distanceM: [0, 3.5],
        lat: [null, null],
        lon: [null, null],
      };

      const encoded = yield* encodeSampleColumns(columns);
      const decoded = yield* decodeSampleColumns(encoded.bytes);
      expect(decoded.formPowerW).toBeUndefined();
      expect(decoded.legSpringStiffness).toBeUndefined();
      expect(decoded).toEqual(columns);
    }),
  );

  it.effect("reads a long run with many unknown columns in the heap of a Worker", () =>
    Effect.gen(function* () {
      const sampleCount = 86_400;
      const columnBytes = 5 + sampleCount / 8;
      const raw = new Uint8Array(11 + 255 * columnBytes);
      raw.set([0x4c, 0x56, 0x52, 0x43, 1, 0], 0);
      new DataView(raw.buffer).setUint32(6, sampleCount, true);
      raw[10] = 255;
      for (let id = 0; id < 255; id += 1) {
        raw.set([id, 1], 11 + id * columnBytes);
      }
      const outcome = yield* decodeInSmallHeap(raw);
      expect(outcome).toEqual({ columns: COLUMN_SPECS.length });
    }),
  );

  it.effect("rejects invalid gzip bytes with ColumnCodecError", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(decodeSampleColumns(new Uint8Array([1, 2, 3, 4])));
      expect(result._tag).toBe("Failure");
    }),
  );

  it.effect("round-trips large alternating deltas that grow the encode buffer", () =>
    Effect.gen(function* () {
      const n = 200;
      const big = Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 500_000_000 : -500_000_000));
      const columns: RunSampleColumns = {
        elapsedSec: Array.from({ length: n }, (_, i) => i),
        powerW: big,
        heartRateBpm: big,
        speedMps: Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 500_000 : -500_000)),
        cadenceSpm: big,
        altitudeM: Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 50_000_000 : -50_000_000)),
        distanceM: Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 50_000_000 : -50_000_000)),
        lat: Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 5000 : -5000)),
        lon: Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 5000 : -5000)),
      };
      const raw = yield* encodeSampleColumnsRaw(columns);
      const decoded = yield* decodeSampleColumnsRaw(raw);
      expect(decoded).toEqual(columns);
    }),
  );

  it.effect("accepts the largest unsigned 32-bit varint and rejects larger deltas", () =>
    Effect.gen(function* () {
      const readDelta = (...bytes: ReadonlyArray<number>) =>
        decodeSampleColumnsRaw(
          new Uint8Array([0x4c, 0x56, 0x52, 0x43, 1, 0, 1, 0, 0, 0, 1, 1, 1, 0, 0, 0, 1, ...bytes]),
        );
      const largest = yield* readDelta(0xff, 0xff, 0xff, 0xff, 0x0f);
      expect(largest.powerW).toEqual([-2_147_483_648]);
      for (const end of [[0x10], [0x80, 0x01]]) {
        const result = yield* Effect.result(readDelta(0x80, 0x80, 0x80, 0x80, ...end));
        expect(result).toMatchObject({ _tag: "Failure", failure: { message: "Varint overflow." } });
      }
    }),
  );

  it.effect("rejects truncated and overflowing varints with ColumnCodecError", () =>
    Effect.gen(function* () {
      const header = [0x4c, 0x56, 0x52, 0x43, 1, 0, 1, 0, 0, 0, 1];
      const colHeader = [0, 1, 0, 0, 0, 0x01]; // columnId=0, scale=1, mask=0b1
      const truncated = yield* Effect.result(
        decodeSampleColumnsRaw(new Uint8Array([...header, ...colHeader, 0x80])),
      );
      expect(truncated._tag).toBe("Failure");
      if (truncated._tag === "Failure") {
        expect(truncated.failure.message).toBe("Unexpected end of buffer.");
      }

      const overflow = yield* Effect.result(
        decodeSampleColumnsRaw(
          new Uint8Array([...header, ...colHeader, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01]),
        ),
      );
      expect(overflow._tag).toBe("Failure");
      if (overflow._tag === "Failure") {
        expect(overflow.failure.message).toBe("Varint overflow.");
      }
    }),
  );
});

describe("FIT parser", () => {
  const sampleStart = DateTime.toDateUtc(DateTime.makeUnsafe("2026-10-15T07:30:00.000Z"));

  it.effect("checks sport and lap messages when the FIT file has no session", () =>
    Effect.gen(function* () {
      for (const { message, field } of [
        { message: 12, field: 0 },
        { message: 19, field: 25 },
      ]) {
        const encoder = new FitEncoder();
        encoder.writeMessage(20, [
          {
            number: 253,
            size: 4,
            baseType: FitBaseType.Uint32,
            value: FitEncoder.toFitTimestamp(sampleStart),
          },
        ]);
        encoder.writeMessage(message, [
          { number: field, size: 1, baseType: FitBaseType.Enum, value: 5 },
        ]);
        const result = yield* Effect.result(parseFitBuffer(encoder.close()));
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { message: "This FIT file contains swimming. Choose a run." },
        });
      }
    }),
  );

  it.effect(
    "parses a synthetic FIT file into summary, 1 Hz columns, pace/HR signature, and power curve",
    () =>
      Effect.gen(function* () {
        const fitBytes = buildSyntheticFit(sampleStart, 90);
        const run = yield* parseFitBuffer(fitBytes);

        expect(run.startedAtMs).toBe(sampleStart.getTime());
        expect(run.durationSec).toBe(90);
        expect(run.distanceM).toBeCloseTo(315, 0);
        expect(run.columns.elapsedSec).toHaveLength(90);
        expect(run.columns.powerW[0]).toBe(260);
        expect(run.columns.heartRateBpm[0]).toBe(148);
        expect(run.columns.cadenceSpm[0]).toBe(176);
        expect(run.signature64.paceSecPerKm).toHaveLength(SIGNATURE_POINTS);
        expect(run.signature64.heartRateBpm).toHaveLength(SIGNATURE_POINTS);
        expect(run.signature64.paceSecPerKm[0]).toBeCloseTo(1000 / 3.5, 1);
        expect(run.signature64.heartRateBpm[0]).toBeCloseTo(148, 0);
        expect(run.bestPowers.length).toBeGreaterThanOrEqual(5);
        expect(run.sourceId).toBe(`fit:${sampleStart.getTime()}:4242`);
      }),
  );

  it.effect("resamples 2-second-interval FIT records onto a 1 Hz grid with null gaps", () =>
    Effect.gen(function* () {
      const fitBytes = buildSyntheticFit(sampleStart, 10, 4243, 2);
      const run = yield* parseFitBuffer(fitBytes);

      // 10 samples at 0, 2, 4, ..., 18 s -> 19-point 1 Hz grid (0..18).
      expect(run.columns.elapsedSec).toEqual(Array.from({ length: 19 }, (_, s) => s));
      expect(run.columns.powerW[0]).toBe(260);
      expect(run.columns.powerW[1]).toBeNull();
      expect(run.columns.powerW[2]).toBe(261);
      expect(run.columns.powerW[3]).toBeNull();
      expect(run.columns.heartRateBpm[0]).toBe(148);
      expect(run.columns.heartRateBpm[1]).toBeNull();
      expect(run.columns.speedMps[0]).toBeCloseTo(3.5, 2);
      expect(run.columns.speedMps[1]).toBeNull();
      // Because odd seconds are null gaps, longest contiguous power run is 1 s.
      expect(run.bestPowers).toHaveLength(1);
      expect(run.bestPowers[0]?.durationSec).toBe(1);
      expect(run.signature64.paceSecPerKm).toHaveLength(SIGNATURE_POINTS);
      expect(run.signature64.heartRateBpm).toHaveLength(SIGNATURE_POINTS);
    }),
  );

  it.effect("rejects FIT files exceeding the 50,000-second duration cap", () =>
    Effect.gen(function* () {
      const encoder = new FitEncoder();
      const startFitTs = FitEncoder.toFitTimestamp(sampleStart);
      encoder.writeMessage(20, [
        { number: 253, size: 4, baseType: FitBaseType.Uint32, value: startFitTs },
        { number: 7, size: 2, baseType: FitBaseType.Uint16, value: 250 },
      ]);
      encoder.writeMessage(20, [
        { number: 253, size: 4, baseType: FitBaseType.Uint32, value: startFitTs + 50_000 },
        { number: 7, size: 2, baseType: FitBaseType.Uint16, value: 250 },
      ]);
      const result = yield* Effect.result(parseFitBuffer(encoder.close()));
      expect(result._tag).toBe("Failure");
    }),
  );
});

describe("duplicate run matching (ADR 0008)", () => {
  it("matches runs within 60 seconds that overlap", () => {
    const base = 1_700_000_000_000;
    expect(
      isDuplicateRun(
        { sourceId: "fit:1", startedAtMs: base, durationSec: 1800 },
        { sourceId: "hk:2", startedAtMs: base + 45_000, durationSec: 1790 },
      ),
    ).toBe(true);
  });

  it("rejects runs more than 60 seconds apart", () => {
    const base = 1_700_000_000_000;
    expect(
      isDuplicateRun(
        { sourceId: "fit:1", startedAtMs: base, durationSec: 1800 },
        { sourceId: "hk:2", startedAtMs: base + 61_000, durationSec: 1800 },
      ),
    ).toBe(false);
  });

  it("rejects runs within 60 seconds that do not overlap", () => {
    const base = 1_700_000_000_000;
    expect(
      isDuplicateRun(
        { sourceId: "fit:1", startedAtMs: base, durationSec: 30 },
        { sourceId: "fit:2", startedAtMs: base + 45_000, durationSec: 30 },
      ),
    ).toBe(false);
  });

  it("matches identical sourceId regardless of start difference", () => {
    const base = 1_700_000_000_000;
    expect(
      isDuplicateRun(
        { sourceId: "fit:same", startedAtMs: base, durationSec: 600 },
        { sourceId: "fit:same", startedAtMs: base + 120_000, durationSec: 600 },
      ),
    ).toBe(true);
  });
});

describe("a recording of the watch app that takes the place of a stored run", () => {
  const START = 1_700_000_000_000;
  const file = {
    sourceId: "fit:1",
    startedAtMs: START,
    durationSec: 3600,
    distanceM: 10_000,
    trimStartSec: null,
    trimEndSec: null,
  };
  const recording = { ...file, sourceId: watchSourceId("run-1"), startedAtMs: START + 20_000 };

  it("takes the place of a file import of the same activity", () => {
    expect(takesPlaceOf(recording, file)).toBe(true);
    expect(takesPlaceOf(recording, { ...file, sourceId: "gpx:1" })).toBe(true);
  });

  it("leaves another recording of the watch app and another activity", () => {
    expect(takesPlaceOf(recording, { ...file, sourceId: watchSourceId("run-2") })).toBe(false);
    expect(takesPlaceOf(recording, { ...file, startedAtMs: START - 41_000 })).toBe(false);
  });

  it("needs 90 percent of the distance or of the time of the import", () => {
    const cases = [
      { distanceM: 9000, durationSec: 600, takes: true },
      { distanceM: 8999, durationSec: 3240, takes: true },
      { distanceM: 8999, durationSec: 3239, takes: false },
      { distanceM: 12_000, durationSec: 4000, takes: true },
    ];
    for (const { takes, ...extent } of cases) {
      expect(takesPlaceOf({ ...recording, ...extent }, file), `${extent.distanceM} m`).toBe(takes);
    }
  });

  it("compares only the time with an import without a distance", () => {
    const indoor = { ...file, distanceM: 0 };
    expect(takesPlaceOf({ ...recording, durationSec: 3300 }, indoor)).toBe(true);
    expect(takesPlaceOf({ ...recording, durationSec: 600 }, indoor)).toBe(false);
  });

  it("needs 90 percent of the time that the runner kept of a trimmed import", () => {
    const cases = [
      { kept: "all after the warm-up", trimStartSec: 600, trimEndSec: 3600, durationSec: 3280 },
      { kept: "all before the walk home", trimStartSec: 0, trimEndSec: 2400, durationSec: 2160 },
      { kept: "the last half", trimStartSec: 1800, trimEndSec: 3600, durationSec: 3400 },
    ];
    for (const { durationSec, kept, trimEndSec, trimStartSec } of cases) {
      const length = trimEndSec - trimStartSec;
      const distanceM = (length / 3600) * 10_000;
      const trimmed = { ...file, durationSec: length, distanceM, trimStartSec, trimEndSec };
      const takes = (seconds: number) =>
        takesPlaceOf({ ...recording, durationSec: seconds }, trimmed);
      expect(takes(durationSec), kept).toBe(true);
      expect(takes(durationSec - 1), kept).toBe(false);
    }
    // The recording starts 20 seconds after the file, so it misses a fifth of this part.
    const start = { ...file, durationSec: 100, trimStartSec: 0, trimEndSec: 100 };
    expect(takesPlaceOf(recording, start)).toBe(false);
  });
});

describe("the power source of a FIT file", () => {
  const start = DateTime.toDateUtc(DateTime.makeUnsafe("2026-10-15T07:30:00.000Z"));
  /** The FIT profile number of Stryd, and the one of Garmin. */
  const [STRYD, GARMIN] = [95, 1];

  /** The ANT+ number of a power meter, and the one of a speed and distance sensor. */
  const [POWER, SPEED] = [11, 124];

  it.effect("is the pod for a file that names a device with power", () =>
    Effect.gen(function* () {
      const sourceOf = (device: { readonly manufacturer: number; readonly type?: number } | null) =>
        Effect.map(
          parseFitBuffer(buildSyntheticFit(start, 30, 4242, 1, device)),
          (run) => run.powerSource,
        );
      expect(yield* sourceOf({ manufacturer: STRYD, type: POWER })).toBe("pod");
      expect(yield* sourceOf({ manufacturer: STRYD, type: SPEED })).toBe("unknown");
      expect(yield* sourceOf({ manufacturer: STRYD })).toBe("unknown");
      expect(yield* sourceOf({ manufacturer: GARMIN })).toBe("unknown");
      expect(yield* sourceOf(null)).toBe("unknown");
    }),
  );

  const withFields = (fields: object): PowerSourceMessages => ({
    records: [
      { timestamp: start, ...fields },
      { timestamp: start, ...fields },
    ],
  });
  const cases: ReadonlyArray<readonly [string, PowerSourceMessages, "pod" | "unknown"]> = [
    [
      "native power next to the form power of a pod",
      withFields({ power: 260, "Form Power": 62 }),
      "unknown",
    ],
    ["the power field of another app", withFields({ Power: 260 }), "unknown"],
    ["a file that a Stryd app wrote", { file_ids: [{ manufacturer: "stryd" }] }, "pod"],
    ["leg spring stiffness", withFields({ Power: 260, "Leg Spring Stiffness": 10.2 }), "pod"],
    [
      "the same power in both fields",
      withFields({ power: 260, Power: 260, "Air Power": 4 }),
      "pod",
    ],
    [
      "the power of the watch next to a pod",
      withFields({ power: 310, Power: 260, "Form Power": 62 }),
      "unknown",
    ],
    [
      "the empty fields of a pod without a connection",
      withFields({ power: 260, "Form Power": 0 }),
      "unknown",
    ],
    ["the number of a power meter", { device_infos: [{ device_type: 11 }] }, "pod"],
    ["the name of the watch", { device_infos: [{ product_name: "Apple Watch" }] }, "unknown"],
    ["no data", {}, "unknown"],
  ];
  for (const [name, parsed, expected] of cases) {
    it(`is ${expected} for ${name}`, () => {
      expect(fitPowerSource(parsed)).toBe(expected);
    });
  }
});

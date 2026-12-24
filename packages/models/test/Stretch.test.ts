import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import { decodePolyline, encodePolyline, haversineM } from "../src/Route.ts";
import {
  isInsideTrim,
  lineEnds,
  stretchEffort,
  stretchEfforts,
  stretchLine,
  stretchPasses,
  type StretchRange,
  stretchTrack,
  trackBox,
} from "../src/Stretch.ts";
import {
  circle,
  type MadeRun,
  type MadeTrack,
  madeTrack,
  onMap,
  pathLengthM,
  type PathPoint,
  placeAt,
} from "./support/madeTracks.ts";

/** The line of a part of a path without an error, one point per 5 m. */
const lineOf = (path: ReadonlyArray<PathPoint>, fromM: number, toM: number): string => {
  const points: Array<PathPoint> = [];
  for (let atM = fromM; atM < toM; atM += 5) {
    points.push(placeAt(path, atM));
  }
  return encodePolyline(Arr.map([...points, placeAt(path, toM)], onMap));
};

const passesOf = (track: MadeTrack, line: string): ReadonlyArray<StretchRange> =>
  stretchPasses(stretchTrack(track), line);

interface Signal {
  readonly name: string;
  readonly everySec: number;
  readonly noiseM: number;
  readonly noiseMemory: number;
}

/** A fix each 1 or 5 seconds, with a standard deviation of 5 m on each axis, free or drifting. */
const SIGNALS: ReadonlyArray<Signal> = [
  { name: "1 s, exact", everySec: 1, noiseM: 0, noiseMemory: 0 },
  { name: "5 s, exact", everySec: 5, noiseM: 0, noiseMemory: 0 },
  { name: "1 s, noise 5 m", everySec: 1, noiseM: 5, noiseMemory: 0 },
  { name: "5 s, noise 5 m", everySec: 5, noiseM: 5, noiseMemory: 0 },
  { name: "1 s, drift 5 m", everySec: 1, noiseM: 5, noiseMemory: 0.95 },
  { name: "5 s, drift 5 m", everySec: 5, noiseM: 5, noiseMemory: 0.95 },
];

const SEEDS = [11, 23, 37, 41, 59];

/** The largest error of the time in seconds, at 3 m/s and an error of 5 m at each end. */
const MAX_ERROR_SEC = 9;
const MAX_EXACT_ERROR_SEC = 2;

const ROAD: ReadonlyArray<PathPoint> = [
  [-1000, 0],
  [2000, 0],
];
const ROAD_LINE = lineOf(ROAD, 1000, 2000);

const TRACK_LAP_M = pathLengthM(circle(64));
const TRACK = circle(64, 6);

const EIGHT = [...circle(150, 1, [150, 0], Math.PI), ...circle(150, -1, [-150, 0], 0)];
const EIGHT_M = pathLengthM(EIGHT);
const EIGHT_TWICE = [...EIGHT, ...EIGHT];

const U_PATH: ReadonlyArray<PathPoint> = [
  [-300, 0],
  [0, 0],
  [0, 500],
  [100, 500],
  [100, 0],
  [-300, 0],
];

interface Case {
  readonly name: string;
  readonly run: MadeRun;
  readonly line: string;
  /** The places on the path where each pass starts and ends, in metres. */
  readonly passes: ReadonlyArray<readonly [startM: number, endM: number]>;
}

const lapPasses = (count: number, lengthM: number): Case["passes"] =>
  Array.from({ length: count }, (_, lap) => [
    60 + lap * TRACK_LAP_M,
    60 + lap * TRACK_LAP_M + lengthM,
  ]);

const CASES: ReadonlyArray<Case> = [
  { name: "the same road", run: { path: ROAD }, line: ROAD_LINE, passes: [[1000, 2000]] },
  {
    name: "the same road at a speed that changes",
    run: { path: ROAD, speedWave: 0.2 },
    line: ROAD_LINE,
    passes: [[1000, 2000]],
  },
  { name: "the other direction", run: { path: Arr.reverse(ROAD) }, line: ROAD_LINE, passes: [] },
  {
    name: "a parallel road at 60 m",
    run: {
      path: [
        [-1000, 60],
        [2000, 60],
      ],
    },
    line: ROAD_LINE,
    passes: [],
  },
  {
    name: "a parallel road at 60 m between the same two ends",
    run: {
      path: [
        [-1000, 0],
        [0, 0],
        [0, 60],
        [1000, 60],
        [1000, 0],
        [2000, 0],
      ],
    },
    line: ROAD_LINE,
    passes: [],
  },
  {
    name: "80 % in common, then another road",
    run: {
      path: [
        [-1000, 0],
        [800, 0],
        [800, 800],
      ],
    },
    line: ROAD_LINE,
    passes: [],
  },
  {
    name: "a run that joins the line after its start",
    run: {
      path: [
        [300, -800],
        [300, 0],
        [2000, 0],
      ],
    },
    line: ROAD_LINE,
    passes: [],
  },
  {
    name: "out and back over one road",
    run: {
      path: [
        [-1000, 0],
        [1500, 0],
        [-1000, 0],
      ],
    },
    line: ROAD_LINE,
    passes: [[1000, 2000]],
  },
  {
    name: "out and back two times",
    run: {
      path: [
        [-100, 0],
        [1100, 0],
        [-100, 0],
        [1100, 0],
      ],
    },
    line: ROAD_LINE,
    passes: [
      [100, 1100],
      [2500, 3500],
    ],
  },
  {
    name: "a detour of 400 m",
    run: {
      path: [
        [-1000, 0],
        [400, 0],
        [400, 200],
        [600, 200],
        [600, 0],
        [2000, 0],
      ],
    },
    line: ROAD_LINE,
    passes: [],
  },
  {
    name: "a trip of 200 m to the side and back",
    run: {
      path: [
        [-1000, 0],
        [500, 0],
        [500, 200],
        [500, 0],
        [2000, 0],
      ],
    },
    line: ROAD_LINE,
    passes: [],
  },
  {
    name: "a road with two corners",
    run: { path: U_PATH },
    line: lineOf(U_PATH, 300, 1400),
    passes: [[300, 1400]],
  },
  {
    name: "a shortcut between two corners",
    run: {
      path: [
        [-300, 0],
        [0, 0],
        [0, 250],
        [100, 250],
        [100, 0],
        [-300, 0],
      ],
    },
    line: lineOf(U_PATH, 300, 1400),
    passes: [],
  },
  {
    name: "a stop of 120 s in the middle",
    run: { path: ROAD, stops: [{ atM: 1500, seconds: 120 }] },
    line: ROAD_LINE,
    passes: [[1000, 2000]],
  },
  {
    name: "a stop of 120 s before the start",
    run: { path: ROAD, stops: [{ atM: 960, seconds: 120 }] },
    line: ROAD_LINE,
    passes: [[1000, 2000]],
  },
  {
    name: "a stop of 120 s after the end",
    run: { path: ROAD, stops: [{ atM: 2040, seconds: 120 }] },
    line: ROAD_LINE,
    passes: [[1000, 2000]],
  },
  {
    name: "a figure of eight, two times",
    run: { path: EIGHT_TWICE },
    line: lineOf(EIGHT_TWICE, 0, EIGHT_M),
    passes: [
      [0, EIGHT_M],
      [EIGHT_M, 2 * EIGHT_M],
    ],
  },
  {
    name: "one half of a figure of eight",
    run: { path: EIGHT_TWICE },
    line: lineOf(EIGHT_TWICE, 0, EIGHT_M / 2),
    passes: [
      [0, EIGHT_M / 2],
      [EIGHT_M, 1.5 * EIGHT_M],
    ],
  },
  {
    name: "a figure of eight in the other direction",
    run: { path: Arr.reverse(EIGHT_TWICE) },
    line: lineOf(EIGHT_TWICE, 0, EIGHT_M),
    passes: [],
  },
  {
    name: "laps of a loop without a stop",
    run: { path: TRACK },
    line: lineOf(TRACK, 60, 60 + TRACK_LAP_M),
    passes: lapPasses(5, TRACK_LAP_M),
  },
  {
    name: "laps of a loop whose line is a little shorter than one lap",
    run: { path: TRACK },
    line: lineOf(TRACK, 60, 60 + 0.95 * TRACK_LAP_M),
    passes: lapPasses(5, 0.95 * TRACK_LAP_M),
  },
  {
    name: "laps of a loop whose line is a little longer than one lap",
    run: { path: TRACK },
    line: lineOf(TRACK, 60, 60 + 1.05 * TRACK_LAP_M),
    passes: lapPasses(5, 1.05 * TRACK_LAP_M),
  },
  {
    name: "a part of one lap",
    run: { path: circle(64, 0.85) },
    line: lineOf(TRACK, 0, TRACK_LAP_M),
    passes: [],
  },
  {
    name: "laps in the other direction",
    run: { path: Arr.reverse(TRACK) },
    line: lineOf(TRACK, 60, 60 + TRACK_LAP_M),
    passes: [],
  },
];

/** A track without the positions between two seconds. */
const withoutFixes = (track: MadeTrack, fromSec: number, toSec: number): MadeTrack => {
  const keep = (values: ReadonlyArray<number | null>): ReadonlyArray<number | null> =>
    Arr.map(values, (value, index) => {
      const sec = track.elapsedSec[index] ?? 0;
      return sec > fromSec && sec < toSec ? null : value;
    });
  return { ...track, lat: keep(track.lat), lon: keep(track.lon) };
};

describe("stretchPasses", () => {
  for (const signal of SIGNALS) {
    it.each(CASES)(`finds the passes at the known time (${signal.name}): $name`, (made) => {
      const limitSec = signal.noiseM === 0 ? MAX_EXACT_ERROR_SEC : MAX_ERROR_SEC;
      for (const seed of signal.noiseM === 0 ? [1] : SEEDS) {
        const track = madeTrack({ ...made.run, ...signal, seed });
        const passes = passesOf(track, made.line);
        expect(passes).toHaveLength(made.passes.length);
        for (const [index, [startM, endM]] of made.passes.entries()) {
          const pass = passes[index] ?? { startSec: Infinity, endSec: Infinity };
          expect(Math.abs(pass.startSec - track.secondAt(startM))).toBeLessThan(limitSec);
          expect(Math.abs(pass.endSec - track.secondAt(endM))).toBeLessThan(limitSec);
        }
      }
    });
  }

  it("keeps the median error of the time low with noise", () => {
    const errors: Array<number> = [];
    for (let seed = 1; seed <= 60; seed += 1) {
      const track = madeTrack({ path: ROAD, noiseM: 5, seed: seed * 7919 });
      const [pass] = passesOf(track, ROAD_LINE);
      const trueSec = track.secondAt(2000) - track.secondAt(1000);
      errors.push(Math.abs((pass?.endSec ?? 0) - (pass?.startSec ?? 0) - trueSec));
    }
    errors.sort((a, b) => a - b);
    expect(errors[30]).toBeLessThan(1.5);
    expect(errors[57]).toBeLessThan(4);
  });

  const SIGNED_STOPS = [
    { place: "5 m after the start", atM: 1005, inside: true },
    { place: "2 m after the start", atM: 1002, inside: true },
    { place: "2 m before the end", atM: 1998, inside: true },
    { place: "5 m before the end", atM: 1995, inside: true },
    { place: "10 m before the end", atM: 1990, inside: true },
    { place: "10 m before the start", atM: 990, inside: false },
    { place: "5 m before the start", atM: 995, inside: false },
    { place: "5 m after the end", atM: 2005, inside: false },
    { place: "10 m after the end", atM: 2010, inside: false },
  ];

  /** The time of the pass over the road minus the true time, with one stop of 60 s. */
  const errorWithStop = (atM: number, inside: boolean, signal: Partial<MadeRun>): number => {
    const track = madeTrack({ path: ROAD, stops: [{ atM, seconds: 60 }], ...signal });
    const passes = passesOf(track, ROAD_LINE);
    expect(passes).toHaveLength(1);
    const [pass = { startSec: 0, endSec: 0 }] = passes;
    return pass.endSec - pass.startSec - 1000 / 3 - (inside ? 60 : 0);
  };

  it.each(SIGNED_STOPS)("counts a stop only between the two ends: $place", ({ atM, inside }) => {
    expect(Math.abs(errorWithStop(atM, inside, {}))).toBeLessThan(1);
  });

  it.each([1000, 2000])("counts a stop on an end, at %i m", (atM) => {
    expect(Math.abs(errorWithStop(atM, true, {}))).toBeLessThan(5);
  });

  it.each(Arr.filter(SIGNED_STOPS, ({ inside }) => inside))(
    "seldom gives a time without the stop when the position drifts: $place",
    ({ atM }) => {
      const errors = Arr.map(Arr.range(1, 60), (seed) =>
        errorWithStop(atM, true, { noiseM: 5, noiseMemory: 0.95, seed: seed * 7919 }),
      ).sort((a, b) => a - b);
      expect(Math.abs(errors[30] ?? Infinity)).toBeLessThan(3);
      expect(errors[12]).toBeGreaterThan(-10);
    },
  );

  it("keeps each lap of a loop with a rest on its start", () => {
    const lapEnds = Arr.map(Arr.range(0, 5), (lap) => 60 + lap * TRACK_LAP_M);
    const track = madeTrack({
      path: TRACK,
      stops: Arr.map(lapEnds, (atM) => ({ atM, seconds: 60 })),
    });
    expect(passesOf(track, lineOf(TRACK, 60, 60 + TRACK_LAP_M))).toHaveLength(5);
  });

  it("ends at the turn of a runner who goes back over the line", () => {
    const track = madeTrack({
      path: [
        [-1000, 0],
        [1000, 0],
        [-1000, 0],
      ],
    });
    const passes = passesOf(track, ROAD_LINE);
    expect(passes).toHaveLength(1);
    expect(Math.abs((passes[0]?.endSec ?? 0) - track.secondAt(2000))).toBeLessThan(2);
  });

  it("keeps a pass with a short GPS gap, and counts its time", () => {
    const track = madeTrack({ path: ROAD });
    const gap = withoutFixes(track, track.secondAt(1500), track.secondAt(1570));
    const [pass] = passesOf(gap, ROAD_LINE);
    expect(pass?.startSec).toBeCloseTo(track.secondAt(1000), 0);
    expect(pass?.endSec).toBeCloseTo(track.secondAt(2000), 0);
  });

  it("gives no pass when the GPS is away for more than a tenth of the line", () => {
    const track = madeTrack({ path: ROAD });
    const gap = withoutFixes(track, track.secondAt(1300), track.secondAt(1500));
    expect(passesOf(gap, ROAD_LINE)).toStrictEqual([]);
  });

  it("lets a pass miss up to a tenth of the line", () => {
    const track = madeTrack({ path: ROAD });
    const passesWithGap = (gapM: number): number =>
      passesOf(withoutFixes(track, track.secondAt(1500), track.secondAt(1500 + gapM)), ROAD_LINE)
        .length;
    expect([passesWithGap(90), passesWithGap(115)]).toEqual([1, 0]);
  });

  it("follows the line up to 30 m to its side", () => {
    const passesBeside = (sideM: number): number => {
      const path: ReadonlyArray<PathPoint> = [
        [-1000, 0],
        [300, 0],
        [300, sideM],
        [600, sideM],
        [600, 0],
        [2000, 0],
      ];
      return passesOf(madeTrack({ path }), ROAD_LINE).length;
    };
    expect([passesBeside(29), passesBeside(31)]).toEqual([1, 0]);
  });

  it("gives each lap for a line just over one lap, and no passes that overlap more", () => {
    const track = madeTrack({ path: TRACK });
    const passesFor = (laps: number): number =>
      passesOf(track, lineOf(TRACK, 0, laps * TRACK_LAP_M)).length;
    expect([passesFor(1.05), passesFor(1.12), passesFor(1.2)]).toEqual([6, 3, 3]);
  });

  it("gives each lap for a line just over one lap with a rest where two laps overlap", () => {
    const path = circle(64, 6.5);
    const line = lineOf(path, 0, 1.05 * TRACK_LAP_M);
    const stops = Arr.map([1, 2, 3, 4], (lap) => ({ atM: lap * TRACK_LAP_M + 10, seconds: 300 }));
    expect(passesOf(madeTrack({ path, stops }), line)).toHaveLength(6);
    for (const seed of SEEDS) {
      const track = madeTrack({ path, stops, noiseM: 3, noiseMemory: 0.95, seed });
      expect(passesOf(track, line), `seed ${seed}`).toHaveLength(6);
    }
  });

  it("gives no pass for a straight gap between the two ends of a line", () => {
    const track = madeTrack({ path: ROAD });
    const gap = withoutFixes(track, track.secondAt(1010), track.secondAt(1990));
    expect(passesOf(gap, ROAD_LINE)).toStrictEqual([]);
  });

  it("gives no time for an end that lies in a gap", () => {
    const track = madeTrack({ path: ROAD });
    const gap = withoutFixes(track, track.secondAt(1965), track.secondAt(2045));
    expect(passesOf(gap, ROAD_LINE)).toStrictEqual([]);
  });

  it("ignores one position that jumps away", () => {
    const track = madeTrack({ path: ROAD });
    const at = Math.round(track.secondAt(1500));
    const jumped = { ...track, lat: Arr.map(track.lat, (lat, i) => (i === at ? 52.2 : lat)) };
    expect(passesOf(jumped, ROAD_LINE)).toStrictEqual(passesOf(track, ROAD_LINE));
  });

  it("does not match outside a trim", () => {
    const track = madeTrack({ path: ROAD });
    const inTrim = (startM: number, endM: number): number =>
      stretchPasses(
        stretchTrack(track, { startSec: track.secondAt(startM), endSec: track.secondAt(endM) }),
        ROAD_LINE,
      ).length;
    expect(inTrim(900, 2100)).toBe(1);
    expect(inTrim(1100, 2100)).toBe(0);
    expect(inTrim(900, 1900)).toBe(0);
  });

  it("gives no pass for a run or a line without positions", () => {
    const none = { elapsedSec: [0, 1, 2], lat: [null, null, null], lon: [null, null, null] };
    expect(stretchPasses(stretchTrack(none), ROAD_LINE)).toStrictEqual([]);
    expect(
      stretchPasses(stretchTrack({ elapsedSec: [], lat: [], lon: [] }), ROAD_LINE),
    ).toStrictEqual([]);
    const track = stretchTrack(madeTrack({ path: ROAD }));
    expect(stretchPasses(track, "")).toStrictEqual([]);
    expect(stretchPasses(track, encodePolyline([onMap([0, 0])]))).toStrictEqual([]);
    expect(stretchPasses(track, lineOf(ROAD, 1000, 1030))).toStrictEqual([]);
  });

  it("reads a zero position and a second that goes back as no position", () => {
    const track = madeTrack({ path: ROAD });
    const broken = {
      elapsedSec: Arr.map(track.elapsedSec, (sec, index) => (index === 400 ? 5 : sec)),
      lat: Arr.map(track.lat, (lat, index) => (index === 500 ? 0 : lat)),
      lon: Arr.map(track.lon, (lon, index) => (index === 500 ? 0 : lon)),
    };
    const passes = stretchPasses(stretchTrack(broken), ROAD_LINE);
    expect(passes).toHaveLength(1);
    expect(passes[0]?.endSec).toBeCloseTo(track.secondAt(2000), 0);
  });
});

describe("stretchLine", () => {
  const track = madeTrack({ path: ROAD, noiseM: 5, seed: 3 });

  it("follows the ground of the range between its two ends", () => {
    const exact = madeTrack({ path: ROAD });
    const range = { startSec: exact.secondAt(1000), endSec: exact.secondAt(2000) };
    const points = decodePolyline(stretchLine(stretchTrack(exact), range) ?? "");
    expect(points.length).toBeGreaterThan(80);
    expect(points.length).toBeLessThan(110);
    expect(haversineM(points[0] ?? onMap([0, 0]), onMap([0, 0]))).toBeLessThan(2);
    expect(haversineM(points.at(-1) ?? onMap([0, 0]), onMap([1000, 0]))).toBeLessThan(2);
  });

  it("matches another run over the ground of a run with noise", () => {
    const range = { startSec: track.secondAt(1000), endSec: track.secondAt(2000) };
    const line = stretchLine(stretchTrack(track), range) ?? "";
    const other = madeTrack({ path: ROAD, speedMps: 4, noiseM: 5, seed: 8 });
    const [pass] = passesOf(other, line);
    expect(Math.abs((pass?.startSec ?? 0) - other.secondAt(1000))).toBeLessThan(5);
    expect(Math.abs((pass?.endSec ?? 0) - other.secondAt(2000))).toBeLessThan(5);
  });

  it("gives no line without enough known ground", () => {
    const range = { startSec: track.secondAt(1000), endSec: track.secondAt(2000) };
    const lineAfter = (fromM: number, toM: number): string | null =>
      stretchLine(
        stretchTrack(withoutFixes(track, track.secondAt(fromM), track.secondAt(toM))),
        range,
      );
    expect(lineAfter(1300, 1500)).toBeNull();
    expect(lineAfter(900, 1100)).toBeNull();
    expect(lineAfter(1900, 2100)).toBeNull();
    expect(lineAfter(0, 3000)).toBeNull();
    expect(
      stretchLine(stretchTrack(track), {
        startSec: track.secondAt(1000),
        endSec: track.secondAt(1030),
      }),
    ).toBeNull();
  });
});

describe("trackBox", () => {
  it("holds both ends of each line that the run can match", () => {
    const track = stretchTrack(madeTrack({ path: TRACK }));
    const box = trackBox(track) ?? expect.unreachable("no box");
    const line = lineOf(TRACK, 60, 60 + TRACK_LAP_M);
    const { end, start } = lineEnds(line) ?? expect.unreachable("no ends");
    for (const { lat, lon } of [start, end]) {
      expect(lat).toBeGreaterThan(box.minLat);
      expect(lat).toBeLessThan(box.maxLat);
      expect(lon).toBeGreaterThan(box.minLon);
      expect(lon).toBeLessThan(box.maxLon);
    }
  });

  it("goes 30 m past the track on each side", () => {
    const box = trackBox(stretchTrack(madeTrack({ path: ROAD })));
    const corner = { lat: box?.maxLat ?? 0, lon: box?.maxLon ?? 0 };
    expect(haversineM(corner, onMap([2000, 0]))).toBeCloseTo(30 * Math.SQRT2, 0);
  });

  it("is null for a run without positions", () => {
    expect(trackBox({ fixes: [] })).toBeNull();
    expect(lineEnds("")).toBeNull();
  });
});

describe("stretchEffort", () => {
  const columns = {
    elapsedSec: [0, 1, 2, 3, 4, 5],
    lat: [null, null, null, null, null, null],
    lon: [null, null, null, null, null, null],
    powerW: [900, 200, 210, null, 230, 900],
    heartRateBpm: [90, 140, 0, 150, 160, 90],
  };

  it("gives the time and the means of the samples in the range", () => {
    // Power: (200 + 210 + 230) / 3. Heart rate: (140 + 150 + 160) / 3, because zero is no beat.
    expect(stretchEffort(columns, { startSec: 1, endSec: 4 })).toStrictEqual({
      startSec: 1,
      elapsedSeconds: 3,
      averagePowerW: 213.3,
      averageHeartRateBpm: 150,
      efficiencyWPerBpm: 1.422,
    });
  });

  it("gives no mean without samples", () => {
    const empty = stretchEffort(
      { ...columns, powerW: [], heartRateBpm: [] },
      { startSec: 1, endSec: 4 },
    );
    expect(empty.averagePowerW).toBeNull();
    expect(empty.averageHeartRateBpm).toBeNull();
    expect(empty.efficiencyWPerBpm).toBeNull();
  });
});

describe("stretchEfforts", () => {
  const track = madeTrack({ path: TRACK });
  const line = lineOf(TRACK, 60, 60 + TRACK_LAP_M);

  it("keeps the range of the runner and adds the other passes of the run", () => {
    const source = {
      startSec: track.secondAt(70 + TRACK_LAP_M),
      endSec: track.secondAt(50 + 2 * TRACK_LAP_M),
    };
    const efforts = stretchEfforts(track, stretchTrack(track), line, source);
    expect(efforts).toHaveLength(5);
    expect(efforts[1]?.startSec).toBeCloseTo(source.startSec, 1);
    expect(efforts[1]?.elapsedSeconds).toBeCloseTo(source.endSec - source.startSec, 0);
  });

  /** A straight road with a rest at one place, and the range from 300 m to 600 m that the runner chose. */
  const roadWithRest = (atM: number, seconds: number, signal: Partial<MadeRun> = {}) => {
    const run = madeTrack({ path: ROAD, stops: [{ atM: 1000 + atM, seconds }], ...signal });
    const source = { startSec: run.secondAt(1301), endSec: run.secondAt(1600) };
    const full = stretchTrack(run);
    return { source, efforts: stretchEfforts(run, full, stretchLine(full, source), source) };
  };

  it.each([
    { place: "the end", atM: 600 },
    { place: "2 m past the end", atM: 602 },
    { place: "the start", atM: 300 },
    { place: "2 m before the start", atM: 298 },
  ])("counts one time over the road once with a long rest at $place", ({ atM }) => {
    for (const seconds of [30, 120, 300, 900]) {
      const { efforts, source } = roadWithRest(atM, seconds);
      expect(efforts, `a rest of ${seconds} s`).toHaveLength(1);
      expect(efforts[0]?.startSec).toBeCloseTo(source.startSec, 1);
      expect(efforts[0]?.elapsedSeconds).toBeCloseTo(source.endSec - source.startSec, 1);
    }
  });

  it("counts one time over the road once when the position drifts during the rest", () => {
    for (const seed of SEEDS) {
      for (const atM of [298, 300, 600, 602]) {
        const drift = { noiseM: 5, noiseMemory: 0.95, seed };
        expect(roadWithRest(atM, 900, drift).efforts, `${atM} m, seed ${seed}`).toHaveLength(1);
      }
    }
  });

  it("keeps the lap before a rest that is longer than a lap and in the range", () => {
    const seconds = 300;
    const laps = madeTrack({
      path: TRACK,
      stops: Arr.map([1, 2], (lap) => ({ atM: 60 + lap * TRACK_LAP_M, seconds })),
    });
    // The range starts with the rest before its lap.
    const source = {
      startSec: laps.secondAt(60 + TRACK_LAP_M),
      endSec: laps.secondAt(60 + 2 * TRACK_LAP_M),
    };
    const efforts = stretchEfforts(laps, stretchTrack(laps), line, source);
    expect(efforts).toHaveLength(5);
    expect(efforts[0]?.startSec).toBeCloseTo(laps.secondAt(60), 0);
    expect(efforts[1]?.startSec).toBeCloseTo(source.startSec, 1);
  });

  /** A rep between two rests, each longer than the rep, with 12 m of steps back before the second one. */
  const repBetweenRests = (signal: Partial<MadeRun> = {}) => {
    const run = madeTrack({
      path: [
        [0, 0],
        [700, 0],
        [688, 0],
        [1000, 0],
      ],
      speedMps: 4.5,
      stops: [
        { atM: 300, seconds: 120 },
        { atM: 712, seconds: 120 },
      ],
      ...signal,
    });
    // The range holds the first rest and ends with the rep.
    const source = { startSec: run.secondAt(300), endSec: run.secondAt(700) };
    const full = stretchTrack(run);
    return { source, efforts: stretchEfforts(run, full, stretchLine(full, source), source) };
  };

  it("counts a rep once between two rests that are longer than the rep", () => {
    const { efforts, source } = repBetweenRests();
    expect(efforts).toHaveLength(1);
    expect(efforts[0]?.startSec).toBeCloseTo(source.startSec, 1);
    for (const seed of SEEDS) {
      const drift = { noiseM: 5, noiseMemory: 0.95, seed };
      expect(repBetweenRests(drift).efforts, `seed ${seed}`).toHaveLength(1);
    }
  });

  /** Places of one long rest near the start line, at an end of the lap that the runner chose. */
  const RESTS_NEAR_THE_LINE = [
    { place: "12 m past the line, half of it in the range", offsetM: 12, part: 0.5 },
    { place: "12 m past the line, all of it in the range", offsetM: 12, part: 1 },
    { place: "12 m before the line, half of it in the range", offsetM: -12, part: 0.5 },
    { place: "12 m before the line, all of it in the range", offsetM: -12, part: 1 },
  ];

  it.each(RESTS_NEAR_THE_LINE)("keeps each lap with a long rest $place", ({ offsetM, part }) => {
    const seconds = 300;
    const lineM = (lap: number): number => 60 + lap * TRACK_LAP_M;
    // The range is the second lap. The rest is after it or before it.
    const restM = lineM(offsetM > 0 ? 2 : 1) + offsetM;
    const laps = madeTrack({ path: TRACK, stops: [{ atM: restM, seconds }] });
    const restEndSec = laps.secondAt(restM + 0.2);
    const source =
      offsetM > 0
        ? { startSec: laps.secondAt(lineM(1)), endSec: restEndSec - (1 - part) * seconds }
        : { startSec: restEndSec - part * seconds, endSec: laps.secondAt(lineM(2)) };
    const full = stretchTrack(laps);
    const efforts = stretchEfforts(laps, full, stretchLine(full, source), source);
    expect(efforts).toHaveLength(5);
    expect(efforts[1]?.startSec).toBeCloseTo(source.startSec, 0);
    expect(efforts[1]?.elapsedSeconds).toBeCloseTo(source.endSec - source.startSec, 0);
  });

  /** Twenty shuttles over one length, and the range of some of them that the runner chose. */
  const shuttles = (longM: number, first: number, count: number, made: Partial<MadeRun> = {}) => {
    const turns = Arr.map(Arr.range(0, 20), (at): PathPoint => [at % 2 === 0 ? 0 : longM, 0]);
    const run = madeTrack({ path: [[-200, 0], ...turns, [longM + 300, 0]], ...made });
    const source = {
      startSec: run.secondAt(200 + first * longM),
      endSec: run.secondAt(200 + (first + count) * longM),
    };
    const full = stretchTrack(run);
    return { source, efforts: stretchEfforts(run, full, stretchLine(full, source), source) };
  };

  it("gives no attempt of a few seconds on a line that comes back to its start", () => {
    for (const longM of [30, 60, 100]) {
      for (const count of [2, 3, 4]) {
        const { efforts, source } = shuttles(longM, 3, count);
        const leastSec = (source.endSec - source.startSec) / 2;
        for (const { elapsedSeconds } of efforts) {
          expect(elapsedSeconds, `${count} times ${longM} m`).toBeGreaterThan(leastSec);
        }
      }
    }
  });

  it("gives only the range on a loop that stays near its own start", () => {
    const path = circle(16, 12);
    const lapM = pathLengthM(circle(16));
    const run = madeTrack({ path });
    const source = { startSec: run.secondAt(4 * lapM), endSec: run.secondAt(7 * lapM) };
    const full = stretchTrack(run);
    const efforts = stretchEfforts(run, full, stretchLine(full, source), source);
    expect(efforts).toHaveLength(1);
    expect(efforts[0]?.startSec).toBeCloseTo(source.startSec, 0);
  });

  it("gives each attempt its own second of the start", () => {
    // The drift in the rest of 15 minutes makes a second pass that starts with the range.
    const stops = [{ atM: 200 + 5 * 30 - 3, seconds: 900 }];
    const { efforts } = shuttles(30, 1, 4, { stops, noiseM: 3, noiseMemory: 0.95, seed: 134 });
    const seconds = Arr.map(efforts, ({ startSec }) => Math.round(startSec));
    expect(new Set(seconds).size).toBe(efforts.length);
  });

  it("knows whether a range lies in a trim", () => {
    const range = { startSec: 10, endSec: 20 };
    expect(isInsideTrim(range, null)).toBe(true);
    expect(isInsideTrim(range, { startSec: 10, endSec: 20 })).toBe(true);
    expect(isInsideTrim(range, { startSec: 11, endSec: 30 })).toBe(false);
    expect(isInsideTrim(range, { startSec: 0, endSec: 19 })).toBe(false);
  });
});

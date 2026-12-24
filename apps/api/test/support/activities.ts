/** Synthetic activity files, and their import through each import endpoint. */
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import { FitBaseType, FitEncoder } from "fit-file-parser";

const SECONDS = 90;

/** The ANT+ number of a power meter. */
const POWER_METER = 11;

/** A FIT activity with one record per second at 260 W and 3.5 m/s, from a power meter or from the watch. */
export const fitFile = (startMs: number, isFromPod = false, seconds = SECONDS): Uint8Array => {
  const encoder = new FitEncoder();
  const start = FitEncoder.toFitTimestamp(DateTime.toDateUtc(DateTime.makeUnsafe(startMs)));
  encoder.writeMessage(0, [
    { number: 0, size: 1, baseType: FitBaseType.Enum, value: 4 },
    { number: 3, size: 4, baseType: FitBaseType.Uint32z, value: 4242 },
    { number: 4, size: 4, baseType: FitBaseType.Uint32, value: start },
  ]);
  if (isFromPod) {
    encoder.writeMessage(23, [
      { number: 253, size: 4, baseType: FitBaseType.Uint32, value: start },
      { number: 1, size: 1, baseType: FitBaseType.Uint8, value: POWER_METER },
    ]);
  }
  for (const second of Arr.range(0, seconds)) {
    encoder.writeMessage(20, [
      { number: 253, size: 4, baseType: FitBaseType.Uint32, value: start + second },
      { number: 3, size: 1, baseType: FitBaseType.Uint8, value: 148 },
      { number: 5, size: 4, baseType: FitBaseType.Uint32, value: second * 350 },
      { number: 6, size: 2, baseType: FitBaseType.Uint16, value: 3500 },
      { number: 7, size: 2, baseType: FitBaseType.Uint16, value: 260 },
    ]);
  }
  return encoder.close();
};

/** A GPX track with one point per second that moves north at about 3.3 m/s. */
export const gpxFile = (startMs: number): Uint8Array => {
  const points = Arr.map(Arr.range(0, SECONDS), (second) => {
    const time = DateTime.formatIso(DateTime.makeUnsafe(startMs + second * 1000));
    return `<trkpt lat="${(52.1 + second * 0.00003).toFixed(6)}" lon="5.1"><time>${time}</time></trkpt>`;
  });
  return new TextEncoder().encode(
    `<gpx version="1.1"><trk><type>running</type><trkseg>${Arr.join(points, "")}</trkseg></trk></gpx>`,
  );
};

const gzip = (bytes: Uint8Array): Effect.Effect<Uint8Array> =>
  Effect.map(
    Effect.promise(() =>
      new Response(
        new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new CompressionStream("gzip")),
      ).arrayBuffer(),
    ),
    (buffer) => new Uint8Array(buffer),
  );

/** One request that imports a run. */
interface ImportRequest {
  readonly name: string;
  readonly path: string;
  readonly body: Effect.Effect<unknown>;
}

/** The same run as a request of each import endpoint and each file format. */
export const importRequests = (startMs: number): ReadonlyArray<ImportRequest> => [
  {
    name: "a FIT file",
    path: "/imports/fit",
    body: Effect.sync(() => ({
      filename: "run.fit",
      fitBase64: Base64.encode(fitFile(startMs)),
    })),
  },
  {
    name: "a FIT file of a Strava export",
    path: "/imports/strava",
    body: Effect.map(
      Effect.suspend(() => gzip(fitFile(startMs))),
      (bytes) => ({
        activities: [{ path: "activities/1.fit.gz", dataBase64: Base64.encode(bytes) }],
      }),
    ),
  },
  {
    name: "a GPX file of a Strava export",
    path: "/imports/strava",
    body: Effect.sync(() => ({
      activities: [
        {
          path: "activities/2.gpx",
          activityId: "2",
          dataBase64: Base64.encode(gpxFile(startMs)),
        },
      ],
    })),
  },
];

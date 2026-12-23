/** The message of a file that is not a run: what is wrong with it, and what the runner can do. */
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { parseFitBuffer } from "../src/FitParser.ts";
import { parseGpxText } from "../src/GpxParser.ts";
import { decompressBytes } from "../src/Zip.ts";

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A FIT header that announces 200 bytes of data, and no data. */
const cutFit = (): Uint8Array => {
  const bytes = new Uint8Array(60);
  bytes.set([14, 16, 0, 0, 200, 0, 0, 0, ...bytesOf(".FIT")]);
  return bytes;
};

const point = (time: string): string =>
  `<trkpt lat="52.1" lon="5.1"><time>2026-10-01T${time}Z</time></trkpt>`;

describe("the message of a file that is not a run", () => {
  for (const [name, bytes] of [
    ["a text file", bytesOf("a plain text file that is long enough")],
    ["a very short file", bytesOf("abc")],
  ] satisfies ReadonlyArray<readonly [string, Uint8Array]>) {
    it.effect(`says that ${name} is not a FIT file`, () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(parseFitBuffer(bytes));
        expect(error.message).toBe("This is not a FIT file. Choose a .fit file.");
      }),
    );
  }

  it.effect("says that a FIT file without its end is damaged", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(parseFitBuffer(cutFit()));
      expect(error.message).toBe("The FIT file is damaged or incomplete. Export it again.");
    }),
  );

  it.effect("says why a GPX file is not a recorded run", () =>
    Effect.gen(function* () {
      const untimed = yield* Effect.flip(parseGpxText("<gpx></gpx>"));
      expect(untimed.message).toBe(
        "The GPX file has no track with times. Export the recorded run.",
      );
      const long = yield* Effect.flip(
        parseGpxText(
          `<gpx><trk><trkseg>${point("00:00:00")}${point("20:00:00")}</trkseg></trk></gpx>`,
        ),
      );
      expect(long.message).toBe(
        "The run is longer than 13 hours and 53 minutes. Split it into shorter runs.",
      );
    }),
  );

  it.effect("says that a GPX file without its end is incomplete", () =>
    Effect.gen(function* () {
      const whole = `<gpx><trk><trkseg>${point("00:00:00")}${point("00:10:00")}${point("00:20:00")}</trkseg></trk></gpx>`;
      const run = yield* parseGpxText(whole);
      expect(run.durationSec).toBeGreaterThan(0);
      const cut = `<gpx><trk><trkseg>${point("00:00:00")}${point("00:10:00")}<trkpt lat="52.3`;
      const error = yield* Effect.flip(parseGpxText(cut));
      expect(error.message).toBe("The GPX file is incomplete. Export it again.");
    }),
  );

  it.effect("says that a compressed file is damaged", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(decompressBytes(bytesOf("no gzip here"), "gzip"));
      expect(error.message).toBe("The file is damaged or incomplete. Download it again.");
    }),
  );
});

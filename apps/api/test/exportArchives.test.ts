/** The plan of the export archives: their limits, their folders and their list of files. */
import { readZipEntries, zipSourceFromBytes } from "@leveret/ingest/Zip";
import { MAX_ZIP_BYTES } from "@leveret/ingest/ZipWriter";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import {
  listArchives,
  openArchive,
  planArchives,
  resolveRunFiles,
} from "../src/account/exportFiles.ts";
import { runFolder } from "../src/account/runFolders.ts";
import type { StoredRunObjects } from "../src/userStore/runObjects.ts";

const USER = "user-1";

const storedRun = (
  runId: string,
  originalBytes: number | null,
  startedAt = 0,
): StoredRunObjects => ({
  runId,
  startedAt,
  originalObjectKey: `${USER}/runs/key/${runId.length}/original.fit`,
  originalSha256: Str.repeat(64)("0"),
  originalBytes,
  sampleObjectKey: `${USER}/runs/key/${runId.length}/samples.bin`,
  sampleSha256: Str.repeat(64)("1"),
  sampleBytes: 0,
});

const filesOf = (objects: ReadonlyArray<StoredRunObjects>) =>
  resolveRunFiles({ listRunObjectSizes: () => Effect.succeed(new Map()) }, USER, objects);

const NO_LIMIT = { runs: 1000, bytes: MAX_ZIP_BYTES, singleRunBytes: MAX_ZIP_BYTES };

/** The archive that the export makes of all runs, with zeros as the bytes of each file. */
const archiveOf = (objects: ReadonlyArray<StoredRunObjects>) =>
  Effect.gen(function* () {
    const sizes = new Map(
      Arr.flatMap(objects, (run) => [
        [run.originalObjectKey, run.originalBytes ?? 0] as const,
        [run.sampleObjectKey, run.sampleBytes ?? 0] as const,
      ]),
    );
    const archive = yield* openArchive(
      {
        listRunObjects: () => Effect.succeed(objects),
        listRunObjectSizes: () => Effect.succeed(sizes),
        getRunObject: (key) => Effect.succeed(new Uint8Array(sizes.get(key) ?? 0)),
      },
      USER,
      0,
    );
    const chunks = yield* Stream.runCollect(archive.stream);
    return { planned: archive.size, bytes: new Uint8Array(Buffer.concat([...chunks])) };
  });

describe("the limits of an export archive", () => {
  it.effect("count the headers, the names, the text file and the list of files", () =>
    Effect.gen(function* () {
      const objects = Arr.map(Arr.range(1, 3), (index) =>
        storedRun(Str.repeat(index)("r"), 1000, index),
      );
      const { runs } = yield* filesOf(objects);
      const { archives } = yield* listArchives({ runs, missing: [] });
      const size = archives[0]?.bytes ?? 0;
      expect(size).toBeGreaterThan(3000);
      const parts = (bytes: number) =>
        Arr.map(planArchives(runs, { ...NO_LIMIT, bytes }).parts, ({ length }) => length);
      expect(parts(size)).toEqual([3]);
      expect(parts(size - 1)).toEqual([2, 1]);
    }),
  );

  it.effect(
    "give the size of the archive that comes out, but for the ending of damaged files",
    () =>
      Effect.gen(function* () {
        const { bytes, planned } = yield* archiveOf([storedRun("r-1", 1000)]);
        const names = Arr.map(yield* readZipEntries(zipSourceFromBytes(bytes)), ({ path }) => path);
        expect(names).toEqual([
          "README.txt",
          "runs/r-1/original.fit.damaged",
          "runs/r-1/samples.bin.damaged",
          "files-1.json",
        ]);
        // Each of the two names stands in the archive two times.
        expect(bytes.byteLength).toBe(planned + 4 * ".damaged".length);
      }),
  );

  it.effect("split by the number of runs, in the order of the runs", () =>
    Effect.gen(function* () {
      const { runs } = yield* filesOf(
        Arr.map(Arr.range(1, 5), (index) => storedRun(`r-${index}`, 1)),
      );
      const { parts } = planArchives(runs, { ...NO_LIMIT, runs: 2 });
      expect(Arr.map(parts, (part) => Arr.map(part, ({ runId }) => runId))).toEqual([
        ["r-1", "r-2"],
        ["r-3", "r-4"],
        ["r-5"],
      ]);
    }),
  );

  it.effect("give a large run its own archive, and name a run that no ZIP file can hold", () =>
    Effect.gen(function* () {
      const { runs } = yield* filesOf([
        storedRun("small-1", 10),
        storedRun("large", 5000),
        storedRun("too-large", MAX_ZIP_BYTES),
        storedRun("small-2", 10),
      ]);
      const { oversized, parts } = planArchives(runs, { ...NO_LIMIT, bytes: 4500 });
      expect(Arr.map(parts, (part) => Arr.map(part, ({ runId }) => runId))).toEqual([
        ["small-1"],
        ["large"],
        ["small-2"],
      ]);
      expect(oversized).toEqual([{ runId: "too-large", bytes: MAX_ZIP_BYTES }]);
      expect(yield* listArchives({ runs, missing: [] })).toMatchObject({
        oversizedRuns: [{ runId: "too-large", bytes: MAX_ZIP_BYTES }],
      });
    }),
  );

  it.effect("name no run as too large when each run fits", () =>
    Effect.gen(function* () {
      const { runs } = yield* filesOf([storedRun("r-1", 10)]);
      expect(yield* listArchives({ runs, missing: [] })).not.toHaveProperty("oversizedRuns");
    }),
  );
});

describe("the folder of a run", () => {
  it.effect("is the identifier when that is safe on each disk", () =>
    Effect.gen(function* () {
      for (const runId of ["run_1", "fit-2026", "0198c2b0-7a11-7cc3-98c4-dc0c0c07398f"]) {
        expect(yield* runFolder(runId)).toBe(runId);
      }
    }),
  );

  it.effect("is unique without case, and safe on Windows", () =>
    Effect.gen(function* () {
      const runIds = [
        "runa",
        "RunA",
        "RUNA",
        "nul",
        "NUL",
        "com1",
        "a.",
        "a..",
        "a ",
        "..",
        ".",
        "a/../b",
        "a\\b",
        "a:b",
        "ü",
        "é",
        Str.repeat(200)("x"),
        Str.repeat(201)("x"),
      ];
      const folders = yield* Effect.forEach(runIds, runFolder);
      expect(new Set(Arr.map(folders, Str.toLowerCase)).size).toBe(runIds.length);
      for (const folder of folders) {
        expect(folder).toMatch(/^[a-z0-9_-]{1,64}(?:~[0-9a-f]{16})?$/u);
        expect(folder).not.toMatch(/^(?:con|prn|aux|nul|com\d|lpt\d)$/u);
      }
    }),
  );
});

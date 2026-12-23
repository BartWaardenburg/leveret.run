/**
 * The browser side of the Strava export import. The browser reads the ZIP
 * of the export in place: the directory, `activities.csv`, and only the run
 * files. It posts the runs in small batches to `POST /imports/strava`, which
 * parses them and applies the duplicate rule.
 */
import type { ImportStravaResponse, StravaActivityUpload } from "@leveret/contract/Runs";
import { MAX_FIT_BASE64_LENGTH, MAX_STRAVA_BATCH_FILES } from "@leveret/contract/Runs";
import {
  parseStravaActivitiesCsv,
  planStravaArchive,
  STRAVA_ACTIVITIES_CSV,
} from "@leveret/ingest/StravaArchive";
import {
  DAMAGED,
  readZipEntries,
  readZipEntry,
  ZipError,
  type ZipEntry,
  type ZipSource,
} from "@leveret/ingest/Zip";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { HtmlFiles } from "effect/ui/html";
import { bytesToBase64 } from "./base64.ts";

/** The counts of one archive import. */
interface StravaImportTotals {
  readonly imported: number;
  readonly skipped: number;
  readonly failed: number;
}

/** The largest activity file that fits in `MAX_FIT_BASE64_LENGTH` once encoded. */
const MAX_FILE_BYTES = (MAX_FIT_BASE64_LENGTH / 4) * 3;

/** The most file bytes in one request, so a batch stays well under the Worker body limit. */
const MAX_BATCH_BYTES = 24 * 1024 * 1024;

/** Random access to a chosen file, one slice at a time. */
export const fileZipSource = (file: Blob): ZipSource => ({
  size: file.size,
  read: (offset, length) =>
    offset < 0 || offset + length > file.size
      ? Effect.fail(new ZipError({ message: DAMAGED }))
      : HtmlFiles.readAsBytes(file.slice(offset, offset + length)).pipe(
          Effect.mapError(
            () => new ZipError({ message: "The browser cannot read the file. Choose it again." }),
          ),
        ),
});

interface PlannedUpload {
  readonly entry: ZipEntry;
  readonly activity: Omit<StravaActivityUpload, "dataBase64">;
}

type PostActivities<E> = (
  activities: ReadonlyArray<StravaActivityUpload>,
) => Effect.Effect<ImportStravaResponse, E>;

/** Splits uploads into batches by file count and by size. */
export const stravaBatches = <A extends { readonly entry: { readonly uncompressedSize: number } }>(
  uploads: ReadonlyArray<A>,
): ReadonlyArray<ReadonlyArray<A>> => {
  const batches: Array<Array<A>> = [];
  let current: Array<A> = [];
  let bytes = 0;
  for (const upload of uploads) {
    const size = upload.entry.uncompressedSize;
    if (
      current.length === MAX_STRAVA_BATCH_FILES ||
      (current.length > 0 && bytes + size > MAX_BATCH_BYTES)
    ) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(upload);
    bytes += size;
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
};

const UTF8 = new TextDecoder("utf-8");

const addTotals = (a: StravaImportTotals, b: StravaImportTotals): StravaImportTotals => ({
  imported: a.imported + b.imported,
  skipped: a.skipped + b.skipped,
  failed: a.failed + b.failed,
});

/** Reads `activities.csv`, or gives null when the export has no such file. */
const readActivities = (source: ZipSource, csv: ZipEntry | undefined) =>
  csv === undefined
    ? Effect.succeed(null)
    : Effect.map(readZipEntry(source, csv), (bytes) =>
        parseStravaActivitiesCsv(UTF8.decode(bytes)),
      );

/** The run files to post, and the count of run files that are too large to post. */
const plannedUploads = (
  plan: ReturnType<typeof planStravaArchive>,
  byPath: ReadonlyMap<string, ZipEntry>,
): { readonly uploads: ReadonlyArray<PlannedUpload>; readonly tooLarge: number } => {
  const uploads: Array<PlannedUpload> = [];
  let tooLarge = 0;
  for (const item of plan) {
    const entry = item.kind === "upload" ? byPath.get(item.path) : undefined;
    if (item.kind !== "upload" || entry === undefined) {
      continue;
    }
    if (entry.uncompressedSize > MAX_FILE_BYTES) {
      tooLarge += 1;
      continue;
    }
    uploads.push({
      entry,
      activity: {
        path: item.path,
        ...(item.activityId === null ? {} : { activityId: item.activityId }),
        ...(item.name === null ? {} : { name: item.name }),
        ...(item.activityType === null ? {} : { activityType: item.activityType }),
      },
    });
  }
  return { uploads, tooLarge };
};

/** Posts one batch. A batch that the API refuses counts as failed in full. */
const postBatch = <E>(
  source: ZipSource,
  batch: ReadonlyArray<PlannedUpload>,
  post: PostActivities<E>,
): Effect.Effect<StravaImportTotals, ZipError> =>
  Effect.gen(function* () {
    const payload = yield* Effect.forEach(batch, ({ entry, activity }) =>
      Effect.map(readZipEntry(source, entry), (bytes) => ({
        ...activity,
        dataBase64: bytesToBase64(bytes),
      })),
    );
    const response = yield* Effect.result(post(payload));
    return response._tag === "Failure"
      ? { imported: 0, skipped: 0, failed: batch.length }
      : {
          imported: response.success.imported,
          skipped: response.success.skipped,
          failed: response.success.failed,
        };
  });

/**
 * Imports the runs of a Strava export. A file that is too large, or a batch
 * that the API refuses, counts as failed; the other batches still go.
 */
export const importStravaArchive = <E>(
  source: ZipSource,
  post: PostActivities<E>,
): Effect.Effect<StravaImportTotals, ZipError> =>
  Effect.gen(function* () {
    const entries = yield* readZipEntries(source);
    const byPath = new Map(Arr.map(entries, (entry): [string, ZipEntry] => [entry.path, entry]));
    const activities = yield* readActivities(source, byPath.get(STRAVA_ACTIVITIES_CSV));
    const plan = planStravaArchive(activities, Arr.fromIterable(byPath.keys()));
    if (plan.length === 0) {
      return yield* new ZipError({
        message: "The ZIP has no activities. Choose the ZIP of a Strava export.",
      });
    }
    const { uploads, tooLarge } = plannedUploads(plan, byPath);
    const local: StravaImportTotals = {
      imported: 0,
      skipped: Arr.filter(plan, (item) => item.kind === "skipped").length,
      failed: Arr.filter(plan, (item) => item.kind === "failed").length + tooLarge,
    };
    const posted = yield* Effect.forEach(stravaBatches(uploads), (batch) =>
      postBatch(source, batch, post),
    );
    return Arr.reduce(posted, local, addTotals);
  });

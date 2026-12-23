/**
 * The browser side of the Strava export import. The browser reads the ZIP
 * of the export in place: the directory, `activities.csv`, and only the run
 * files. It posts the runs in small batches to `POST /imports/strava`, which
 * parses them and applies the duplicate rule.
 */
import { ForbiddenError, TooManyRequestsError, Unauthorized } from "@leveret/contract/Errors";
import type { ImportStravaResponse, StravaActivityUpload } from "@leveret/contract/Runs";
import {
  MAX_FIT_BASE64_LENGTH,
  MAX_STRAVA_BATCH_BASE64_LENGTH,
  MAX_STRAVA_BATCH_FILES,
} from "@leveret/contract/Runs";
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
import * as HttpClientError from "effect/http/HttpClientError";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { HtmlFiles } from "effect/ui/html";
import { bytesToBase64 } from "./base64.ts";
import { ApiUnavailable } from "./leveret.ts";

/**
 * What an archive import did until now. `total` counts each activity of the
 * export: the skipped ones and the failed ones too.
 */
export const StravaReport = Schema.Struct({
  total: Schema.Int,
  imported: Schema.Int,
  skipped: Schema.Int,
  failures: Schema.Array(Schema.Struct({ path: Schema.String, reason: Schema.String })),
  /** Why the import ended before the last file, or `null`. */
  stop: Schema.NullOr(Schema.String),
});

export type StravaReport = typeof StravaReport.Type;

type Failure = StravaReport["failures"][number];

/** The number of activities with a result. It is below `total` while the import runs, after a cancel and after a stop. */
export const settledCount = ({ imported, skipped, failures }: StravaReport): number =>
  imported + skipped + failures.length;

/** The largest activity file that fits in `MAX_FIT_BASE64_LENGTH` once encoded. */
const MAX_FILE_BYTES = (MAX_FIT_BASE64_LENGTH / 4) * 3;

/** The most file bytes in one request, matching `MAX_STRAVA_BATCH_BASE64_LENGTH` once encoded. */
const MAX_BATCH_BYTES = (MAX_STRAVA_BATCH_BASE64_LENGTH / 4) * 3;

/** The message of a chosen file that is moved, changed or deleted on the disk. */
export const UNREADABLE = "The browser cannot read the file. Choose it again.";

/** Random access to a chosen file, one slice at a time. */
export const fileZipSource = (file: Blob): ZipSource => ({
  size: file.size,
  read: (offset, length) =>
    offset < 0 || offset + length > file.size
      ? Effect.fail(new ZipError({ message: DAMAGED }))
      : HtmlFiles.readAsBytes(file.slice(offset, offset + length)).pipe(
          Effect.mapError(() => new ZipError({ message: UNREADABLE })),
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

/** Reads `activities.csv`, or gives null when the export has no such file. */
const readActivities = (source: ZipSource, csv: ZipEntry | undefined) =>
  csv === undefined
    ? Effect.succeed(null)
    : Effect.map(readZipEntry(source, csv), (bytes) =>
        parseStravaActivitiesCsv(UTF8.decode(bytes)),
      );

/** The run files to post, and the run files that are too large to post. */
const plannedUploads = (
  plan: ReturnType<typeof planStravaArchive>,
  byPath: ReadonlyMap<string, ZipEntry>,
): {
  readonly uploads: ReadonlyArray<PlannedUpload>;
  readonly tooLarge: ReadonlyArray<Failure>;
} => {
  const uploads: Array<PlannedUpload> = [];
  const tooLarge: Array<Failure> = [];
  for (const item of plan) {
    const entry = item.kind === "upload" ? byPath.get(item.path) : undefined;
    if (item.kind !== "upload" || entry === undefined) {
      continue;
    }
    if (entry.uncompressedSize > MAX_FILE_BYTES) {
      tooLarge.push({ path: item.path, reason: "Larger than 12 MB" });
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

/** Why the API did not take a request, and what the import does with the other files. */
interface Refusal {
  readonly reason: string;
  /**
   * `split`: a smaller request can save the good files. `continue`: the server gave
   * no answer, and the next request can succeed. `stop`: no later request of
   * this import can succeed.
   */
  readonly next: "split" | "continue" | "stop";
}

const SESSION_ENDED: Refusal = { reason: "Signed out", next: "stop" };
const RATE_LIMITED: Refusal = { reason: "Too many requests", next: "stop" };
const NO_SERVER: Refusal = { reason: "No answer", next: "continue" };
const NOT_ACCEPTED: Refusal = { reason: "Not accepted", next: "split" };

/** The number of requests in a row without an answer that ends an import. */
const MAX_LOST_ANSWERS = 3;

/** The refusals of the statuses that tell nothing about the files. */
const STATUS_REFUSALS: ReadonlyMap<number, Refusal> = new Map([
  [401, SESSION_ENDED],
  [403, SESSION_ENDED],
  [429, RATE_LIMITED],
  [502, NO_SERVER],
  [503, NO_SERVER],
  [504, NO_SERVER],
]);

const isSessionError = Schema.is(Schema.Union([Unauthorized, ForbiddenError]));

const refusalOf = (error: unknown): Refusal => {
  if (isSessionError(error)) {
    return SESSION_ENDED;
  }
  if (Schema.is(TooManyRequestsError)(error)) {
    return RATE_LIMITED;
  }
  if (HttpClientError.isHttpClientError(error)) {
    return error.response === undefined
      ? NO_SERVER
      : (STATUS_REFUSALS.get(error.response.status) ?? NOT_ACCEPTED);
  }
  return Schema.is(ApiUnavailable)(error) ? NO_SERVER : NOT_ACCEPTED;
};

/** What one request did. A file without a result is in no count. */
interface Outcome {
  readonly imported: number;
  readonly skipped: number;
  readonly failures: ReadonlyArray<Failure>;
  readonly stop: string | null;
  /** The files that go again, each in its own request. */
  readonly again: ReadonlyArray<PlannedUpload>;
  /** `null` when no request went to the server. */
  readonly answered: boolean | null;
}

const NOTHING: Outcome = {
  imported: 0,
  skipped: 0,
  failures: [],
  stop: null,
  again: [],
  answered: null,
};

/** The files of one request. `again` tells that a refused request held them before. */
interface Send {
  readonly uploads: ReadonlyArray<PlannedUpload>;
  readonly again: boolean;
}

/** The failure text of a file in the list. `DAMAGED` tells how to correct a whole archive, not one file. */
const entryReason = ({ message }: ZipError): string =>
  message === DAMAGED ? "Damaged or incomplete" : message;

/**
 * The outcome of an answer. A request can store its runs and lose its answer.
 * The runs are then duplicates when they go again, but this import stored them.
 */
const stored = (
  { imported, skipped, results }: ImportStravaResponse,
  again: boolean,
): Partial<Outcome> => {
  const before = again ? Arr.filter(results, ({ status }) => status === "duplicate").length : 0;
  return {
    imported: imported + before,
    skipped: skipped - before,
    failures: Arr.map(
      Arr.filter(results, ({ status }) => status === "failed"),
      ({ path, reason }) => ({ path, reason: reason ?? NOT_ACCEPTED.reason }),
    ),
  };
};

/** The outcome of a request that the API did not take. */
const refused = (
  { reason, next }: Refusal,
  uploads: ReadonlyArray<PlannedUpload>,
): Partial<Outcome> => {
  if (next === "stop") {
    return { stop: reason };
  }
  return next === "split" && uploads.length > 1
    ? { again: uploads }
    : {
        failures: Arr.map(uploads, ({ activity }) => ({ path: activity.path, reason })),
        answered: next !== "continue",
      };
};

/** The files of a request that the archive gives, and the files that do not read. */
interface ReadFiles {
  readonly uploads: ReadonlyArray<PlannedUpload>;
  readonly files: ReadonlyArray<StravaActivityUpload>;
  readonly failures: ReadonlyArray<Failure>;
}

/** Reads the files of a request. It fails only when the browser cannot read the archive any more. */
const readFiles = (
  source: ZipSource,
  uploads: ReadonlyArray<PlannedUpload>,
): Effect.Effect<ReadFiles, ZipError> =>
  Effect.gen(function* () {
    const good: Array<PlannedUpload> = [];
    const files: Array<StravaActivityUpload> = [];
    const failures: Array<Failure> = [];
    for (const upload of uploads) {
      const { entry, activity } = upload;
      const bytes = yield* Effect.result(readZipEntry(source, entry));
      if (bytes._tag === "Success") {
        good.push(upload);
        files.push({ ...activity, dataBase64: bytesToBase64(bytes.success) });
      } else if (bytes.failure.message === UNREADABLE) {
        return yield* bytes.failure;
      } else {
        failures.push({ path: activity.path, reason: entryReason(bytes.failure) });
      }
    }
    return { uploads: good, files, failures };
  });

/** Reads and posts the files of one request. A file that does not read fails alone. */
const sendFiles = <E>(
  source: ZipSource,
  { uploads, again }: Send,
  post: PostActivities<E>,
): Effect.Effect<Outcome> =>
  Effect.gen(function* () {
    const read = yield* readFiles(source, uploads);
    if (read.files.length === 0) {
      return { ...NOTHING, failures: read.failures };
    }
    const posted = yield* Effect.match(post(read.files), {
      onSuccess: (response) => stored(response, again),
      onFailure: (error) => refused(refusalOf(error), read.uploads),
    });
    return {
      ...NOTHING,
      answered: true,
      ...posted,
      failures: [...read.failures, ...(posted.failures ?? [])],
    };
  }).pipe(Effect.catch(({ message }) => Effect.succeed({ ...NOTHING, stop: message })));

/** The report before the first request: the activities that the import does not send. */
const firstReport = (
  plan: ReturnType<typeof planStravaArchive>,
  tooLarge: ReadonlyArray<Failure>,
): StravaReport => ({
  total: plan.length,
  imported: 0,
  skipped: Arr.filter(plan, (item) => item.kind === "skipped").length,
  failures: [
    ...Arr.map(
      Arr.filter(plan, (item) => item.kind === "failed"),
      ({ path, reason }) => ({ path, reason }),
    ),
    ...tooLarge,
  ],
  stop: null,
});

/** The number of requests in a row without an answer after one more request. */
const lostAfter = (lost: number, { answered }: Outcome): number => {
  if (answered === null) {
    return lost;
  }
  return answered ? 0 : lost + 1;
};

/** The report after one more request. */
const reportAfter = (
  report: StravaReport,
  { imported, skipped, failures }: Outcome,
  stop: string | null,
): StravaReport => ({
  total: report.total,
  imported: report.imported + imported,
  skipped: report.skipped + skipped,
  failures: [...report.failures, ...failures],
  stop,
});

/** How a page follows and ends an import. */
interface ImportControls {
  /** Runs with the first plan, and after each request. */
  readonly onProgress: (report: StravaReport) => Effect.Effect<void>;
  /** `true` when the runner cancelled. The import asks between two requests, so each sent file has a result. */
  readonly isCancelled: Effect.Effect<boolean>;
}

const NO_CONTROLS: ImportControls = {
  onProgress: () => Effect.void,
  isCancelled: Effect.succeed(false),
};

/**
 * Imports the runs of a Strava export. A file that is too large, that does
 * not read, or that the API refuses fails alone; the other files still go.
 *
 * The import stops, and `stop` holds the reason, after the end of the session,
 * after a rate limit, after `MAX_LOST_ANSWERS` requests in a row without an
 * answer, and when the browser cannot read the archive any more. The files
 * that did not go then have no result.
 */
export const importStravaArchive = <E>(
  source: ZipSource,
  post: PostActivities<E>,
  { onProgress, isCancelled }: ImportControls = NO_CONTROLS,
): Effect.Effect<StravaReport, ZipError> =>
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
    let report = firstReport(plan, tooLarge);
    yield* onProgress(report);
    let waiting: ReadonlyArray<Send> = Arr.map(stravaBatches(uploads), (batch) => ({
      uploads: batch,
      again: false,
    }));
    let lost = 0;
    while (Arr.isReadonlyArrayNonEmpty(waiting) && report.stop === null && !(yield* isCancelled)) {
      const outcome: Outcome = yield* sendFiles(source, waiting[0], post);
      waiting = [
        ...Arr.map(outcome.again, (upload) => ({ uploads: [upload], again: true })),
        ...waiting.slice(1),
      ];
      lost = lostAfter(lost, outcome);
      // After the last file nothing is left to stop.
      const unanswered = lost === MAX_LOST_ANSWERS && waiting.length > 0;
      report = reportAfter(report, outcome, unanswered ? NO_SERVER.reason : outcome.stop);
      yield* onProgress(report);
    }
    return report;
  });

/** The file name at the end of an archive path. */
export const baseName = (path: string): string =>
  Option.getOrElse(Arr.last(Str.split("/")(path)), () => path);

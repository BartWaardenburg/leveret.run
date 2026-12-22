/**
 * The bulk export of Strava: `activities.csv` with one row per activity, and
 * an `activities/` folder with the original file of each activity. This
 * module reads the CSV and decides which files to import. It imports no FIT
 * parser, so the browser can use it to plan an upload.
 */
import * as Arr from "effect/Array";
import * as Result from "effect/Result";
import * as Str from "effect/String";

/** One row of `activities.csv`. `filename` is the path of the activity file, or `null` for a manual entry. */
export interface StravaActivity {
  readonly activityId: string;
  readonly date: string;
  readonly name: string;
  readonly activityType: string;
  readonly filename: string | null;
}

/** The decision for one activity of an archive: upload its file, or report why not. */
export type StravaPlanItem =
  | {
      readonly kind: "upload";
      readonly path: string;
      readonly activityId: string | null;
      readonly name: string | null;
      readonly activityType: string | null;
    }
  | { readonly kind: "skipped"; readonly path: string; readonly reason: string }
  | { readonly kind: "failed"; readonly path: string; readonly reason: string };

/** The path of the activity list in a Strava export. */
export const STRAVA_ACTIVITIES_CSV = "activities.csv";

/** The file endings that the import reads. */
const SUPPORTED_ENDINGS: ReadonlyArray<string> = [".fit", ".fit.gz", ".gpx", ".gpx.gz"];

/** The Strava activity types that are runs, without spaces and in lower case. */
const RUN_TYPES: ReadonlySet<string> = new Set(["run", "trailrun", "virtualrun"]);

/** `true` when a Strava activity type is a run, for example `Run` or `Trail Run`. */
export const isStravaRunType = (activityType: string): boolean =>
  RUN_TYPES.has(Str.toLowerCase(Str.replace(/\s+/gu, "")(activityType)));

/** `true` when the import can read the file at `path`. */
export const isSupportedActivityFile = (path: string): boolean => {
  const lower = Str.toLowerCase(path);
  return Arr.some(SUPPORTED_ENDINGS, (ending) => Str.endsWith(ending)(lower));
};

/**
 * One CSV field and the delimiter after it: a quoted field (group 1) or a
 * plain field (group 2), then a comma, a line break, or the end (group 3).
 * The sticky flag stops the match at the first malformed field.
 */
const CSV_FIELD = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\n|\r|$)/gy;

/** Splits CSV text into rows of fields (RFC 4180: quoted fields, doubled quotes, CRLF or LF). */
export const parseCsv = (text: string): ReadonlyArray<ReadonlyArray<string>> => {
  const body = Str.startsWith("\uFEFF")(text) ? Str.slice(1)(text) : text;
  const rows: Array<ReadonlyArray<string>> = [];
  let row: Array<string> = [];
  for (const [, quoted, plain = "", delimiter = ""] of Str.matchAll(CSV_FIELD)(body)) {
    row.push(quoted === undefined ? plain : Str.replaceAll('""', '"')(quoted));
    if (delimiter !== ",") {
      rows.push(row);
      row = [];
    }
    if (delimiter === "") {
      break;
    }
  }
  return Arr.filter(rows, (cells) => !(cells.length === 1 && cells[0] === ""));
};

/**
 * Reads the rows of `activities.csv`. A Strava export repeats some column
 * names, so each field comes from the first column with its name.
 */
export const parseStravaActivitiesCsv = (text: string): ReadonlyArray<StravaActivity> => {
  const [header, ...rows] = parseCsv(text);
  if (header === undefined) {
    return [];
  }
  const column = (name: string): number => header.indexOf(name);
  const idColumn = column("Activity ID");
  const dateColumn = column("Activity Date");
  const nameColumn = column("Activity Name");
  const typeColumn = column("Activity Type");
  const fileColumn = column("Filename");
  const cell = (row: ReadonlyArray<string>, index: number): string =>
    index < 0 ? "" : Str.trim(row[index] ?? "");
  return Arr.filterMap(rows, (row) => {
    const activityId = cell(row, idColumn);
    if (activityId === "") {
      return Result.failVoid;
    }
    const filename = cell(row, fileColumn);
    return Result.succeed({
      activityId,
      date: cell(row, dateColumn),
      name: cell(row, nameColumn),
      activityType: cell(row, typeColumn),
      filename: filename === "" ? null : filename,
    });
  });
};

/**
 * Decides which files of an archive to upload. With `activities.csv`, each
 * run row with a readable file becomes an upload, and other rows report a
 * reason. Without it, each readable file under `activities/` is an upload.
 */
export const planStravaArchive = (
  activities: ReadonlyArray<StravaActivity> | null,
  paths: ReadonlyArray<string>,
): ReadonlyArray<StravaPlanItem> => {
  const available = new Set(paths);
  if (activities === null) {
    return Arr.map(
      Arr.filter(
        paths,
        (path) => Str.startsWith("activities/")(path) && isSupportedActivityFile(path),
      ),
      (path): StravaPlanItem => ({
        kind: "upload",
        path,
        activityId: null,
        name: null,
        activityType: null,
      }),
    );
  }
  return Arr.map(activities, (activity): StravaPlanItem => {
    const path = activity.filename ?? `activity ${activity.activityId}`;
    if (!isStravaRunType(activity.activityType)) {
      return { kind: "skipped", path, reason: `${activity.activityType} is not a run.` };
    }
    if (activity.filename === null) {
      return { kind: "skipped", path, reason: "A manual entry has no activity file." };
    }
    if (!available.has(activity.filename)) {
      return { kind: "failed", path, reason: "The file is missing from the archive." };
    }
    if (!isSupportedActivityFile(activity.filename)) {
      return { kind: "failed", path, reason: "Only FIT and GPX files can be imported." };
    }
    return {
      kind: "upload",
      path: activity.filename,
      activityId: activity.activityId,
      name: activity.name === "" ? null : activity.name,
      activityType: activity.activityType,
    };
  });
};

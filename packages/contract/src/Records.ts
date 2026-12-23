/**
 * Best Efforts records document shared across the API Worker, web app, and Swift clients.
 */
import * as Schema from "effect/Schema";
import { UnreadableIds } from "./Lists.ts";
import { RUN_DOCUMENT_VERSION } from "./Runs.ts";

const Version = Schema.Literal(RUN_DOCUMENT_VERSION).check(Schema.isInt());
const NullableNumber = Schema.NullOr(Schema.Finite);
const IsoDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));

/** One ranked Best Effort achievement at a standard distance. */
export const BestEffortRecord = Schema.Struct({
  distanceM: Schema.Int,
  runId: Schema.NonEmptyString,
  elapsedSeconds: Schema.Finite,
  date: IsoDate,
  avgPower: NullableNumber,
  avgHr: NullableNumber,
}).annotate({ identifier: "BestEffortRecord" });

export type BestEffortRecord = typeof BestEffortRecord.Type;

/** All-time and current-year Best Efforts for one standard distance. */
export const DistanceRecords = Schema.Struct({
  distanceM: Schema.Int,
  allTime: Schema.Array(BestEffortRecord),
  currentYear: Schema.Array(BestEffortRecord),
  /** The runs with a time at this distance that the server could not read. It can be a record. */
  unreadableIds: UnreadableIds,
}).annotate({ identifier: "DistanceRecords" });

export type DistanceRecords = typeof DistanceRecords.Type;

/** Best Efforts records response returned by `GET /records`. */
export const RecordsDocument = Schema.Struct({
  version: Version,
  year: Schema.Int,
  distances: Schema.Array(DistanceRecords),
  /** The runs with a time that the server could not read, at a distance that is not in the report. */
  unreadableIds: UnreadableIds,
  /** The change number of the store at this read, as in `FitnessReportDocument`. */
  changeSeq: Schema.optionalKey(Schema.Int),
}).annotate({ identifier: "RecordsDocument" });

export type RecordsDocument = typeof RecordsDocument.Type;

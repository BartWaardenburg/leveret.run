/**
 * Account lifecycle schemas: active sessions, data export archive, and
 * scheduled deletion (ADR 0009, ADR 0012).
 */
import * as Schema from "effect/Schema";
import {
  ExportArchive,
  ExportedCriticalPower,
  ExportedCriticalPowerSetting,
  ExportedPlan,
  ExportedPrediction,
  ExportedRemovedRun,
  ExportedRun,
  ExportedScheduledRun,
  ExportedStretch,
  ExportedWorkout,
  OversizedRun,
  UnreadableRow,
} from "./AccountExport.ts";
import { SessionScope } from "./Auth.ts";
import { SavedRoute } from "./Routes.ts";
import { TrashedRun } from "./Runs.ts";
import { UserSettings } from "./Settings.ts";
import { Shoe } from "./Shoes.ts";
import { EpochMillis } from "./Time.ts";

/** Version of account lifecycle documents. */
export const ACCOUNT_DOCUMENT_VERSION = 1;

const Version = Schema.Literal(ACCOUNT_DOCUMENT_VERSION).check(Schema.isInt());

/** ISO-8601 UTC timestamp string (for example `2026-12-31T00:00:00.000Z`). */
export const IsoDateTime = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u),
).annotate({ identifier: "IsoDateTime" });

export type IsoDateTime = typeof IsoDateTime.Type;

/** One active web, phone, or watch session belonging to the signed-in user. */
export const AccountSession = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  scope: SessionScope,
  createdAt: EpochMillis,
  lastSeenAt: EpochMillis,
  /** The end of the session. An older server does not send it. */
  expiresAt: Schema.optionalKey(EpochMillis),
  current: Schema.Boolean,
}).annotate({ identifier: "AccountSession" });

export type AccountSession = typeof AccountSession.Type;

/** Response returned by `GET /account/sessions`. */
export const AccountSessionsDocument = Schema.Struct({
  version: Version,
  sessions: Schema.Array(AccountSession),
}).annotate({ identifier: "AccountSessionsDocument" });

export type AccountSessionsDocument = typeof AccountSessionsDocument.Type;

/** Response returned by `DELETE /account/sessions/:sessionId`. */
export const RevokeSessionResponse = Schema.Struct({
  version: Version,
  revokedSessionId: Schema.NonEmptyString,
}).annotate({ identifier: "RevokeSessionResponse" });

export type RevokeSessionResponse = typeof RevokeSessionResponse.Type;

/** Structured JSON archive of all user data returned by `GET /account/export`. */
export const AccountExportDocument = Schema.Struct({
  version: Version,
  exportedAt: IsoDateTime,
  settings: UserSettings,
  shoes: Schema.Array(Shoe),
  routes: Schema.Array(SavedRoute),
  stretches: Schema.Array(ExportedStretch),
  plan: Schema.NullOr(ExportedPlan),
  runs: Schema.Array(ExportedRun),
  /** The runs that the runner deleted and that a restore can bring back. The archives lack their files. */
  trashedRuns: Schema.optionalKey(Schema.Array(TrashedRun)),
  /** The saved workouts with the deleted ones. */
  workouts: Schema.Array(ExportedWorkout),
  scheduledRuns: Schema.Array(ExportedScheduledRun),
  /** The scheduled runs that the runner deleted and that the server can still bring back. */
  removedScheduledRuns: Schema.optionalKey(Schema.Array(ExportedRemovedRun)),
  /**
   * The stored predictions for each distance, oldest first. The archive of
   * an older server has none.
   */
  predictions: Schema.optionalKey(Schema.Array(ExportedPrediction)),
  /** The critical power after each run, oldest first. */
  criticalPowerHistory: Schema.optionalKey(Schema.Array(ExportedCriticalPower)),
  criticalPowerSettings: Schema.optionalKey(Schema.Array(ExportedCriticalPowerSetting)),
  /** The ZIP archives with the files of the runs. */
  archives: Schema.optionalKey(Schema.Array(ExportArchive)),
  /** Absent when the archives hold the files of each run. */
  oversizedRuns: Schema.optionalKey(Schema.Array(OversizedRun)),
  /** The stored rows that are not in the export. */
  unreadable: Schema.optionalKey(Schema.Array(UnreadableRow)),
}).annotate({ identifier: "AccountExportDocument" });

export type AccountExportDocument = typeof AccountExportDocument.Type;

/** Item counts affected by scheduled account deletion. */
export const AccountDeletionCounts = Schema.Struct({
  runs: Schema.Int,
  routes: Schema.Int,
  stretches: Schema.Int,
  shoes: Schema.Int,
  /** The saved workouts without the deleted ones. */
  workouts: Schema.Int,
  scheduledRuns: Schema.Int,
  sessions: Schema.Int,
}).annotate({ identifier: "AccountDeletionCounts" });

export type AccountDeletionCounts = typeof AccountDeletionCounts.Type;

/** Scheduled account deletion state returned by `GET/POST/DELETE /account/deletion`. */
export const AccountDeletionStatus = Schema.Struct({
  version: Version,
  scheduledFor: Schema.NullOr(IsoDateTime),
  counts: AccountDeletionCounts,
}).annotate({ identifier: "AccountDeletionStatus" });

export type AccountDeletionStatus = typeof AccountDeletionStatus.Type;

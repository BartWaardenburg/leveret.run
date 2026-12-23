/**
 * Per-user preferences and Critical Power mode settings shared across
 * the API Worker, web app, and Swift clients.
 */
import * as Schema from "effect/Schema";
import { PowerSource } from "./Recording.ts";
import { RUN_DOCUMENT_VERSION } from "./Runs.ts";

const Version = Schema.Literal(RUN_DOCUMENT_VERSION).check(Schema.isInt());
const PositiveWatts = Schema.Finite.check(Schema.isGreaterThan(0));

/** Preferred distance display unit. */
export const DistanceUnit = Schema.Literals(["km", "mi"]).annotate({
  identifier: "DistanceUnit",
});

export type DistanceUnit = typeof DistanceUnit.Type;

/** Preferred running power display unit. */
export const PowerDisplay = Schema.Literals(["watts", "percent_cp"]).annotate({
  identifier: "PowerDisplay",
});

export type PowerDisplay = typeof PowerDisplay.Type;

/** Preferred temperature display unit. */
export const TempUnit = Schema.Literals(["c", "f"]).annotate({
  identifier: "TempUnit",
});

export type TempUnit = typeof TempUnit.Type;

/** Supported power smoothing window lengths in seconds. */
export const PowerSmoothingSec = Schema.Literals([3, 10, 30]).annotate({
  identifier: "PowerSmoothingSec",
});

export type PowerSmoothingSec = typeof PowerSmoothingSec.Type;

/** Critical Power resolution mode. */
export const CpMode = Schema.Literals(["auto", "manual"]).annotate({
  identifier: "CpMode",
});

export type CpMode = typeof CpMode.Type;

/**
 * The power source whose runs give the critical power, the zones and the
 * prediction. `auto` takes the source with the most recent runs.
 */
export const PowerSourceMode = Schema.Literals(["auto", "pod", "watch"]).annotate({
  identifier: "PowerSourceMode",
});

export type PowerSourceMode = typeof PowerSourceMode.Type;

/** The lowest manual critical power that the server accepts, in watts. */
export const MIN_MANUAL_CP_WATTS = 50;

/** The highest manual critical power that the server accepts, in watts. */
export const MAX_MANUAL_CP_WATTS = 1000;

/** The number of boundaries between the power zones. */
export const ZONE_BOUNDARY_COUNT = 4;

/** The lowest zone boundary in percent of CP. */
export const MIN_ZONE_BOUNDARY_PCT = 40;

/** The highest zone boundary in percent of CP. */
export const MAX_ZONE_BOUNDARY_PCT = 130;

/** The zone boundaries of a runner who never changed them, in percent of CP. */
export const DEFAULT_ZONE_BOUNDARIES_PCT: ReadonlyArray<number> = [75, 85, 93, 100];

/** Stored per-user preferences and CP configuration. */
export const UserSettings = Schema.Struct({
  distanceUnit: DistanceUnit,
  powerDisplay: PowerDisplay,
  tempUnit: TempUnit,
  powerSmoothingSec: PowerSmoothingSec,
  autoPauseEasy: Schema.Boolean,
  cpMode: CpMode,
  manualCpWatts: Schema.NullOr(PositiveWatts),
  /** The power source whose scale the manual value has. Absent when no run told it. */
  manualCpSource: Schema.optionalKey(PowerSource),
  /** An older server does not send it. */
  powerSourceMode: Schema.optionalKey(PowerSourceMode),
  /** The IANA name of the time zone that gives "today" and the day of a run. */
  timeZone: Schema.NonEmptyString,
  /** The four boundaries between the five power zones in percent of CP, in rising order. */
  zoneBoundariesPct: Schema.Array(Schema.Finite),
  /** The number of the last change by the runner. A change of only the time zone keeps it. */
  changeSeq: Schema.Int,
}).annotate({ identifier: "UserSettings" });

export type UserSettings = typeof UserSettings.Type;

/** Settings response returned by `GET /settings` and `PATCH /settings`. */
export const SettingsDocument = Schema.Struct({
  version: Version,
  settings: UserSettings,
}).annotate({ identifier: "SettingsDocument" });

export type SettingsDocument = typeof SettingsDocument.Type;

/** Partial update request for `PATCH /settings`. */
export const UpdateSettingsRequest = Schema.Struct({
  distanceUnit: Schema.optional(DistanceUnit),
  powerDisplay: Schema.optional(PowerDisplay),
  tempUnit: Schema.optional(TempUnit),
  powerSmoothingSec: Schema.optional(PowerSmoothingSec),
  autoPauseEasy: Schema.optional(Schema.Boolean),
  cpMode: Schema.optional(CpMode),
  /** From `MIN_MANUAL_CP_WATTS` to `MAX_MANUAL_CP_WATTS`, else 400. `null` removes the value. */
  manualCpWatts: Schema.optional(Schema.NullOr(PositiveWatts)),
  /** The power source of the manual value. Without it, a new value gets the active source. */
  manualCpSource: Schema.optional(PowerSource),
  powerSourceMode: Schema.optional(PowerSourceMode),
  /** A name that the server does not know gives 400. */
  timeZone: Schema.optional(Schema.NonEmptyString),
  /** Four values from `MIN_ZONE_BOUNDARY_PCT` to `MAX_ZONE_BOUNDARY_PCT` in rising order, else 400. */
  zoneBoundariesPct: Schema.optional(Schema.Array(Schema.Finite)),
  /**
   * The `changeSeq` of the settings that the change starts from. Another stored
   * number conflicts, unless the settings already hold the values. Absent: the
   * write always replaces. A change of only the time zone keeps the number, so
   * the number does not protect the zone: the last zone that arrives stays.
   */
  baseChangeSeq: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
}).annotate({ identifier: "UpdateSettingsRequest" });

export type UpdateSettingsRequest = typeof UpdateSettingsRequest.Type;

/**
 * Personal Stretch definitions and attempt history schemas shared across
 * the API Worker, web app, and Swift clients.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { IncompleteIds, UnreadableIds } from "./Lists.ts";
import { RUN_DOCUMENT_VERSION } from "./Runs.ts";
import { EntityId } from "./Workouts.ts";

const BaseChangeSeq = Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)));
const Version = Schema.Literal(RUN_DOCUMENT_VERSION).check(Schema.isInt());
const NullableNumber = Schema.NullOr(Schema.Finite);
/** The generated Swift types leave out a key that has no value. */
const NullWhenAbsent = NullableNumber.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)));
const NonNegative = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const Positive = Schema.Finite.check(Schema.isGreaterThan(0));
const IsoDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));

/** One recorded attempt on a Personal Stretch with normalized W/bpm efficiency. */
export const StretchAttempt = Schema.Struct({
  id: Schema.NonEmptyString,
  stretchId: Schema.NonEmptyString,
  runId: Schema.NonEmptyString,
  date: IsoDate,
  elapsedSeconds: Positive,
  averagePowerW: NullableNumber,
  averageHeartRateBpm: NullableNumber,
  efficiencyWPerBpm: NullableNumber,
  /** The start in seconds of the recording. Absent for an attempt that a client gave. */
  startSec: Schema.optionalKey(NonNegative),
}).annotate({ identifier: "StretchAttempt" });

export type StretchAttempt = typeof StretchAttempt.Type;

/** Optional initial attempt supplied when creating a Personal Stretch. */
export const CreateStretchAttemptInput = Schema.Struct({
  runId: Schema.NonEmptyString,
  date: IsoDate,
  elapsedSeconds: Positive,
  averagePowerW: NullWhenAbsent,
  averageHeartRateBpm: NullWhenAbsent,
}).annotate({ identifier: "CreateStretchAttemptInput" });

export type CreateStretchAttemptInput = typeof CreateStretchAttemptInput.Type;

/**
 * How far the search for attempts is.
 *
 * - `none`: the stretch has no line, so no run can match it.
 * - `pending`: some runs still wait for the search.
 * - `done`: the attempts are complete.
 */
export const StretchMatching = Schema.Literals(["none", "pending", "done"]).annotate({
  identifier: "StretchMatching",
});

export type StretchMatching = typeof StretchMatching.Type;

/** One Personal Stretch and its matched attempt history. */
export const PersonalStretch = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  routeId: Schema.NullOr(Schema.NonEmptyString),
  distanceM: NonNegative,
  elevationGainM: NonNegative,
  avgGradePct: Schema.Finite,
  attempts: Schema.Array(StretchAttempt),
  /** Absent in an answer from before the search for attempts. */
  matching: Schema.optionalKey(StretchMatching),
  changeSeq: Schema.Int,
}).annotate({ identifier: "PersonalStretch" });

export type PersonalStretch = typeof PersonalStretch.Type;

/** List of Personal Stretches returned by `GET /stretches`. */
export const StretchListDocument = Schema.Struct({
  version: Version,
  stretches: Schema.Array(PersonalStretch),
  unreadableIds: UnreadableIds,
  /** The stretches with an attempt that the server could not read. */
  incompleteIds: IncompleteIds,
}).annotate({ identifier: "StretchListDocument" });

export type StretchListDocument = typeof StretchListDocument.Type;

/** The part of a run that gives the ground of a stretch, in seconds of the original recording. */
export const StretchSource = Schema.Struct({
  runId: Schema.NonEmptyString,
  startSec: NonNegative,
  endSec: Positive,
}).annotate({ identifier: "StretchSource" });

export type StretchSource = typeof StretchSource.Type;

/** Request payload for `POST /stretches`. */
export const CreateStretchRequest = Schema.Struct({
  /**
   * The identifier that the client makes. A repeat with the same content gives
   * the stored stretch, other content conflicts. Absent: the server makes one.
   */
  id: Schema.optionalKey(EntityId),
  name: Schema.NonEmptyString,
  routeId: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
  distanceM: NonNegative,
  elevationGainM: NonNegative,
  avgGradePct: Schema.Finite,
  /** The server ignores the attempts of a request with a source. */
  attempts: Schema.optional(Schema.Array(CreateStretchAttemptInput)),
  /** The server takes the line and the first attempt from the samples of this part. */
  source: Schema.optionalKey(StretchSource),
}).annotate({ identifier: "CreateStretchRequest" });

export type CreateStretchRequest = typeof CreateStretchRequest.Type;

/** Request payload for `PATCH /stretches/:stretchId`. */
export const UpdateStretchRequest = Schema.Struct({
  name: Schema.NonEmptyString,
  /** The `changeSeq` of the stretch that the client read. Another number conflicts. */
  baseChangeSeq: BaseChangeSeq,
}).annotate({ identifier: "UpdateStretchRequest" });

export type UpdateStretchRequest = typeof UpdateStretchRequest.Type;

/** Confirmation returned by `DELETE /stretches/:stretchId`. */
export const DeleteStretchResponse = Schema.Struct({
  version: Version,
  deletedStretchId: Schema.NonEmptyString,
  changeSeq: Schema.Int,
}).annotate({ identifier: "DeleteStretchResponse" });

export type DeleteStretchResponse = typeof DeleteStretchResponse.Type;

/** Single Personal Stretch response returned by `POST /stretches` and `PATCH /stretches/:stretchId`. */
export const StretchResponse = Schema.Struct({
  version: Version,
  stretch: PersonalStretch,
}).annotate({ identifier: "StretchResponse" });

export type StretchResponse = typeof StretchResponse.Type;

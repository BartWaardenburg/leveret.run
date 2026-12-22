/**
 * Shoe catalog and mileage tracking schemas shared across the API Worker,
 * web app, and Swift clients.
 */
import * as Schema from "effect/Schema";
import { UnreadableIds } from "./Lists.ts";
import { RUN_DOCUMENT_VERSION } from "./Runs.ts";
import { EpochMillis } from "./Time.ts";
import { WorkoutFamily } from "./Workout.ts";
import { EntityId } from "./Workouts.ts";

const Version = Schema.Literal(RUN_DOCUMENT_VERSION).check(Schema.isInt());
const NonNegativeKm = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const PositiveKm = Schema.Finite.check(Schema.isGreaterThan(0));

/** One running shoe in the runner's garage. */
export const Shoe = Schema.Struct({
  id: Schema.NonEmptyString,
  brand: Schema.NonEmptyString,
  model: Schema.NonEmptyString,
  customName: Schema.NullOr(Schema.String),
  startingKm: NonNegativeKm,
  limitKm: Schema.NullOr(PositiveKm),
  loggedKm: NonNegativeKm,
  defaultFamilies: Schema.Array(WorkoutFamily),
  retiredAt: Schema.NullOr(EpochMillis),
  changeSeq: Schema.Int,
}).annotate({ identifier: "Shoe" });

export type Shoe = typeof Shoe.Type;

/** List of the authenticated user's shoes returned by `GET /shoes`. */
export const ShoeListDocument = Schema.Struct({
  version: Version,
  shoes: Schema.Array(Shoe),
  unreadableIds: UnreadableIds,
}).annotate({ identifier: "ShoeListDocument" });

export type ShoeListDocument = typeof ShoeListDocument.Type;

/** Request payload for `POST /shoes`. */
export const CreateShoeRequest = Schema.Struct({
  /**
   * The identifier of the client for the new shoe. A repeat with the same
   * content gives the stored shoe, and other content conflicts. The server
   * makes an identifier when it is absent.
   */
  id: Schema.optionalKey(EntityId),
  brand: Schema.NonEmptyString,
  model: Schema.NonEmptyString,
  customName: Schema.optional(Schema.NullOr(Schema.String)),
  startingKm: Schema.optional(NonNegativeKm),
  limitKm: Schema.optional(Schema.NullOr(PositiveKm)),
  defaultFamilies: Schema.optional(Schema.Array(WorkoutFamily)),
}).annotate({ identifier: "CreateShoeRequest" });

export type CreateShoeRequest = typeof CreateShoeRequest.Type;

/** Request payload for `PATCH /shoes/:shoeId`. */
export const UpdateShoeRequest = Schema.Struct({
  brand: Schema.optional(Schema.NonEmptyString),
  model: Schema.optional(Schema.NonEmptyString),
  customName: Schema.optional(Schema.NullOr(Schema.String)),
  startingKm: Schema.optional(NonNegativeKm),
  limitKm: Schema.optional(Schema.NullOr(PositiveKm)),
  defaultFamilies: Schema.optional(Schema.Array(WorkoutFamily)),
  retiredAt: Schema.optional(Schema.NullOr(EpochMillis)),
}).annotate({ identifier: "UpdateShoeRequest" });

export type UpdateShoeRequest = typeof UpdateShoeRequest.Type;

/** Single shoe response returned by `POST /shoes` and `PATCH /shoes/:shoeId`. */
export const ShoeResponse = Schema.Struct({
  version: Version,
  shoe: Shoe,
}).annotate({ identifier: "ShoeResponse" });

export type ShoeResponse = typeof ShoeResponse.Type;

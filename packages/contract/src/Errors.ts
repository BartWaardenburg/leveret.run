/**
 * Typed HTTP API errors for `LeveretApi`.
 * Every error uses `Schema.TaggedError` with a `@leveret/contract/` tag
 * and an explicit HTTP status annotation.
 */
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Schema from "effect/Schema";

/** Authentication is missing, expired, or revoked (401). */
export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "@leveret/contract/Unauthorized",
  {
    message: Schema.String,
  },
  {
    identifier: "Unauthorized",
    httpApiStatus: 401,
  },
) {}

/** Request payload or input failed domain validation (400). */
export class BadRequestError extends Schema.TaggedError<BadRequestError>()(
  "@leveret/contract/BadRequestError",
  {
    message: Schema.String,
  },
  {
    identifier: "BadRequestError",
    httpApiStatus: 400,
  },
) {}

/** The server cannot make a plan for the goal race (400). A client chooses its text by `reason`. */
export class PlanRefusedError extends Schema.TaggedError<PlanRefusedError>()(
  "@leveret/contract/PlanRefusedError",
  {
    /**
     * `no-goal`: the plan has no goal race. `race-in-past`: its date is before today.
     * `race-too-far`: the plan would have more than 52 weeks. `no-cp`: no critical power is known.
     * `invalid-date`: the goal race or an adaptation of the stored plan has a day that does not
     * exist, or an adaptation ends before it starts.
     */
    reason: Schema.Literals(["no-goal", "race-in-past", "race-too-far", "no-cp", "invalid-date"]),
    message: Schema.String,
  },
  {
    identifier: "PlanRefusedError",
    httpApiStatus: 400,
  },
) {}

/** Authenticated session lacks the scope required for this endpoint (403). */
export class ForbiddenError extends Schema.TaggedError<ForbiddenError>()(
  "@leveret/contract/ForbiddenError",
  {
    message: Schema.String,
  },
  {
    identifier: "ForbiddenError",
    httpApiStatus: 403,
  },
) {}

/**
 * The action needs a passkey check of the last 10 minutes in this session (403). The client runs
 * the check with `/auth/passkey/check/options` and `/auth/passkey/check/verify`, then sends the
 * same request again.
 */
export class PasskeyCheckRequired extends Schema.TaggedError<PasskeyCheckRequired>()(
  "@leveret/contract/PasskeyCheckRequired",
  {
    message: Schema.String,
  },
  {
    identifier: "PasskeyCheckRequired",
    httpApiStatus: 403,
  },
) {}

/** Requested resource does not exist for the authenticated user (404). */
export class NotFoundError extends Schema.TaggedError<NotFoundError>()(
  "@leveret/contract/NotFoundError",
  {
    message: Schema.String,
  },
  {
    identifier: "NotFoundError",
    httpApiStatus: 404,
  },
) {}

/** Resource already exists with conflicting content (409). */
export class ConflictError extends Schema.TaggedError<ConflictError>()(
  "@leveret/contract/ConflictError",
  {
    message: Schema.String,
  },
  {
    identifier: "ConflictError",
    httpApiStatus: 409,
  },
) {}

/** Request body exceeded the size limit for this path (413). */
export class PayloadTooLargeError extends Schema.TaggedError<PayloadTooLargeError>()(
  "@leveret/contract/PayloadTooLargeError",
  {},
  {
    identifier: "PayloadTooLargeError",
    description: "Request body exceeded the size limit for this path.",
    httpApiStatus: 413,
  },
) {}

/** Empty-body 413 response produced by the request body size limit middleware. */
export const PayloadTooLargeNoContent = PayloadTooLargeError.pipe(
  HttpApiSchema.asNoContent({
    decode: () => new PayloadTooLargeError({}),
  }),
);

/** Caller exceeded the rate limit for this endpoint (429). */
export class TooManyRequestsError extends Schema.TaggedError<TooManyRequestsError>()(
  "@leveret/contract/TooManyRequestsError",
  {
    message: Schema.String,
  },
  {
    identifier: "TooManyRequestsError",
    httpApiStatus: 429,
  },
) {}

/** Unexpected backend storage or processing failure (500). */
export class InternalError extends Schema.TaggedError<InternalError>()(
  "@leveret/contract/InternalError",
  {
    message: Schema.String,
  },
  {
    identifier: "InternalError",
    httpApiStatus: 500,
  },
) {}

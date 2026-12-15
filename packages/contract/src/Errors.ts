/**
 * Typed HTTP API errors for `LeveretApi`.
 * Every error uses `Schema.TaggedError` with a `@leveret/contract/` tag
 * and an explicit HTTP status annotation.
 */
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

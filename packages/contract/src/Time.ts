/**
 * Time values that the contract shares between endpoints.
 */
import * as Schema from "effect/Schema";

/**
 * A moment in milliseconds since 1970. The OpenAPI document marks it as
 * `int64`, so a generated client on a 32-bit platform, such as `arm64_32` on
 * Apple Watch, uses a 64-bit integer.
 */
export const EpochMillis = Schema.Number.annotate({ format: "int64" }).check(Schema.isInt());

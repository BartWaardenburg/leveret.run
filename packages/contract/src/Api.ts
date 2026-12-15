/**
 * The HTTP API of Leveret. The API Worker serves it, the web application
 * calls it, and `openapi.json` comes from it for the Swift client
 * (docs/architecture/decisions/0002-shared-contract-and-logic.md).
 */
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";

/** The answer of the health check. */
export const Health = Schema.Struct({ status: Schema.Literal("ok") });

/** The health check of the API Worker. */
export class HealthGroup extends HttpApiGroup.make("health").add(
  HttpApiEndpoint.get("health", "/health", { success: Health }),
) {}

export class LeveretApi extends HttpApi.make("LeveretApi")
  .add(HealthGroup)
  .annotateMerge(OpenApi.annotations({ title: "Leveret API", version: "0.1.0" })) {}

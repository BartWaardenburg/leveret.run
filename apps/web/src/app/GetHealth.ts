import { Health, LeveretApi } from "@leveret/contract/Api";
import * as Effect from "effect/Effect";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Schema from "effect/Schema";
import { Query } from "effect/ui";

/** The API did not answer the health check, or its answer did not decode. */
class HealthUnavailable extends Schema.TaggedError<HealthUnavailable>()(
  "@leveret/web/HealthUnavailable",
  {},
) {}

/**
 * The health of the API Worker. The query calls the API through the
 * `HttpClient` that the entry module provides.
 */
export class GetHealth extends Query.Service<GetHealth>()("leveret/GetHealth", {
  success: Health,
  error: HealthUnavailable,
  staleTime: "30 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* HttpApiClient.make(LeveretApi);
      return () => client.health.health().pipe(Effect.mapError(() => new HealthUnavailable()));
    }),
  );
}

/**
 * The routing configuration declared in `.env.schema`.
 */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";

interface RoutingConfig {
  /** The base URL of a Valhalla service without a trailing slash, or `null` for the direct router. */
  readonly valhallaUrl: string | null;
}

/** Reads `VALHALLA_URL`. */
export const routingConfig: Effect.Effect<RoutingConfig> = Effect.gen(function* () {
  const url = Str.trim(yield* Config.String("VALHALLA_URL").pipe(Config.withDefault("")));
  return { valhallaUrl: url === "" ? null : Str.replace(/\/+$/u, "")(url) };
}).pipe(Effect.orDie);

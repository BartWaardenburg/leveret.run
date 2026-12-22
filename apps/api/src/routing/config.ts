/**
 * The routing configuration declared in `.env.schema`.
 */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

interface RoutingConfig {
  /** The base URL of a Valhalla service without a trailing slash, or `null` for the direct router. */
  readonly valhallaUrl: string | null;
}

/** `VALHALLA_URL` is not an absolute `http:` or `https:` URL. */
class InvalidValhallaUrl extends Schema.TaggedError<InvalidValhallaUrl>()(
  "@leveret/api/InvalidValhallaUrl",
  { message: Schema.String },
) {}

/** Tells if a text is an absolute URL with the `http:` or `https:` scheme. */
const isHttpUrl = (text: string): boolean => {
  const url = URL.parse(text);
  return url !== null && (url.protocol === "http:" || url.protocol === "https:");
};

/**
 * Reads `VALHALLA_URL`. An empty value selects the direct router. A value
 * that is not an `http:` or `https:` URL stops the Worker at start, so a
 * typing error does not hide as a router that never answers.
 */
export const routingConfig: Effect.Effect<RoutingConfig> = Effect.gen(function* () {
  const url = Str.trim(yield* Config.String("VALHALLA_URL").pipe(Config.withDefault("")));
  if (url === "") {
    return { valhallaUrl: null };
  }
  if (!isHttpUrl(url)) {
    return yield* new InvalidValhallaUrl({
      message: "VALHALLA_URL must be an http: or https: URL.",
    });
  }
  return { valhallaUrl: Str.replace(/\/+$/u, "")(url) };
}).pipe(Effect.orDie);

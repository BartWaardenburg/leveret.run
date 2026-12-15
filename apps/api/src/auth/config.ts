/**
 * WebAuthn relying party and origin configuration declared in `.env.schema`.
 */
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";

export interface WebAuthnConfig {
  readonly rpId: string;
  readonly rpName: string;
  readonly origins: ReadonlyArray<string>;
  readonly secureCookie: boolean;
}

const isLocalHttpOrigin = (origin: string): boolean =>
  Str.startsWith("http://localhost")(origin) || Str.startsWith("http://127.0.0.1")(origin);

/** Reads `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN` with safe local defaults. */
export const webAuthnConfig: Effect.Effect<WebAuthnConfig> = Effect.gen(function* () {
  const rpId = yield* Config.String("WEBAUTHN_RP_ID").pipe(Config.withDefault("localhost"));
  const rawOrigin = yield* Config.String("WEBAUTHN_ORIGIN").pipe(
    Config.withDefault("http://localhost"),
  );
  const origins = Arr.filter(
    Arr.map(Str.split(",")(rawOrigin), (item) => Str.trim(item)),
    (item) => item !== "",
  );
  const resolvedOrigins = origins.length > 0 ? origins : ["http://localhost"];
  const allLocalHttp = Arr.every(resolvedOrigins, isLocalHttpOrigin);
  return {
    rpId,
    rpName: "Leveret",
    origins: resolvedOrigins,
    secureCookie: !allLocalHttp,
  };
}).pipe(Effect.orDie);

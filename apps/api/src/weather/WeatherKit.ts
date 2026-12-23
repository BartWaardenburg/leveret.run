/**
 * Apple WeatherKit REST client for the weather at the start of a run. The
 * client signs an ES256 developer token with Web Crypto, asks for the hourly
 * conditions around the start, and maps the closest hour to `RunWeather`.
 * Without the four `WEATHERKIT_*` values the API uses `noWeather`, which
 * looks up nothing.
 */
import type { RunWeather } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { bytesToBase64Url, decodeBase64Bytes } from "../auth/crypto.ts";
import { describeError } from "../errors/internalError.ts";

/** WeatherKit failed: a bad key, a refused request, or a body that does not decode. */
export class WeatherKitError extends Schema.TaggedError<WeatherKitError>()(
  "@leveret/api/WeatherKitError",
  {
    message: Schema.String,
  },
) {}

/** The Apple developer values of the WeatherKit service. */
export interface WeatherKitConfig {
  readonly teamId: string;
  readonly serviceId: string;
  readonly keyId: string;
  readonly privateKey: Redacted.Redacted<string>;
}

/** A position and a moment to look up. */
interface WeatherQuery {
  readonly lat: number;
  readonly lon: number;
  readonly atMs: number;
}

/** Looks up the weather at one position and moment. `null` means no data. */
export interface WeatherLookup {
  readonly lookup: (query: WeatherQuery) => Effect.Effect<RunWeather | null, WeatherKitError>;
}

/** The lookup of a server without WeatherKit values. */
export const noWeather: WeatherLookup = { lookup: () => Effect.succeed(null) };

/** WeatherKit has hourly history from 1 August 2021 on. */
const WEATHERKIT_HISTORY_START_MS = Date.UTC(2021, 7, 1);

const WEATHERKIT_BASE_URL = "https://weatherkit.apple.com/api/v1/weather/en";
const TOKEN_LIFETIME_SEC = 30 * 60;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Reads `WEATHERKIT_TEAM_ID`, `WEATHERKIT_SERVICE_ID`, `WEATHERKIT_KEY_ID`,
 * and `WEATHERKIT_PRIVATE_KEY`. Returns `None` unless all four are set.
 */
export const weatherKitConfig: Effect.Effect<Option.Option<WeatherKitConfig>> = Effect.gen(
  function* () {
    const teamId = yield* Config.option(Config.String("WEATHERKIT_TEAM_ID"));
    const serviceId = yield* Config.option(Config.String("WEATHERKIT_SERVICE_ID"));
    const keyId = yield* Config.option(Config.String("WEATHERKIT_KEY_ID"));
    const privateKey = yield* Config.option(Config.Redacted("WEATHERKIT_PRIVATE_KEY"));
    return Option.all({ teamId, serviceId, keyId, privateKey }).pipe(
      Option.filter(
        (values) =>
          Str.trim(values.teamId) !== "" &&
          Str.trim(values.serviceId) !== "" &&
          Str.trim(values.keyId) !== "" &&
          Str.trim(Redacted.value(values.privateKey)) !== "",
      ),
    );
  },
).pipe(Effect.orDie);

const JwtHeader = Schema.fromJsonString(
  Schema.Struct({ alg: Schema.Literal("ES256"), kid: Schema.String, id: Schema.String }),
);

const JwtClaims = Schema.fromJsonString(
  Schema.Struct({ iss: Schema.String, iat: Schema.Int, exp: Schema.Int, sub: Schema.String }),
);

const UTF8 = new TextEncoder();

const base64UrlJson = <S extends Schema.Codec<unknown, string>>(
  schema: S,
  value: S["Type"],
): Effect.Effect<string, WeatherKitError> =>
  Schema.encodeUnknownEffect(schema)(value).pipe(
    Effect.map((json) => bytesToBase64Url(UTF8.encode(json))),
    Effect.mapError((error) => new WeatherKitError({ message: String(error) })),
  );

/** The DER bytes of a PKCS #8 PEM key. Escaped `\n` sequences from an env file are accepted. */
const pemBody = (pem: string): string =>
  Str.replace(
    /\s+/gu,
    "",
  )(Str.replaceAll("\\n", "")(Str.replace(/-----(BEGIN|END) [A-Z ]+-----/gu, "")(pem)));

const importSigningKey = (pem: string): Effect.Effect<CryptoKey, WeatherKitError> =>
  Effect.gen(function* () {
    const der = yield* decodeBase64Bytes(pemBody(pem)).pipe(
      Effect.mapError(() => new WeatherKitError({ message: "The private key is not base64." })),
    );
    return yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, [
          "sign",
        ]),
      catch: (error) =>
        new WeatherKitError({ message: `The private key is not a P-256 key: ${String(error)}` }),
    });
  });

/**
 * Signs the WeatherKit developer token: an ES256 JWT with the key id and the
 * `<team>.<service>` id in the header, and the team as issuer.
 */
export const signWeatherKitToken = (
  config: WeatherKitConfig,
  nowMs: number,
): Effect.Effect<string, WeatherKitError> =>
  Effect.gen(function* () {
    const iat = Math.floor(nowMs / 1000);
    const header = yield* base64UrlJson(JwtHeader, {
      alg: "ES256",
      kid: config.keyId,
      id: `${config.teamId}.${config.serviceId}`,
    });
    const claims = yield* base64UrlJson(JwtClaims, {
      iss: config.teamId,
      iat,
      exp: iat + TOKEN_LIFETIME_SEC,
      sub: config.serviceId,
    });
    const signingInput = `${header}.${claims}`;
    const key = yield* importSigningKey(Redacted.value(config.privateKey));
    const signature = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, UTF8.encode(signingInput)),
      catch: (error) => new WeatherKitError({ message: `Signing failed: ${String(error)}` }),
    });
    return `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`;
  });

const isoHour = (epochMs: number): string => DateTime.formatIso(DateTime.makeUnsafe(epochMs));

/** Rounds a coordinate to 4 decimals (about 11 m), enough for weather and less precise than the track. */
const coordinate = (value: number): string => value.toFixed(4);

/** The hourly WeatherKit request for the hour that holds `atMs` and the next hour. */
export const weatherKitRequestUrl = (query: WeatherQuery): string => {
  const hourStart = Math.floor(query.atMs / HOUR_MS) * HOUR_MS;
  const params = new URLSearchParams({
    dataSets: "forecastHourly",
    hourlyStart: isoHour(hourStart),
    hourlyEnd: isoHour(hourStart + 2 * HOUR_MS),
  });
  return `${WEATHERKIT_BASE_URL}/${coordinate(query.lat)}/${coordinate(query.lon)}?${params.toString()}`;
};

const NullableNumber = Schema.optional(Schema.NullOr(Schema.Finite));

const WeatherKitHour = Schema.Struct({
  forecastStart: Schema.String,
  temperature: Schema.Finite,
  temperatureApparent: NullableNumber,
  humidity: NullableNumber,
  windSpeed: NullableNumber,
  conditionCode: Schema.optional(Schema.String),
});

const WeatherKitResponse = Schema.Struct({
  forecastHourly: Schema.optional(Schema.Struct({ hours: Schema.Array(WeatherKitHour) })),
});

const roundTo = (value: number | null | undefined, decimals: number): number | null => {
  if (value === null || value === undefined) {
    return null;
  }
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

/** Maps the WeatherKit hour closest to `atMs` to `RunWeather`, or `null` when the body has no hours. */
export const mapWeatherKitResponse = (
  body: unknown,
  atMs: number,
  fetchedAtMs: number,
): Effect.Effect<RunWeather | null, WeatherKitError> =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(WeatherKitResponse)(body).pipe(
      Effect.mapError(
        (error) => new WeatherKitError({ message: `Unexpected WeatherKit body: ${String(error)}` }),
      ),
    );
    const candidates = Arr.filterMap(decoded.forecastHourly?.hours ?? [], (hour) =>
      Option.match(DateTime.make(hour.forecastStart), {
        onNone: () => Result.failVoid,
        onSome: (start) =>
          Result.succeed({
            hour,
            distance: Math.abs(DateTime.toEpochMillis(start) + HOUR_MS / 2 - atMs),
          }),
      }),
    );
    const closest = Arr.head(
      Arr.sort(
        candidates,
        Order.mapInput(
          Order.Number,
          (candidate: (typeof candidates)[number]) => candidate.distance,
        ),
      ),
    );
    if (Option.isNone(closest)) {
      return null;
    }
    const { hour } = closest.value;
    const condition =
      hour.conditionCode === undefined || hour.conditionCode === ""
        ? "Unknown"
        : hour.conditionCode;
    return {
      tempC: Math.round(hour.temperature * 10) / 10,
      apparentTempC: roundTo(hour.temperatureApparent, 1),
      humidity: roundTo(hour.humidity, 2),
      windKph: roundTo(hour.windSpeed, 1),
      condition,
      fetchedAt: fetchedAtMs,
    };
  });

/** Builds the WeatherKit lookup on an HTTP client. */
export const makeWeatherKit = (
  config: WeatherKitConfig,
  client: HttpClient.HttpClient,
  nowMs: Effect.Effect<number>,
): WeatherLookup => ({
  lookup: (query) =>
    Effect.gen(function* () {
      if (query.atMs < WEATHERKIT_HISTORY_START_MS) {
        return null;
      }
      const now = yield* nowMs;
      const token = yield* signWeatherKitToken(config, now);
      const response = yield* client
        .execute(
          HttpClientRequest.get(weatherKitRequestUrl(query)).pipe(
            HttpClientRequest.bearerToken(token),
            HttpClientRequest.acceptJson,
          ),
        )
        .pipe(
          Effect.mapError(
            (error) =>
              new WeatherKitError({
                message: `WeatherKit request failed: ${describeError(error)}`,
              }),
          ),
        );
      if (response.status < 200 || response.status >= 300) {
        return yield* new WeatherKitError({
          message: `WeatherKit answered ${response.status}.`,
        });
      }
      const body = yield* response.json.pipe(
        Effect.mapError(
          (error) =>
            new WeatherKitError({
              message: `WeatherKit body is not JSON: ${describeError(error)}`,
            }),
        ),
      );
      return yield* mapWeatherKitResponse(body, query.atMs, now);
    }),
});

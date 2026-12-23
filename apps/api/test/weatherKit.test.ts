import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { Base64, Base64Url } from "effect/encoding";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  makeWeatherKit,
  mapWeatherKitResponse,
  signWeatherKitToken,
  type WeatherKitConfig,
  weatherKitConfig,
  weatherKitRequestUrl,
} from "../src/weather/WeatherKit.ts";

const pemDashes = Str.repeat(5)("-");
const pemEnvelope = (body: string): string =>
  `${pemDashes}BEGIN PRIVATE KEY${pemDashes}${body}${pemDashes}END PRIVATE KEY${pemDashes}`;

const NOW_MS = Date.UTC(2026, 5, 1, 9, 15);
const RUN_START_MS = Date.UTC(2026, 5, 1, 7, 42);

const Json = Schema.fromJsonString(Schema.Unknown);

/** A new P-256 key pair, with the private key as a PEM file in one env line. */
const makeKey = Effect.gen(function* () {
  const pair = yield* Effect.promise(() =>
    crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]),
  );
  const pkcs8 = yield* Effect.promise(() => crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const body = Arr.join(
    Arr.map(Arr.chunksOf(Str.split("")(Base64.encode(new Uint8Array(pkcs8))), 64), Arr.join("")),
    "\\n",
  );
  return {
    publicKey: pair.publicKey,
    pem: pemEnvelope(`\\n${body}\\n`),
  };
});

const configFor = (pem: string): WeatherKitConfig => ({
  teamId: "TEAM123456",
  serviceId: "run.leveret.weather",
  keyId: "KEY1234567",
  privateKey: Redacted.make(pem),
});

const decodeSegment = (segment: string): Effect.Effect<unknown> =>
  Effect.orDie(
    Effect.flatMap(Effect.fromResult(Base64Url.decodeString(segment)), Schema.decodeEffect(Json)),
  );

const HOURLY_BODY = {
  forecastHourly: {
    hours: [
      {
        forecastStart: "2026-06-01T07:00:00Z",
        temperature: 14.26,
        temperatureApparent: 13.04,
        humidity: 0.814,
        windSpeed: 11.57,
        conditionCode: "MostlyCloudy",
      },
      {
        forecastStart: "2026-06-01T08:00:00Z",
        temperature: 16.1,
        temperatureApparent: null,
        humidity: 0.7,
        windSpeed: 9.0,
        conditionCode: "Clear",
      },
    ],
  },
};

describe("WeatherKit developer token", () => {
  it.effect("signs an ES256 JWT that the public key verifies", () =>
    Effect.gen(function* () {
      const key = yield* makeKey;
      const token = yield* signWeatherKitToken(configFor(key.pem), NOW_MS);
      const parts = Str.split(".")(token);
      expect(parts).toHaveLength(3);
      const [header, claims = "", signature = ""] = parts;

      expect(yield* decodeSegment(header)).toEqual({
        alg: "ES256",
        kid: "KEY1234567",
        id: "TEAM123456.run.leveret.weather",
      });
      const iat = Math.floor(NOW_MS / 1000);
      expect(yield* decodeSegment(claims)).toEqual({
        iss: "TEAM123456",
        iat,
        exp: iat + 1800,
        sub: "run.leveret.weather",
      });

      const signatureBytes = yield* Effect.fromResult(Base64Url.decode(signature));
      expect(signatureBytes.byteLength).toBe(64);
      const valid = yield* Effect.promise(() =>
        crypto.subtle.verify(
          { name: "ECDSA", hash: "SHA-256" },
          key.publicKey,
          new Uint8Array(signatureBytes),
          new TextEncoder().encode(`${header}.${claims}`),
        ),
      );
      expect(valid).toBe(true);
    }),
  );

  it.effect("fails with a WeatherKitError for a key that is not P-256 PKCS #8", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(signWeatherKitToken(configFor("not a key"), NOW_MS));
      expect(Result.isFailure(result)).toBe(true);
      const error = yield* Effect.flip(signWeatherKitToken(configFor(pemEnvelope("AAAA")), NOW_MS));
      expect(error._tag).toBe("@leveret/api/WeatherKitError");
    }),
  );
});

describe("WeatherKit request and response", () => {
  it("asks for the hourly forecast of the start hour and the next hour at a rounded position", () => {
    expect(weatherKitRequestUrl({ lat: 52.123456, lon: 5.1, atMs: RUN_START_MS })).toBe(
      "https://weatherkit.apple.com/api/v1/weather/en/52.1235/5.1000?dataSets=forecastHourly&hourlyStart=2026-06-01T07%3A00%3A00.000Z&hourlyEnd=2026-06-01T09%3A00%3A00.000Z",
    );
  });

  it.effect("maps the hour closest to the moment and rounds the values", () =>
    Effect.gen(function* () {
      expect(yield* mapWeatherKitResponse(HOURLY_BODY, RUN_START_MS, NOW_MS)).toEqual({
        tempC: 14.3,
        apparentTempC: 13,
        humidity: 0.81,
        windKph: 11.6,
        condition: "MostlyCloudy",
        fetchedAt: NOW_MS,
      });
      expect(
        yield* mapWeatherKitResponse(HOURLY_BODY, Date.UTC(2026, 5, 1, 8, 50), NOW_MS),
      ).toEqual({
        tempC: 16.1,
        apparentTempC: null,
        humidity: 0.7,
        windKph: 9,
        condition: "Clear",
        fetchedAt: NOW_MS,
      });
    }),
  );

  it.effect("returns null without hours and fails on a body of the wrong shape", () =>
    Effect.gen(function* () {
      expect(yield* mapWeatherKitResponse({}, RUN_START_MS, NOW_MS)).toBeNull();
      expect(
        yield* mapWeatherKitResponse(
          {
            forecastHourly: { hours: [{ forecastStart: "2026-06-01T07:00:00Z", temperature: 3 }] },
          },
          RUN_START_MS,
          NOW_MS,
        ),
      ).toMatchObject({ tempC: 3, apparentTempC: null, condition: "Unknown" });
      const error = yield* Effect.flip(
        mapWeatherKitResponse({ forecastHourly: { hours: "none" } }, RUN_START_MS, NOW_MS),
      );
      expect(error._tag).toBe("@leveret/api/WeatherKitError");
    }),
  );
});

describe("WeatherKit configuration", () => {
  const read = (env: Readonly<Record<string, string>>) =>
    weatherKitConfig.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env))));

  it.effect("is absent unless all four values are set", () =>
    Effect.gen(function* () {
      const full = {
        WEATHERKIT_TEAM_ID: "TEAM123456",
        WEATHERKIT_SERVICE_ID: "run.leveret.weather",
        WEATHERKIT_KEY_ID: "KEY1234567",
        WEATHERKIT_PRIVATE_KEY: "pem",
      };
      expect(Option.isNone(yield* read({}))).toBe(true);
      expect(Option.isNone(yield* read({ ...full, WEATHERKIT_KEY_ID: "  " }))).toBe(true);
      const { WEATHERKIT_PRIVATE_KEY: _, ...withoutKey } = full;
      expect(Option.isNone(yield* read(withoutKey))).toBe(true);
      const config = yield* read(full);
      expect(Option.map(config, (value) => value.teamId)).toEqual(Option.some("TEAM123456"));
    }),
  );
});

describe("WeatherKit lookup", () => {
  /** An HTTP client that records each request and answers with `respond`. */
  const fakeClient = (respond: () => Response) => {
    const requests: Array<{ readonly url: string; readonly authorization: string | undefined }> =
      [];
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        requests.push({ url: request.url, authorization: request.headers["authorization"] });
        return HttpClientResponse.fromWeb(request, respond());
      }),
    );
    return { client, requests };
  };

  it.effect("sends a bearer token and maps the answer", () =>
    Effect.gen(function* () {
      const key = yield* makeKey;
      const { client, requests } = fakeClient(() => Response.json(HOURLY_BODY));
      const weather = makeWeatherKit(configFor(key.pem), client, Effect.succeed(NOW_MS));

      const result = yield* weather.lookup({ lat: 52.1, lon: 5.1, atMs: RUN_START_MS });

      expect(result).toMatchObject({ tempC: 14.3, condition: "MostlyCloudy" });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toBe(
        weatherKitRequestUrl({ lat: 52.1, lon: 5.1, atMs: RUN_START_MS }),
      );
      expect(requests[0]?.authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/u);
    }),
  );

  it.effect("fails with a WeatherKitError when WeatherKit refuses the request", () =>
    Effect.gen(function* () {
      const key = yield* makeKey;
      const { client } = fakeClient(() => new Response("{}", { status: 401 }));
      const weather = makeWeatherKit(configFor(key.pem), client, Effect.succeed(NOW_MS));

      const error = yield* Effect.flip(weather.lookup({ lat: 52.1, lon: 5.1, atMs: RUN_START_MS }));

      expect(error.message).toBe("WeatherKit answered 401.");
    }),
  );

  it.effect("keeps the position and the token out of the error when no answer comes", () =>
    Effect.gen(function* () {
      const key = yield* makeKey;
      const client = HttpClient.make((request) =>
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, cause: "Network lost." }),
          }),
        ),
      );
      const kit = makeWeatherKit(configFor(key.pem), client, Effect.succeed(NOW_MS));
      const error = yield* Effect.flip(kit.lookup({ lat: 52.1, lon: 5.1, atMs: RUN_START_MS }));
      expect(error.message).toBe(
        "WeatherKit request failed: HttpClientError: Transport error (GET <url>); cause: Network lost.",
      );
    }),
  );

  it.effect("does not ask for runs before the WeatherKit history starts", () =>
    Effect.gen(function* () {
      const key = yield* makeKey;
      const { client, requests } = fakeClient(() => Response.json(HOURLY_BODY));
      const weather = makeWeatherKit(configFor(key.pem), client, Effect.succeed(NOW_MS));

      expect(yield* weather.lookup({ lat: 52.1, lon: 5.1, atMs: Date.UTC(2020, 0, 1) })).toBeNull();
      expect(requests).toEqual([]);
    }),
  );
});

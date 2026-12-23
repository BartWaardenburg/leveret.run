import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import {
  AccountDeletionStatus,
  AccountExportDocument,
  AccountSessionsDocument,
  RevokeSessionResponse,
} from "../../packages/contract/src/Account.ts";
import {
  AuthSessionResponse,
  LogoutResponse,
  PasskeyCheckOptionsResponse,
  PasskeyCheckStatus,
  PasskeyLoginOptionsResponse,
  PasskeyRegisterOptionsResponse,
  SESSION_COOKIE_NAME,
  SessionInfoResponse,
  WatchClaimResponse,
  WatchCodeResponse,
  WatchPollResponse,
} from "../../packages/contract/src/Auth.ts";
import {
  GeneratePlanResponse,
  TodaySuggestionDocument,
} from "../../packages/contract/src/Generation.ts";
import { MapManifest } from "../../packages/contract/src/Maps.ts";
import { TrainingPlanDocument } from "../../packages/contract/src/Plan.ts";
import { PredictionDocument } from "../../packages/contract/src/Prediction.ts";
import { PreparedRuns } from "../../packages/contract/src/PreparedRun.ts";
import {
  RECORDING_FORMAT_VERSION,
  UploadRecordingReceipt,
} from "../../packages/contract/src/Recording.ts";
import { RecordsDocument } from "../../packages/contract/src/Records.ts";
import {
  RouteElevationResponse,
  RouterStatus,
  SnapRouteResponse,
} from "../../packages/contract/src/Routing.ts";
import {
  DeleteRouteResponse,
  RouteListDocument,
  RouteResponse,
} from "../../packages/contract/src/Routes.ts";
import {
  DeleteRunResponse,
  FitnessReportDocument,
  ImportFitResponse,
  RunDetailDocument,
  RunListDocument,
  UpdateRunResponse,
} from "../../packages/contract/src/Runs.ts";
import { SettingsDocument } from "../../packages/contract/src/Settings.ts";
import { ShoeListDocument, ShoeResponse } from "../../packages/contract/src/Shoes.ts";
import {
  ScheduledRunListDocument,
  ScheduledRunResponse,
} from "../../packages/contract/src/ScheduledRuns.ts";
import { WorkoutResponse } from "../../packages/contract/src/Workouts.ts";
import { PreparedRunSet } from "../../packages/contract/src/PreparedRunV2.ts";
import { THRESHOLD_5X4M_WORKOUT } from "../../packages/workouts/src/Catalogue.ts";
import { StretchListDocument, StretchResponse } from "../../packages/contract/src/Stretches.ts";
import { encodeRecording } from "../../packages/ingest/src/RecordingCodec.ts";
import { readZipEntries, zipSourceFromBytes } from "../../packages/ingest/src/Zip.ts";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { FitBaseType, FitEncoder } from "fit-file-parser";
import Stack from "../../alchemy.run.ts";
import { PURGE_SETTLE_MS } from "../../apps/api/src/account/purge.ts";
import {
  LATEST_SCHEMA_VERSION,
  MigrateResult,
  UserStoreSnapshot,
} from "../../apps/api/src/userStore/schema.ts";
import { makeSoftwareAuthenticator } from "./support/softwareAuthenticator.ts";

/**
 * Local workerd stack tests (`dev: true`, no Cloudflare credentials):
 * - `/health` on API and SSR page on Web through the service binding;
 * - Web pages and the `/api` proxy with a passkey session cookie and a FIT import;
 * - D1 accounts database binding and migrations (`0001_initial.sql`, `0002_auth.sql`);
 * - Per-user Durable Object with SQLite v1 -> v2 -> v3 migration;
 * - Passkey registration, login, cookie/bearer session auth, and logout;
 * - Synthetic FIT upload to R2 + UserStore with 60s idempotency deduplication,
 *   `GET /runs`, `GET /runs/:runId` sample decode, and `GET /fitness`.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

class StackReadyError extends Schema.TaggedError<StackReadyError>()(
  "@leveret/test/StackReadyError",
  {
    url: Schema.String,
    message: Schema.String,
  },
) {}

const waitUntilReady = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(HttpClientRequest.get(url));
    if (response.status >= 500) {
      return yield* new StackReadyError({ url, message: `status ${response.status}` });
    }
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 40 }),
    Effect.provide(FetchHttpClient.layer),
    Effect.orDie,
  );

const context = beforeAll(
  Effect.gen(function* () {
    const { apiUrl, webUrl } = yield* deploy(Stack);
    yield* waitUntilReady(`${apiUrl}/health`);
    yield* waitUntilReady(`${webUrl}/`);
    return { apiUrl, webUrl };
  }),
  { timeout: 300_000 },
);
afterAll(destroy(Stack), { timeout: 120_000 });

/** A JSON object body, to check which fields the browser receives. */
const BrowserJsonObject = Schema.Record(Schema.String, Schema.Unknown);

/** The fields of a session check that reach the browser: no `sessionToken`. */
const browserSession = {
  userId: expect.any(String),
  deviceId: expect.any(String),
  expiresAt: expect.any(Number),
};

const HealthResponse = Schema.Struct({ status: Schema.Literal("ok") });
const AccountsPingResponse = Schema.Struct({ userCount: Schema.Finite });

/** The report of one run of the account purge. */
const AccountPurgeReport = Schema.Struct({
  purged: Schema.Array(Schema.String),
  claimed: Schema.Array(Schema.String),
  cancelled: Schema.Array(Schema.String),
  deferred: Schema.Array(Schema.String),
  failed: Schema.Array(Schema.Struct({ userId: Schema.String, message: Schema.String })),
});

const sendText = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(request);
    const text = yield* response.text;
    return { status: response.status, text, headers: response.headers };
  }).pipe(Effect.provide(FetchHttpClient.layer), Effect.orDie);

class PageLoadingError extends Schema.TaggedError<PageLoadingError>()(
  "@leveret/test/PageLoadingError",
  { url: Schema.String },
) {}

/** Reads a page of the web until the server renders it with its data. */
const readPage = (url: string, headers: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const page = yield* sendText(HttpClientRequest.setHeaders(HttpClientRequest.get(url), headers));
    return Str.includes('aria-busy="true"')(page.text)
      ? yield* new PageLoadingError({ url })
      : page;
  }).pipe(Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 40 }), Effect.orDie);

const sendBytes = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(request);
    const bytes = new Uint8Array(yield* response.arrayBuffer);
    return { status: response.status, bytes, headers: response.headers };
  }).pipe(Effect.provide(FetchHttpClient.layer), Effect.orDie);

const sendJson = <S extends Schema.Top>(request: HttpClientRequest.HttpClientRequest, schema: S) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(request);
    const data = yield* HttpClientResponse.schemaBodyJson(schema)(response);
    return { status: response.status, data, headers: response.headers };
  }).pipe(Effect.provide(FetchHttpClient.layer), Effect.orDie);

const postJson = <S extends Schema.Top>(
  url: string,
  body: unknown,
  schema: S,
  headers?: Readonly<Record<string, string>>,
) =>
  Effect.flatMap(
    HttpClientRequest.bodyJson(
      headers !== undefined
        ? HttpClientRequest.setHeaders(HttpClientRequest.post(url), headers)
        : HttpClientRequest.post(url),
      body,
    ).pipe(Effect.orDie),
    (request) => sendJson(request, schema),
  );

const putJson = <S extends Schema.Top>(
  url: string,
  body: unknown,
  schema: S,
  headers?: Readonly<Record<string, string>>,
) =>
  Effect.flatMap(
    HttpClientRequest.bodyJson(
      headers !== undefined
        ? HttpClientRequest.setHeaders(HttpClientRequest.put(url), headers)
        : HttpClientRequest.put(url),
      body,
    ).pipe(Effect.orDie),
    (request) => sendJson(request, schema),
  );

const putRaw = (url: string, body: unknown, headers?: Readonly<Record<string, string>>) =>
  Effect.flatMap(
    HttpClientRequest.bodyJson(
      headers !== undefined
        ? HttpClientRequest.setHeaders(HttpClientRequest.put(url), headers)
        : HttpClientRequest.put(url),
      body,
    ).pipe(Effect.orDie),
    sendText,
  );

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
};

const buildSyntheticFitBase64 = (
  isoStart: string,
  sampleCount: number,
  powerAtSecond: (second: number) => number = (second) => 270 + (second % 10),
): string => {
  const startDate = DateTime.toDateUtc(DateTime.makeUnsafe(isoStart));
  const encoder = new FitEncoder();
  const startFitTs = FitEncoder.toFitTimestamp(startDate);

  encoder.writeMessage(0, [
    { number: 0, size: 1, baseType: FitBaseType.Enum, value: 4 },
    { number: 3, size: 4, baseType: FitBaseType.Uint32z, value: 9001 },
    { number: 4, size: 4, baseType: FitBaseType.Uint32, value: startFitTs },
  ]);

  for (let i = 0; i < sampleCount; i += 1) {
    encoder.writeMessage(20, [
      { number: 253, size: 4, baseType: FitBaseType.Uint32, value: startFitTs + i },
      { number: 3, size: 1, baseType: FitBaseType.Uint8, value: 150 + (i % 5) },
      { number: 4, size: 1, baseType: FitBaseType.Uint8, value: 89 },
      { number: 5, size: 4, baseType: FitBaseType.Uint32, value: Math.round(i * 3.6 * 100) },
      { number: 6, size: 2, baseType: FitBaseType.Uint16, value: 3600 },
      { number: 7, size: 2, baseType: FitBaseType.Uint16, value: powerAtSecond(i) },
      { number: 2, size: 2, baseType: FitBaseType.Uint16, value: Math.round((15 + 500) * 5) },
    ]);
  }

  encoder.writeMessage(18, [
    { number: 2, size: 4, baseType: FitBaseType.Uint32, value: startFitTs },
    { number: 7, size: 4, baseType: FitBaseType.Uint32, value: sampleCount * 1000 },
    { number: 8, size: 4, baseType: FitBaseType.Uint32, value: sampleCount * 1000 },
    {
      number: 9,
      size: 4,
      baseType: FitBaseType.Uint32,
      value: Math.round(sampleCount * 3.6 * 100),
    },
  ]);

  return bytesToBase64(encoder.close());
};

/** Downloads the first archive. It has the listed size, and it holds the files of the first run. */
const expectFirstArchive = (
  apiUrl: string,
  headers: Readonly<Record<string, string>>,
  document: AccountExportDocument,
) =>
  Effect.gen(function* () {
    const archive = document.archives?.[0];
    const files = yield* sendBytes(
      HttpClientRequest.setHeaders(
        HttpClientRequest.get(`${apiUrl}${archive?.href ?? "/no-archive"}`),
        headers,
      ),
    );
    expect(files.status).toBe(200);
    expect(files.bytes.byteLength).toBe(archive?.bytes);
    const entries = yield* Effect.orDie(readZipEntries(zipSourceFromBytes(files.bytes)));
    expect(Arr.map(entries, (entry) => entry.path)).toStrictEqual([
      "README.txt",
      ...Arr.map(document.runs[0]?.files ?? [], (file) => file.name),
      "files-1.json",
    ]);
  });

test(
  "serves /health on API and renders the SSR home page on Web",
  Effect.gen(function* () {
    const { apiUrl, webUrl } = yield* context;
    const health = yield* sendJson(HttpClientRequest.get(`${apiUrl}/health`), HealthResponse);
    expect(health.status).toBe(200);
    expect(health.data).toEqual({ status: "ok" });

    const page = yield* sendText(HttpClientRequest.get(`${webUrl}/`));
    expect(page.status).toBe(200);
    expect(page.text).toMatch(/<nav [^>]*aria-label="Main"/u);
    expect(page.text).toContain('data-state="signed-out"');
    expect(page.text).toContain("--color-sand: #F7EFE2;");
  }),
);

test(
  "answers the map manifest without an archive and an empty tile through both Workers",
  Effect.gen(function* () {
    const { apiUrl, webUrl } = yield* context;
    const manifest = yield* sendJson(HttpClientRequest.get(`${apiUrl}/map/manifest`), MapManifest);
    expect(manifest.status).toBe(200);
    expect(manifest.data.available).toBe(false);
    expect(manifest.data.tileUrlTemplate).toBeNull();
    expect(manifest.headers["cache-control"]).toBe("public, max-age=300");

    const tile = yield* sendText(HttpClientRequest.get(`${apiUrl}/tiles/0/0/0.mvt`));
    expect(tile.status).toBe(204);

    const proxied = yield* sendText(HttpClientRequest.get(`${webUrl}/api/tiles/0/0/0.mvt`));
    expect(proxied.status).toBe(204);
  }),
);

test(
  "renders the web pages and proxies a passkey session and a FIT import through the web Worker",
  Effect.gen(function* () {
    const { webUrl } = yield* context;
    const authenticator = yield* makeSoftwareAuthenticator;

    const signIn = yield* sendText(HttpClientRequest.get(`${webUrl}/signin`));
    expect(signIn.status).toBe(200);
    expect(signIn.text).toContain("Sign in with passkey");
    expect(signIn.text).toContain("Create account with passkey");

    const missing = yield* sendText(HttpClientRequest.get(`${webUrl}/nowhere`));
    expect(missing.status).toBe(404);
    expect(missing.text).toContain("Page not found.");

    // A browser page on this origin sends its own origin with every `POST`.
    const sameOrigin = { origin: new URL(webUrl).origin };

    // Registration through the `/api` proxy of the web Worker.
    const regOpts = yield* postJson(
      `${webUrl}/api/auth/passkey/register/options`,
      { deviceLabel: "Web Proxy Authenticator" },
      PasskeyRegisterOptionsResponse,
      sameOrigin,
    );
    expect(regOpts.status).toBe(200);
    const attestation = yield* authenticator.register(
      String(regOpts.data.options["challenge"]),
      "localhost",
      "http://localhost",
    );
    const regVerify = yield* postJson(
      `${webUrl}/api/auth/passkey/register/verify`,
      { challengeId: regOpts.data.challengeId, response: attestation },
      BrowserJsonObject,
      sameOrigin,
    );
    expect(regVerify.status).toBe(200);
    // The browser gets the `HttpOnly` cookie and no session token in the body.
    expect(regVerify.data).toStrictEqual(browserSession);
    const setCookie = regVerify.headers["set-cookie"] ?? "";
    expect(Str.startsWith(`${SESSION_COOKIE_NAME}=`)(setCookie)).toBe(true);
    expect(Str.includes("HttpOnly")(setCookie)).toBe(true);
    expect(setCookie).toContain("; Max-Age=31536000;");
    const cookie = { cookie: Str.split(";")(setCookie)[0] ?? "" };

    // Sign-in through the proxy also keeps the session token from the browser.
    const loginOpts = yield* postJson(
      `${webUrl}/api/auth/passkey/login/options`,
      {},
      PasskeyLoginOptionsResponse,
      sameOrigin,
    );
    expect(loginOpts.status).toBe(200);
    const assertion = yield* authenticator.authenticate(
      String(loginOpts.data.options["challenge"]),
      "localhost",
      "http://localhost",
    );
    const loginVerify = yield* postJson(
      `${webUrl}/api/auth/passkey/login/verify`,
      { challengeId: loginOpts.data.challengeId, response: assertion },
      BrowserJsonObject,
      sameOrigin,
    );
    expect(loginVerify.status).toBe(200);
    expect(loginVerify.data).toStrictEqual(browserSession);
    expect(Str.startsWith(`${SESSION_COOKIE_NAME}=`)(loginVerify.headers["set-cookie"] ?? "")).toBe(
      true,
    );

    // A page on another origin cannot write through the proxy, not even a logout.
    const crossOrigin = yield* sendText(
      HttpClientRequest.setHeaders(HttpClientRequest.post(`${webUrl}/api/auth/logout`), {
        ...cookie,
        origin: "https://attacker.example",
      }),
    );
    expect(crossOrigin.status).toBe(403);
    const crossSite = yield* sendText(
      HttpClientRequest.setHeaders(HttpClientRequest.post(`${webUrl}/api/auth/logout`), {
        ...cookie,
        "sec-fetch-site": "cross-site",
      }),
    );
    expect(crossSite.status).toBe(403);
    const stillSignedIn = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${webUrl}/api/auth/session`), cookie),
      SessionInfoResponse,
    );
    expect(stillSignedIn.status).toBe(200);

    // A passkey check in the open session: a challenge for this account, used one time, and no new cookie.
    const checkHeaders = { ...sameOrigin, ...cookie, "x-leveret-user": stillSignedIn.data.userId };
    const checkOpts = yield* postJson(
      `${webUrl}/api/auth/passkey/check/options`,
      {},
      PasskeyCheckOptionsResponse,
      checkHeaders,
    );
    expect(checkOpts.status).toBe(200);
    expect(checkOpts.data.options["allowCredentials"]).toStrictEqual([
      { id: authenticator.credentialId, transports: ["internal"], type: "public-key" },
    ]);
    const checkBody = {
      challengeId: checkOpts.data.challengeId,
      response: yield* authenticator.authenticate(
        String(checkOpts.data.options["challenge"]),
        "localhost",
        "http://localhost",
      ),
    };
    const verifyCheck = postJson(
      `${webUrl}/api/auth/passkey/check/verify`,
      checkBody,
      BrowserJsonObject,
      checkHeaders,
    );
    const checked = yield* verifyCheck;
    expect(checked.status).toBe(200);
    expect(checked.data).toStrictEqual({ ok: true });
    expect(checked.headers["set-cookie"]).toBeUndefined();
    expect((yield* verifyCheck).status).toBe(400);
    const checkStatus = yield* sendJson(
      HttpClientRequest.setHeaders(
        HttpClientRequest.get(`${webUrl}/api/auth/passkey/check`),
        cookie,
      ),
      PasskeyCheckStatus,
    );
    expect(checkStatus.data).toStrictEqual({ needed: false });

    // The server render of a signed-in user reads the API with the cookie of the browser.
    const emptyHome = yield* readPage(`${webUrl}/`, cookie);
    expect(emptyHome.status).toBe(200);
    expect(emptyHome.text).toContain('data-state="empty"');
    expect(emptyHome.text).toContain("No runs");
    expect(emptyHome.text).toContain("Sign out");

    const imported = yield* postJson(
      `${webUrl}/api/imports/fit`,
      {
        filename: "proxy.fit",
        fitBase64: buildSyntheticFitBase64("2026-10-16T07:30:00.000Z", 90),
        strydCpWatts: 280,
      },
      ImportFitResponse,
      { ...cookie, ...sameOrigin },
    );
    expect(imported.status).toBe(200);
    expect(imported.data.deduplicated).toBe(false);

    const home = yield* readPage(`${webUrl}/`, cookie);
    expect(home.text).toContain("proxy.fit");
    expect(home.text).toContain(`href="/runs/${imported.data.runId}"`);
    expect(home.text).not.toContain("NaN");

    const review = yield* readPage(`${webUrl}/runs/${imported.data.runId}`, cookie);
    expect(review.status).toBe(200);
    expect(review.text).toContain('data-lane="power"');
    expect(review.text).toContain('data-lane="pace"');
    expect(review.text).not.toContain("NaN");

    const fitness = yield* readPage(`${webUrl}/fitness`, cookie);
    expect(fitness.status).toBe(200);
    expect(fitness.text).toContain("Critical power");
    expect(fitness.text).not.toContain("NaN");

    const runs = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${webUrl}/api/runs`), cookie),
      RunListDocument,
    );
    expect(runs.data.runs).toHaveLength(1);
  }),
);

test(
  "binds the D1 accounts database with the initial users migration",
  Effect.gen(function* () {
    const { apiUrl } = yield* context;
    const ping = yield* sendJson(
      HttpClientRequest.get(`${apiUrl}/internal/test/accounts/ping`),
      AccountsPingResponse,
    );
    expect(ping.status).toBe(200);
    expect(ping.data.userCount).toBeGreaterThanOrEqual(0);
  }),
);

test(
  "upgrades a per-user SQLite Durable Object step by step and keeps the stores of two users apart",
  Effect.gen(function* () {
    const { apiUrl } = yield* context;
    const userA = "runner-spike-1";
    const userB = "runner-spike-2";

    const init = yield* postJson(
      `${apiUrl}/internal/test/user-store/${userA}/migrate`,
      { targetVersion: 1 },
      MigrateResult,
    );
    expect(init.status).toBe(200);
    expect(init.data).toEqual({ previousVersion: 0, currentVersion: 1 });

    const v1Snapshot = yield* sendJson(
      HttpClientRequest.get(`${apiUrl}/internal/test/user-store/${userA}/snapshot?targetVersion=1`),
      UserStoreSnapshot,
    );
    expect(v1Snapshot.status).toBe(200);
    expect(v1Snapshot.data).toEqual({ schemaVersion: 1, changeSeq: 0 });

    const v2Snapshot = yield* sendJson(
      HttpClientRequest.get(`${apiUrl}/internal/test/user-store/${userA}/snapshot?targetVersion=2`),
      UserStoreSnapshot,
    );
    expect(v2Snapshot.status).toBe(200);
    expect(v2Snapshot.data.schemaVersion).toBe(2);

    // The default targetVersion upgrades the store to the latest version.
    const upgraded = yield* sendJson(
      HttpClientRequest.get(`${apiUrl}/internal/test/user-store/${userA}/snapshot`),
      UserStoreSnapshot,
    );
    expect(upgraded.status).toBe(200);
    expect(upgraded.data).toEqual({ schemaVersion: LATEST_SCHEMA_VERSION, changeSeq: 0 });

    const otherUser = yield* sendJson(
      HttpClientRequest.get(`${apiUrl}/internal/test/user-store/${userB}/snapshot`),
      UserStoreSnapshot,
    );
    expect(otherUser.status).toBe(200);
    expect(otherUser.data).toEqual({ schemaVersion: LATEST_SCHEMA_VERSION, changeSeq: 0 });
  }),
);

test(
  "rejects unauthenticated runs and routing requests with 401",
  Effect.gen(function* () {
    const { apiUrl } = yield* context;
    const unauthRuns = yield* sendText(HttpClientRequest.get(`${apiUrl}/runs`));
    expect(unauthRuns.status).toBe(401);
    const unauthNext = yield* sendText(HttpClientRequest.get(`${apiUrl}/runs/next`));
    expect(unauthNext.status).toBe(401);
    const unauthSnap = yield* sendText(HttpClientRequest.post(`${apiUrl}/routes/snap`));
    expect(unauthSnap.status).toBe(401);
    const unauthRouter = yield* sendText(HttpClientRequest.get(`${apiUrl}/routes/router`));
    expect(unauthRouter.status).toBe(401);
  }),
);

test(
  "registers and signs in with a software WebAuthn authenticator, imports FIT idempotently, and reads runs and fitness",
  Effect.gen(function* () {
    const { apiUrl } = yield* context;
    const authenticator = yield* makeSoftwareAuthenticator;
    const rpId = "localhost";
    const origin = "http://localhost";

    // 1. Passkey registration ceremony
    const regOpts = yield* postJson(
      `${apiUrl}/auth/passkey/register/options`,
      { deviceLabel: "Stack Lane Authenticator" },
      PasskeyRegisterOptionsResponse,
    );
    expect(regOpts.status).toBe(200);
    const regChallenge = regOpts.data.options["challenge"];
    expect(typeof regChallenge).toBe("string");

    const attestation = yield* authenticator.register(String(regChallenge), rpId, origin);
    const regVerify = yield* postJson(
      `${apiUrl}/auth/passkey/register/verify`,
      {
        challengeId: regOpts.data.challengeId,
        deviceLabel: "Stack Lane Authenticator",
        response: attestation,
      },
      AuthSessionResponse,
    );
    expect(regVerify.status).toBe(200);
    expect(regVerify.data.userId.length).toBeGreaterThan(0);
    expect(regVerify.data.sessionToken.length).toBeGreaterThan(16);

    const setCookieHeader = regVerify.headers["set-cookie"] ?? "";
    expect(Str.includes(`${SESSION_COOKIE_NAME}=`)(setCookieHeader)).toBe(true);
    expect(Str.includes("HttpOnly")(setCookieHeader)).toBe(true);

    // 2. Passkey login ceremony with the same authenticator
    const loginOpts = yield* sendJson(
      HttpClientRequest.post(`${apiUrl}/auth/passkey/login/options`),
      PasskeyLoginOptionsResponse,
    );
    expect(loginOpts.status).toBe(200);
    const loginChallenge = loginOpts.data.options["challenge"];
    expect(typeof loginChallenge).toBe("string");

    const assertion = yield* authenticator.authenticate(String(loginChallenge), rpId, origin);
    const loginVerify = yield* postJson(
      `${apiUrl}/auth/passkey/login/verify`,
      {
        challengeId: loginOpts.data.challengeId,
        deviceLabel: "Stack Lane Login",
        response: assertion,
      },
      AuthSessionResponse,
    );
    expect(loginVerify.status).toBe(200);
    expect(loginVerify.data.userId).toBe(regVerify.data.userId);

    const bearerHeaders = {
      authorization: `Bearer ${loginVerify.data.sessionToken}`,
    };
    const cookieHeaders = {
      cookie: `${SESSION_COOKIE_NAME}=${loginVerify.data.sessionToken}`,
    };

    // 3. Verify GET /auth/session works with both cookie and bearer token
    const sessionViaCookie = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/auth/session`), cookieHeaders),
      SessionInfoResponse,
    );
    expect(sessionViaCookie.status).toBe(200);
    expect(sessionViaCookie.data.userId).toBe(regVerify.data.userId);

    const sessionViaBearer = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/auth/session`), bearerHeaders),
      SessionInfoResponse,
    );
    expect(sessionViaBearer.status).toBe(200);
    expect(sessionViaBearer.data.userId).toBe(regVerify.data.userId);

    // 4. Upload synthetic FIT file twice to verify R2 + UserStore idempotency/deduplication
    const fitBase64 = buildSyntheticFitBase64("2026-10-15T07:30:00.000Z", 60);
    const firstImport = yield* postJson(
      `${apiUrl}/imports/fit`,
      { filename: "tempo.fit", fitBase64, strydCpWatts: 285 },
      ImportFitResponse,
      bearerHeaders,
    );
    expect(firstImport.status).toBe(200);
    expect(firstImport.data.deduplicated).toBe(false);
    expect(firstImport.data.changeSeq).toBe(1);

    const secondImport = yield* postJson(
      `${apiUrl}/imports/fit`,
      { filename: "tempo.fit", fitBase64, strydCpWatts: 285 },
      ImportFitResponse,
      bearerHeaders,
    );
    expect(secondImport.status).toBe(200);
    expect(secondImport.data.deduplicated).toBe(true);
    expect(secondImport.data.runId).toBe(firstImport.data.runId);
    expect(secondImport.data.changeSeq).toBe(firstImport.data.changeSeq);

    // 5. Read back via GET /runs and GET /runs/:runId with R2 sample columns intact
    const listRes = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/runs`), cookieHeaders),
      RunListDocument,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.data.runs).toHaveLength(1);
    expect(listRes.data.runs[0]?.id).toBe(firstImport.data.runId);
    expect(listRes.data.runs[0]?.signature64.paceSecPerKm).toHaveLength(64);
    expect(listRes.data.runs[0]?.signature64.heartRateBpm).toHaveLength(64);

    const detailRes = yield* sendJson(
      HttpClientRequest.setHeaders(
        HttpClientRequest.get(`${apiUrl}/runs/${firstImport.data.runId}`),
        bearerHeaders,
      ),
      RunDetailDocument,
    );
    expect(detailRes.status).toBe(200);
    expect(detailRes.data.run.id).toBe(firstImport.data.runId);
    expect(detailRes.data.columns.elapsedSec).toHaveLength(60);
    expect(detailRes.data.columns.powerW[0]).toBe(270);
    expect(detailRes.data.columns.heartRateBpm[0]).toBe(150);
    expect(detailRes.data.columns.cadenceSpm[0]).toBe(178);

    // 6. Read GET /fitness report (60s run is below 120s CP fit minimum, so CP is null)
    const fitnessRes = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/fitness`), bearerHeaders),
      FitnessReportDocument,
    );
    expect(fitnessRes.status).toBe(200);
    expect(fitnessRes.data.latestCpWatts).toBeNull();
    expect(fitnessRes.data.series).toHaveLength(1);
    expect(fitnessRes.data.cpHistory).toHaveLength(1);
    expect(fitnessRes.data.cpHistory[0]?.strydCpWatts).toBe(285);

    // 7. Logout revokes session
    const logoutRes = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.post(`${apiUrl}/auth/logout`), bearerHeaders),
      LogoutResponse,
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.data.ok).toBe(true);

    const afterLogout = yield* sendText(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/runs`), bearerHeaders),
    );
    expect(afterLogout.status).toBe(401);
  }),
);

test(
  "pairs a fake watch by code, enforces watch session scope, and uploads recordings idempotently (ADR 0006 & 0009)",
  Effect.gen(function* () {
    const { apiUrl } = yield* context;
    const authenticator = yield* makeSoftwareAuthenticator;
    const rpId = "localhost";
    const origin = "http://localhost";

    // 1. Register a web user with a full-scoped session
    const regOpts = yield* postJson(
      `${apiUrl}/auth/passkey/register/options`,
      { deviceLabel: "Watch Pairing Web" },
      PasskeyRegisterOptionsResponse,
    );
    const attestation = yield* authenticator.register(
      String(regOpts.data.options["challenge"]),
      rpId,
      origin,
    );
    const regVerify = yield* postJson(
      `${apiUrl}/auth/passkey/register/verify`,
      {
        challengeId: regOpts.data.challengeId,
        deviceLabel: "Watch Pairing Web",
        response: attestation,
      },
      AuthSessionResponse,
    );
    expect(regVerify.status).toBe(200);
    const fullHeaders = { authorization: `Bearer ${regVerify.data.sessionToken}` };

    // 2. Fake watch requests a pairing code and polls while pending
    const watchCode = yield* postJson(
      `${apiUrl}/auth/watch/code`,
      { deviceLabel: "Apple Watch Ultra 2" },
      WatchCodeResponse,
    );
    expect(watchCode.status).toBe(200);
    expect(watchCode.data.code).toHaveLength(6);

    const pendingPoll = yield* postJson(
      `${apiUrl}/auth/watch/poll`,
      { code: watchCode.data.code, pollSecret: watchCode.data.pollSecret },
      WatchPollResponse,
    );
    expect(pendingPoll.status).toBe(200);
    expect(pendingPoll.data).toEqual({ status: "pending" });

    // 3. Web user claims the code, minting a watch-scoped session
    const claimRes = yield* postJson(
      `${apiUrl}/auth/watch/claim`,
      { code: watchCode.data.code },
      WatchClaimResponse,
      fullHeaders,
    );
    expect(claimRes.status).toBe(200);
    expect(claimRes.data.ok).toBe(true);

    // Rate limit enforces 429 on excessive watch claim attempts for one user
    let lastClaimStatus = 0;
    for (let attempt = 0; attempt < 11; attempt += 1) {
      const attemptRes = yield* Effect.flatMap(
        HttpClientRequest.bodyJson(
          HttpClientRequest.setHeaders(
            HttpClientRequest.post(`${apiUrl}/auth/watch/claim`),
            fullHeaders,
          ),
          { code: "ZZZZZZ" },
        ).pipe(Effect.orDie),
        sendText,
      );
      lastClaimStatus = attemptRes.status;
    }
    expect(lastClaimStatus).toBe(429);

    // 4. Watch polls once and receives the single-use watch-scoped bearer token
    const claimedPoll = yield* postJson(
      `${apiUrl}/auth/watch/poll`,
      { code: watchCode.data.code, pollSecret: watchCode.data.pollSecret },
      WatchPollResponse,
    );
    expect(claimedPoll.status).toBe(200);
    expect(claimedPoll.data.status).toBe("claimed");
    if (claimedPoll.data.status !== "claimed") {
      return;
    }
    expect(claimedPoll.data.userId).toBe(regVerify.data.userId);
    const watchHeaders = { authorization: `Bearer ${claimedPoll.data.sessionToken}` };

    // Second poll is rejected (single-use handoff)
    const replayPoll = yield* Effect.flatMap(
      HttpClientRequest.bodyJson(HttpClientRequest.post(`${apiUrl}/auth/watch/poll`), {
        code: watchCode.data.code,
        pollSecret: watchCode.data.pollSecret,
      }).pipe(Effect.orDie),
      sendText,
    );
    expect(replayPoll.status).toBe(401);

    // 5. Watch-scoped token is allowed on GET /runs/next, forbidden (403) on web/account routes
    const nextRuns = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/runs/next`), watchHeaders),
      PreparedRuns,
    );
    expect(nextRuns.status).toBe(200);
    expect(nextRuns.data).toEqual({ version: 1, runs: [] });

    const forbiddenRuns = yield* sendText(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/runs`), watchHeaders),
    );
    expect(forbiddenRuns.status).toBe(403);

    const forbiddenClaim = yield* Effect.flatMap(
      HttpClientRequest.bodyJson(
        HttpClientRequest.setHeaders(
          HttpClientRequest.post(`${apiUrl}/auth/watch/claim`),
          watchHeaders,
        ),
        { code: "ABCDEF" },
      ).pipe(Effect.orDie),
      sendText,
    );
    expect(forbiddenClaim.status).toBe(403);

    // 6. Fake watch builds a version 1 LVRR recording
    const runId = "0195b6e0-7c00-7000-8000-000000000099";
    const encoded = yield* encodeRecording({
      header: {
        version: RECORDING_FORMAT_VERSION,
        runId,
        preparedRunId: "2026-12-16-intervals",
        family: "reps",
        powerSource: "pod",
        device: "Apple Watch Ultra 2",
        startedAt: Date.parse("2026-12-16T08:00:00.000Z"),
        sampleRateHz: 1,
        columns: [
          "elapsedSec",
          "powerW",
          "heartRateBpm",
          "speedMps",
          "cadenceSpm",
          "altitudeM",
          "distanceM",
          "lat",
          "lon",
        ],
        stepEvents: [
          {
            stepIndex: 0,
            name: "Warm-up",
            kind: "warmUp",
            startedAtSec: 0,
            endedAtSec: 5,
            target: { type: "power", minWatts: 190, maxWatts: 220 },
            plannedDurationSec: 5,
          },
          {
            stepIndex: 1,
            name: "Rep 1",
            kind: "work",
            startedAtSec: 5,
            endedAtSec: 10,
            target: { type: "power", minWatts: 300, maxWatts: 325 },
            plannedDurationSec: 5,
          },
        ],
      },
      samples: {
        elapsedSec: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
        powerW: [200, 205, 210, 208, 212, 310, 315, 318, 312, 308],
        heartRateBpm: [130, 132, 134, 136, 138, 154, 158, 162, 164, 166],
        speedMps: [3.1, 3.15, 3.2, 3.2, 3.25, 4.1, 4.15, 4.2, 4.15, 4.1],
        cadenceSpm: [172, 172, 174, 174, 174, 184, 186, 186, 184, 184],
        altitudeM: [10, 10.1, 10.2, 10.3, 10.4, 10.7, 11.0, 11.2, 11.3, 11.4],
        distanceM: [0, 3.1, 6.3, 9.5, 12.8, 16.9, 21.1, 25.3, 29.4, 33.5],
        lat: [
          52.3676, 52.36763, 52.36766, 52.36769, 52.36772, 52.36776, 52.3678, 52.36784, 52.36788,
          52.36792,
        ],
        lon: [
          4.9041, 4.90413, 4.90416, 4.90419, 4.90422, 4.90426, 4.9043, 4.90434, 4.90438, 4.90442,
        ],
      },
    }).pipe(Effect.orDie);
    const recordingBase64 = bytesToBase64(encoded.bytes);

    // 7. Wrong hash is refused with 400 and writes no run row
    const badHashRes = yield* putRaw(
      `${apiUrl}/runs/${runId}/recording`,
      { sha256: Str.repeat(64)("0"), recordingBase64 },
      watchHeaders,
    );
    expect(badHashRes.status).toBe(400);

    const runsAfterBadHash = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/runs`), fullHeaders),
      RunListDocument,
    );
    expect(runsAfterBadHash.data.runs).toHaveLength(0);

    // 8. Upload the exact same recording 3 times (2 in parallel + 1 sequential)
    const [parallelA, parallelB] = yield* Effect.all(
      [
        putJson(
          `${apiUrl}/runs/${runId}/recording`,
          { sha256: encoded.sha256, recordingBase64 },
          UploadRecordingReceipt,
          watchHeaders,
        ),
        putJson(
          `${apiUrl}/runs/${runId}/recording`,
          { sha256: encoded.sha256, recordingBase64 },
          UploadRecordingReceipt,
          watchHeaders,
        ),
      ],
      { concurrency: "unbounded" },
    );
    expect(parallelA.status).toBe(200);
    expect(parallelB.status).toBe(200);
    expect(parallelA.data.runId).toBe(runId);
    expect(parallelA.data.sha256).toBe(encoded.sha256);
    expect(parallelB.data.runId).toBe(runId);
    expect(parallelB.data.sha256).toBe(encoded.sha256);

    const thirdSequential = yield* putJson(
      `${apiUrl}/runs/${runId}/recording`,
      { sha256: encoded.sha256, recordingBase64 },
      UploadRecordingReceipt,
      watchHeaders,
    );
    expect(thirdSequential.status).toBe(200);
    expect(thirdSequential.data).toEqual({
      version: RECORDING_FORMAT_VERSION,
      runId,
      sha256: encoded.sha256,
      deduplicated: true,
    });

    // Only 1 run row exists in UserStore, with stepResults intact
    const runsAfterUpload = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/runs`), fullHeaders),
      RunListDocument,
    );
    expect(runsAfterUpload.data.runs).toHaveLength(1);
    expect(runsAfterUpload.data.runs[0]?.id).toBe(runId);
    expect(runsAfterUpload.data.runs[0]?.family).toBe("reps");

    const detail = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/runs/${runId}`), fullHeaders),
      RunDetailDocument,
    );
    expect(detail.status).toBe(200);
    expect(detail.data.stepResults).toHaveLength(2);
    expect(detail.data.stepResults?.[1]?.name).toBe("Rep 1");
    expect(detail.data.stepResults?.[1]?.inTargetPct).toBe(100);

    // 9. Different recording content for the same runId returns 409 Conflict
    const differentEncoded = yield* encodeRecording({
      header: {
        version: RECORDING_FORMAT_VERSION,
        runId,
        preparedRunId: null,
        powerSource: "watch",
        device: "Apple Watch Ultra 2",
        startedAt: Date.parse("2026-12-16T08:00:00.000Z"),
        sampleRateHz: 1,
        columns: ["elapsedSec", "powerW"],
        stepEvents: [],
      },
      samples: {
        elapsedSec: [0, 1],
        powerW: [250, 255],
        heartRateBpm: [140, 142],
        speedMps: [3.4, 3.4],
        cadenceSpm: [176, 176],
        altitudeM: [10, 10],
        distanceM: [0, 3.4],
        lat: [null, null],
        lon: [null, null],
      },
    }).pipe(Effect.orDie);

    const conflictRes = yield* putRaw(
      `${apiUrl}/runs/${runId}/recording`,
      {
        sha256: differentEncoded.sha256,
        recordingBase64: bytesToBase64(differentEncoded.bytes),
      },
      watchHeaders,
    );
    expect(conflictRes.status).toBe(409);
  }),
);

test(
  "takes a saved workout from the plan to the watch and links the recording in the review",
  Effect.gen(function* () {
    const { apiUrl } = yield* context;
    const authenticator = yield* makeSoftwareAuthenticator;
    const rpId = "localhost";
    const origin = "http://localhost";

    // 1. Register user and pair a watch-scoped bearer token
    const regOpts = yield* postJson(
      `${apiUrl}/auth/passkey/register/options`,
      { deviceLabel: "CP Compile Web" },
      PasskeyRegisterOptionsResponse,
    );
    const attestation = yield* authenticator.register(
      String(regOpts.data.options["challenge"]),
      rpId,
      origin,
    );
    const regVerify = yield* postJson(
      `${apiUrl}/auth/passkey/register/verify`,
      {
        challengeId: regOpts.data.challengeId,
        deviceLabel: "CP Compile Web",
        response: attestation,
      },
      AuthSessionResponse,
    );
    expect(regVerify.status).toBe(200);
    const fullHeaders = { authorization: `Bearer ${regVerify.data.sessionToken}` };

    const watchCode = yield* postJson(
      `${apiUrl}/auth/watch/code`,
      { deviceLabel: "Apple Watch Ultra 2" },
      WatchCodeResponse,
    );
    const claimRes = yield* postJson(
      `${apiUrl}/auth/watch/claim`,
      { code: watchCode.data.code },
      WatchClaimResponse,
      fullHeaders,
    );
    expect(claimRes.status).toBe(200);

    const claimedPoll = yield* postJson(
      `${apiUrl}/auth/watch/poll`,
      { code: watchCode.data.code, pollSecret: watchCode.data.pollSecret },
      WatchPollResponse,
    );
    expect(claimedPoll.status).toBe(200);
    expect(claimedPoll.data.status).toBe("claimed");
    if (claimedPoll.data.status !== "claimed") {
      return;
    }
    const watchHeaders = { authorization: `Bearer ${claimedPoll.data.sessionToken}` };

    // 2. Import a 10-minute run whose power profile follows P(t) = 300 + 15000 / t exactly
    // (120s at 425 W followed by 480s at 300 W), fitting CP = 300 W.
    const cpFitBase64 = buildSyntheticFitBase64("2026-10-18T22:30:00.000Z", 600, (second) =>
      second < 120 ? 425 : 300,
    );
    const imported = yield* postJson(
      `${apiUrl}/imports/fit`,
      { filename: "cp-fit.fit", fitBase64: cpFitBase64, timeZone: "Europe/Amsterdam" },
      ImportFitResponse,
      fullHeaders,
    );
    expect(imported.status).toBe(200);
    const importedRun = yield* sendJson(
      HttpClientRequest.setHeaders(
        HttpClientRequest.get(`${apiUrl}/runs/${imported.data.runId}`),
        fullHeaders,
      ),
      RunDetailDocument,
    );
    expect(importedRun.data.run).toMatchObject({
      timeZone: "Europe/Amsterdam",
      localDate: "2026-10-19",
    });

    const fitness = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/fitness`), fullHeaders),
      FitnessReportDocument,
    );
    expect(fitness.status).toBe(200);
    expect(fitness.data.latestCpWatts).toBe(300);

    // 3. Save the threshold workout, make a route and schedule both for today.
    const planItemUrl = (path: string): string => `${apiUrl}${path}`;
    const saved = yield* putJson(
      planItemUrl("/workouts/w-threshold"),
      {
        workout: { ...THRESHOLD_5X4M_WORKOUT, id: "w-threshold", name: "Mine" },
        autoName: true,
      },
      WorkoutResponse,
      fullHeaders,
    );
    expect(saved.status).toBe(200);
    expect(saved.data.workout).toMatchObject({
      revision: 1,
      workout: { name: "5 x 4 min threshold" },
    });

    const route = yield* postJson(
      planItemUrl("/routes"),
      {
        name: "Plan Loop",
        distanceM: 5000,
        elevationGainM: 10,
        shape: "loop",
        polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
      },
      RouteResponse,
      fullHeaders,
    );
    const { today } = (yield* sendJson(
      HttpClientRequest.setHeaders(
        HttpClientRequest.get(planItemUrl("/scheduled-runs?from=2026-01-01&to=2026-01-02")),
        fullHeaders,
      ),
      ScheduledRunListDocument,
    )).data;
    const schedule = {
      date: today,
      source: { type: "saved", workoutId: "w-threshold" },
      routeId: route.data.route.id,
      status: "planned",
    };
    const scheduled = yield* putJson(
      planItemUrl("/scheduled-runs/s-1"),
      schedule,
      ScheduledRunResponse,
      fullHeaders,
    );
    expect(scheduled.data.run).toMatchObject({ id: "s-1", revision: 1, status: "planned" });

    // The Durable Object returns the reason of a refused write through its RPC.
    const stale = yield* putRaw(
      planItemUrl("/scheduled-runs/s-1"),
      { ...schedule, status: "skipped" },
      fullHeaders,
    );
    expect(stale.status).toBe(409);
    const invalid = yield* putRaw(
      planItemUrl("/scheduled-runs/s-2"),
      { ...schedule, routeId: "route_none" },
      fullHeaders,
    );
    expect(invalid.status).toBe(400);
    const refusedWatch = yield* putRaw(planItemUrl("/scheduled-runs/s-2"), schedule, watchHeaders);
    expect(refusedWatch.status).toBe(403);

    // 4. The watch reads the plan in both versions.
    const prepared = yield* sendJson(
      HttpClientRequest.setHeaders(
        HttpClientRequest.get(planItemUrl("/prepared-runs")),
        watchHeaders,
      ),
      PreparedRunSet,
    );
    expect(prepared.status).toBe(200);
    expect(prepared.data).toMatchObject({
      version: 2,
      runs: [{ id: "sr.s-1.1", scheduledRunId: "s-1", routeId: route.data.route.id }],
      routes: [{ id: route.data.route.id }],
    });

    const nextRuns = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/runs/next`), watchHeaders),
      PreparedRuns,
    );
    expect(nextRuns.status).toBe(200);
    expect(nextRuns.data.version).toBe(1);
    expect(nextRuns.data.runs).toHaveLength(1);

    const compiled = nextRuns.data.runs[0];
    expect(compiled?.name).toBe("5 x 4 min threshold");
    expect(compiled?.family).toBe("reps");
    expect(compiled?.steps).toHaveLength(12);
    expect(compiled?.steps[0]).toEqual({
      name: "Warm-up",
      kind: "warmUp",
      end: { type: "time", seconds: 600 },
      target: { type: "power", minWatts: 210, maxWatts: 240 },
    });
    expect(compiled?.steps[1]).toEqual({
      name: "Threshold 1 of 5",
      kind: "work",
      end: { type: "time", seconds: 240 },
      target: { type: "power", minWatts: 294, maxWatts: 306 },
    });
    expect(compiled?.steps[2]).toEqual({
      name: "Recovery 1 of 5",
      kind: "recovery",
      end: { type: "time", seconds: 120 },
      target: { type: "power", minWatts: 195, maxWatts: 225 },
    });
    expect(compiled?.steps[11]).toEqual({
      name: "Cool-down",
      kind: "coolDown",
      end: { type: "time", seconds: 600 },
      target: { type: "power", minWatts: 195, maxWatts: 225 },
    });

    // 5. Two clients write from one revision at the same time, and one of them gets the conflict.
    const later = { ...schedule, date: "2027-01-05" };
    yield* putRaw(planItemUrl("/scheduled-runs/s-race"), later, fullHeaders);
    const race = yield* Effect.all(
      Arr.map(["2027-01-06", "2027-01-07"], (date) =>
        putRaw(
          planItemUrl("/scheduled-runs/s-race"),
          { ...later, date, baseRevision: 1 },
          fullHeaders,
        ),
      ),
      { concurrency: "unbounded" },
    );
    expect(
      Arr.sort(
        Arr.map(race, (reply) => reply.status),
        Order.Number,
      ),
    ).toEqual([200, 409]);

    // 6. The recording of the watch links the scheduled run, one time.
    const runId = "0195b6e0-7c00-7000-8000-0000000000d1";
    const recording = yield* encodeRecording({
      header: {
        version: RECORDING_FORMAT_VERSION,
        runId,
        preparedRunId: "sr.s-1.1",
        family: "reps",
        powerSource: "pod",
        device: "Apple Watch Ultra 2",
        startedAt: DateTime.toEpochMillis(yield* DateTime.now),
        timeZone: "Europe/Amsterdam",
        sampleRateHz: 1,
        columns: ["elapsedSec", "powerW", "heartRateBpm", "speedMps", "distanceM"],
        stepEvents: [],
      },
      samples: {
        elapsedSec: Array.from({ length: 60 }, (_, second) => second),
        powerW: Array.from({ length: 60 }, () => 250),
        heartRateBpm: Array.from({ length: 60 }, () => 150),
        speedMps: Array.from({ length: 60 }, () => 3),
        cadenceSpm: Array.from({ length: 60 }, () => 176),
        altitudeM: Array.from({ length: 60 }, () => 10),
        distanceM: Array.from({ length: 60 }, (_, second) => second * 3),
        lat: Array.from({ length: 60 }, () => 52.3),
        lon: Array.from({ length: 60 }, () => 4.9),
      },
    }).pipe(Effect.orDie);
    const upload = {
      sha256: recording.sha256,
      recordingBase64: bytesToBase64(recording.bytes),
    };
    for (const deduplicated of [false, true]) {
      const receipt = yield* putJson(
        planItemUrl(`/runs/${runId}/recording`),
        upload,
        UploadRecordingReceipt,
        watchHeaders,
      );
      expect(receipt.data).toMatchObject({ runId, deduplicated });
    }

    const review = yield* sendJson(
      HttpClientRequest.setHeaders(
        HttpClientRequest.get(planItemUrl(`/runs/${runId}`)),
        fullHeaders,
      ),
      RunDetailDocument,
    );
    expect(review.data.run).toMatchObject({ scheduledRunId: "s-1", timeZone: "Europe/Amsterdam" });
    expect(review.data.planned).toMatchObject({
      scheduledRunId: "s-1",
      workout: { name: "5 x 4 min threshold" },
      route: { name: "Plan Loop" },
    });
  }),
);

const patchJson = <S extends Schema.Top>(
  url: string,
  body: unknown,
  schema: S,
  headers?: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const base = yield* HttpClientRequest.bodyJson(HttpClientRequest.patch(url), body);
    const request = headers === undefined ? base : HttpClientRequest.setHeaders(base, headers);
    return yield* sendJson(request, schema);
  }).pipe(Effect.orDie);

test(
  "supports CRUD for runs patch/delete, records, shoes, routes, stretches, and settings",
  Effect.gen(function* () {
    const { apiUrl } = yield* context;
    const authenticator = yield* makeSoftwareAuthenticator;
    const regOpts = yield* postJson(
      `${apiUrl}/auth/passkey/register/options`,
      { deviceLabel: "Wave1 CRUD" },
      PasskeyRegisterOptionsResponse,
    );
    const attestation = yield* authenticator.register(
      String(regOpts.data.options["challenge"]),
      "localhost",
      "http://localhost",
    );
    const regVerify = yield* postJson(
      `${apiUrl}/auth/passkey/register/verify`,
      {
        challengeId: regOpts.data.challengeId,
        deviceLabel: "Wave1 CRUD",
        response: attestation,
      },
      AuthSessionResponse,
    );
    const headers = { authorization: `Bearer ${regVerify.data.sessionToken}` };

    // Import a 6-minute run at 3.5 m/s (~1260 m) so 1k Best Effort is extracted.
    const fitBase64 = buildSyntheticFitBase64("2026-11-10T07:30:00.000Z", 360, () => 270);
    const imported = yield* postJson(
      `${apiUrl}/imports/fit`,
      { filename: "wave1.fit", fitBase64 },
      ImportFitResponse,
      headers,
    );
    expect(imported.status).toBe(200);
    const runId = imported.data.runId;

    // Shoes: create, assign to run, list with loggedKm, patch.
    const createdShoe = yield* postJson(
      `${apiUrl}/shoes`,
      {
        brand: "Saucony",
        model: "Endorphin Speed 4",
        startingKm: 5,
        limitKm: 500,
        defaultFamilies: ["reps"],
      },
      ShoeResponse,
      headers,
    );
    expect(createdShoe.status).toBe(200);

    const patchedRun = yield* patchJson(
      `${apiUrl}/runs/${runId}`,
      {
        title: "Canal steady",
        family: "steady_hard",
        shoeId: createdShoe.data.shoe.id,
        effort: 4,
        note: "Smooth rhythm",
        surface: "road",
      },
      UpdateRunResponse,
      headers,
    );
    expect(patchedRun.status).toBe(200);
    expect(patchedRun.data.run.title).toBe("Canal steady");
    expect(patchedRun.data.run.shoeId).toBe(createdShoe.data.shoe.id);

    const shoes = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/shoes`), headers),
      ShoeListDocument,
    );
    expect(shoes.status).toBe(200);
    expect(shoes.data.shoes[0]?.loggedKm).toBeGreaterThan(1);

    const patchedShoe = yield* patchJson(
      `${apiUrl}/shoes/${createdShoe.data.shoe.id}`,
      { customName: "Tempo pair" },
      ShoeResponse,
      headers,
    );
    expect(patchedShoe.status).toBe(200);
    expect(patchedShoe.data.shoe.customName).toBe("Tempo pair");

    // Records: 1000m best effort extracted from the imported FIT run.
    const records = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/records`), headers),
      RecordsDocument,
    );
    expect(records.status).toBe(200);
    const oneKm = Option.getOrUndefined(
      Arr.findFirst(records.data.distances, (d) => d.distanceM === 1000),
    );
    expect(oneKm?.allTime).toHaveLength(1);

    // Routes: create, list, delete.
    const createdRoute = yield* postJson(
      `${apiUrl}/routes`,
      {
        name: "Park 5k",
        distanceM: 5000,
        elevationGainM: 25,
        shape: "loop",
        surfaceBreakdown: [{ label: "asphalt", pct: 100 }],
        waytypeBreakdown: [{ label: "path", pct: 100 }],
        polyline: "poly_stack",
      },
      RouteResponse,
      headers,
    );
    expect(createdRoute.status).toBe(200);

    const routes = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/routes`), headers),
      RouteListDocument,
    );
    expect(routes.data.routes).toHaveLength(1);

    // Routing without a Valhalla service: direct legs and a synthetic profile.
    const snapped = yield* postJson(
      `${apiUrl}/routes/snap`,
      {
        waypoints: [
          { lat: 52.3731, lon: 4.8926 },
          { lat: 52.3747, lon: 4.8841 },
          { lat: 52.3615, lon: 4.8785 },
        ],
        preference: "pedestrian",
        snapToPaths: true,
      },
      SnapRouteResponse,
      headers,
    );
    expect(snapped.status).toBe(200);
    expect(snapped.data.routingSource).toBe("direct");
    expect(snapped.data.fallbackReason).toBe("unconfigured");
    expect(snapped.data.distanceM).toBeCloseTo(2120, 0);
    expect(snapped.data.legs).toHaveLength(2);

    const lineElevation = yield* postJson(
      `${apiUrl}/routes/elevation`,
      { polyline: snapped.data.polyline },
      RouteElevationResponse,
      headers,
    );
    expect(lineElevation.status).toBe(200);
    expect(lineElevation.data.elevation.source).toBe("synthetic");

    const router = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/routes/router`), headers),
      RouterStatus,
    );
    expect(router.data).toEqual({ version: 1, configured: false, state: "unconfigured" });

    // Stretches: create with an attempt and verify efficiencyWPerBpm, then list.
    const createdStretch = yield* postJson(
      `${apiUrl}/stretches`,
      {
        name: "Overpass climb",
        routeId: createdRoute.data.route.id,
        distanceM: 450,
        elevationGainM: 18,
        avgGradePct: 4.0,
        attempts: [
          {
            runId,
            date: "2026-11-10",
            elapsedSeconds: 110,
            averagePowerW: 300,
            averageHeartRateBpm: 160,
          },
        ],
      },
      StretchResponse,
      headers,
    );
    expect(createdStretch.status).toBe(200);
    expect(createdStretch.data.stretch.attempts[0]?.efficiencyWPerBpm).toBeCloseTo(1.875, 3);

    const stretches = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/stretches`), headers),
      StretchListDocument,
    );
    expect(stretches.data.stretches).toHaveLength(1);

    const deletedRoute = yield* sendJson(
      HttpClientRequest.setHeaders(
        HttpClientRequest.delete(`${apiUrl}/routes/${createdRoute.data.route.id}`),
        headers,
      ),
      DeleteRouteResponse,
    );
    expect(deletedRoute.status).toBe(200);
    expect(deletedRoute.data.deletedRouteId).toBe(createdRoute.data.route.id);

    // Settings: get defaults, patch, and verify persistence.
    const initialSettings = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/settings`), headers),
      SettingsDocument,
    );
    expect(initialSettings.status).toBe(200);
    expect(initialSettings.data.settings.distanceUnit).toBe("km");

    const updatedSettings = yield* patchJson(
      `${apiUrl}/settings`,
      {
        distanceUnit: "mi",
        powerDisplay: "percent_cp",
        tempUnit: "f",
        powerSmoothingSec: 10,
        autoPauseEasy: false,
        cpMode: "manual",
        manualCpWatts: 290,
      },
      SettingsDocument,
      headers,
    );
    expect(updatedSettings.status).toBe(200);
    expect(updatedSettings.data.settings.distanceUnit).toBe("mi");
    expect(updatedSettings.data.settings.manualCpWatts).toBe(290);

    // Delete run and verify records are cleaned up.
    const deletedRun = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.delete(`${apiUrl}/runs/${runId}`), headers),
      DeleteRunResponse,
    );
    expect(deletedRun.status).toBe(200);
    expect(deletedRun.data.deletedRunId).toBe(runId);

    const recordsAfter = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/records`), headers),
      RecordsDocument,
    );
    const oneKmAfter = Option.getOrUndefined(
      Arr.findFirst(recordsAfter.data.distances, (d) => d.distanceM === 1000),
    );
    expect(oneKmAfter?.allTime).toHaveLength(0);
  }),
);

test(
  "supports Wave 3 run trim/restore/export, training plan persistence, and account lifecycle",
  Effect.gen(function* () {
    const { apiUrl, webUrl } = yield* context;
    const authenticator = yield* makeSoftwareAuthenticator;
    const regOpts = yield* postJson(
      `${apiUrl}/auth/passkey/register/options`,
      { deviceLabel: "Wave3 Web" },
      PasskeyRegisterOptionsResponse,
    );
    const attestation = yield* authenticator.register(
      String(regOpts.data.options["challenge"]),
      "localhost",
      "http://localhost",
    );
    const regVerify = yield* postJson(
      `${apiUrl}/auth/passkey/register/verify`,
      {
        challengeId: regOpts.data.challengeId,
        deviceLabel: "Wave3 Web",
        response: attestation,
      },
      AuthSessionResponse,
    );
    const headers = { authorization: `Bearer ${regVerify.data.sessionToken}` };

    // Create a second full session via passkey login
    const loginOpts = yield* postJson(
      `${apiUrl}/auth/passkey/login/options`,
      {},
      PasskeyLoginOptionsResponse,
    );
    const assertion = yield* authenticator.authenticate(
      String(loginOpts.data.options["challenge"]),
      "localhost",
      "http://localhost",
    );
    const loginVerify = yield* postJson(
      `${apiUrl}/auth/passkey/login/verify`,
      {
        challengeId: loginOpts.data.challengeId,
        deviceLabel: "Wave3 Phone",
        response: assertion,
      },
      AuthSessionResponse,
    );

    // Pair a watch credential
    const watchCode = yield* postJson(
      `${apiUrl}/auth/watch/code`,
      { deviceLabel: "Wave3 Watch" },
      WatchCodeResponse,
    );
    const watchClaim = yield* postJson(
      `${apiUrl}/auth/watch/claim`,
      { code: watchCode.data.code, deviceLabel: "Wave3 Watch" },
      WatchClaimResponse,
      headers,
    );
    expect(watchClaim.status).toBe(200);
    const watchPoll = yield* postJson(
      `${apiUrl}/auth/watch/poll`,
      { code: watchCode.data.code, pollSecret: watchCode.data.pollSecret },
      WatchPollResponse,
    );
    expect(watchPoll.data.status).toBe("claimed");

    // Import a synthetic FIT run (300s)
    const fitBase64 = buildSyntheticFitBase64("2026-11-15T07:30:00.000Z", 300, () => 280);
    const fitBytes = Buffer.from(fitBase64, "base64");
    const imported = yield* postJson(
      `${apiUrl}/imports/fit`,
      {
        filename: "wave3-tempo.fit",
        fitBase64,
      },
      ImportFitResponse,
      headers,
    );
    expect(imported.status).toBe(200);
    const runId = imported.data.runId;

    // Trim the run to [30, 240]
    const trimmed = yield* postJson(
      `${apiUrl}/runs/${runId}/trim`,
      { startSec: 30, endSec: 240 },
      RunDetailDocument,
      headers,
    );
    expect(trimmed.status).toBe(200);
    expect(trimmed.data.trim).toEqual({ startSec: 30, endSec: 240 });
    expect(trimmed.data.canRestore).toBe(true);
    expect(trimmed.data.run.durationSec).toBe(210);

    // Export returns the original untrimmed FIT bytes
    const client = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
    const exportResponse = yield* client.execute(
      HttpClientRequest.setHeaders(
        HttpClientRequest.get(`${apiUrl}/runs/${runId}/export`),
        headers,
      ),
    );
    expect(exportResponse.status).toBe(200);
    const exportedBytes = new Uint8Array(yield* exportResponse.arrayBuffer);
    expect(exportedBytes.byteLength).toBe(fitBytes.byteLength);

    // Restore returns original duration and clears trim
    const restored = yield* postJson(
      `${apiUrl}/runs/${runId}/restore`,
      {},
      RunDetailDocument,
      headers,
    );
    expect(restored.status).toBe(200);
    expect(restored.data.trim).toBeNull();
    expect(restored.data.canRestore).toBe(false);
    expect(restored.data.run.durationSec).toBe(300);

    // Plan persistence round-trip
    const initialPlan = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/plan`), headers),
      TrainingPlanDocument,
    );
    expect(initialPlan.data.plan).toBeNull();

    const savedPlan = yield* putJson(
      `${apiUrl}/plan`,
      {
        goalRace: {
          name: "Berlin Marathon",
          date: "2027-09-26",
          distanceKm: 42.195,
          targetMinSec: 9900,
          targetMaxSec: 10200,
        },
        blockWeeks: [
          {
            weekNumber: 1,
            startDate: "2027-07-05",
            phase: "base",
            loadBudget: 340,
            longRunKm: 22,
            isDeload: false,
            isBRace: false,
          },
        ],
        adaptations: [
          {
            id: "a1",
            kind: "b_race",
            startDate: "2027-08-29",
            endDate: "2027-08-29",
            capacityPct: 80,
          },
        ],
      },
      TrainingPlanDocument,
      headers,
    );
    expect(savedPlan.status).toBe(200);
    expect(savedPlan.data.plan?.goalRace?.name).toBe("Berlin Marathon");

    // Account sessions: list, revoke phone session, verify export
    const sessionsDoc = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/account/sessions`), headers),
      AccountSessionsDocument,
    );
    expect(sessionsDoc.data.sessions).toHaveLength(3);

    const revoked = yield* sendJson(
      HttpClientRequest.setHeaders(
        HttpClientRequest.delete(`${apiUrl}/account/sessions/${loginVerify.data.deviceId}`),
        headers,
      ),
      RevokeSessionResponse,
    );
    expect(revoked.status).toBe(200);
    expect(revoked.data.revokedSessionId).toBe(loginVerify.data.deviceId);

    const exportDoc = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/account/export`), headers),
      AccountExportDocument,
    );
    expect(exportDoc.status).toBe(200);
    expect(exportDoc.data.plan?.goalRace?.name).toBe("Berlin Marathon");
    expect(exportDoc.data.runs).toHaveLength(1);

    yield* expectFirstArchive(apiUrl, headers, exportDoc.data);

    // A download link of the web page works only for the user that the page shows.
    const cookie = { cookie: `${SESSION_COOKIE_NAME}=${regVerify.data.sessionToken}` };
    for (const path of ["/account/export?", "/account/export/files?archive=0&"]) {
      const download = (userId: string) =>
        sendBytes(
          HttpClientRequest.setHeaders(
            HttpClientRequest.get(`${webUrl}/api${path}page-user=${userId}`),
            cookie,
          ),
        );
      expect((yield* download(regVerify.data.userId)).status, path).toBe(200);
      expect((yield* download("another-user")).status, path).toBe(401);
    }

    // Account deletion schedule (revokes watch) and cancel
    const scheduled = yield* postJson(
      `${apiUrl}/account/deletion`,
      {},
      AccountDeletionStatus,
      headers,
    );
    expect(scheduled.status).toBe(200);
    expect(scheduled.data.scheduledFor).not.toBeNull();
    expect(scheduled.data.counts.runs).toBe(1);
    expect(scheduled.data.counts.sessions).toBe(1);

    const cancelled = yield* sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.delete(`${apiUrl}/account/deletion`), headers),
      AccountDeletionStatus,
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.data.scheduledFor).toBeNull();

    // The purge keeps the account before the scheduled time and removes it after that time
    const rescheduled = yield* postJson(
      `${apiUrl}/account/deletion`,
      {},
      AccountDeletionStatus,
      headers,
    );
    const scheduledFor = rescheduled.data.scheduledFor;
    expect(scheduledFor).not.toBeNull();
    const dueMs =
      scheduledFor === null ? 0 : DateTime.toEpochMillis(DateTime.makeUnsafe(scheduledFor));
    const userId = regVerify.data.userId;

    const early = yield* postJson(
      `${apiUrl}/internal/test/account-purge`,
      { nowMs: dueMs - 60_000 },
      AccountPurgeReport,
    );
    expect(early.status).toBe(200);
    expect(early.data.purged).not.toContain(userId);
    const beforePurge = yield* sendText(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/runs`), headers),
    );
    expect(beforePurge.status).toBe(200);

    // The first due run claims the account and revokes every session
    const claim = yield* postJson(
      `${apiUrl}/internal/test/account-purge`,
      { nowMs: dueMs + 60_000 },
      AccountPurgeReport,
    );
    expect(claim.status).toBe(200);
    expect(claim.data.claimed).toContain(userId);
    expect(claim.data.failed).toEqual([]);
    const afterClaim = yield* sendText(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/runs`), headers),
    );
    expect(afterClaim.status).toBe(401);

    // A run after the settle time deletes the data
    const purge = yield* postJson(
      `${apiUrl}/internal/test/account-purge`,
      { nowMs: dueMs + 60_000 + PURGE_SETTLE_MS },
      AccountPurgeReport,
    );
    expect(purge.status).toBe(200);
    expect(purge.data.purged).toContain(userId);
    expect(purge.data.failed).toEqual([]);
  }),
);

test(
  "answers with the prediction of the runner after imports, a race mark, a goal and a manual critical power",
  Effect.gen(function* () {
    const { apiUrl } = yield* context;
    const authenticator = yield* makeSoftwareAuthenticator;
    const regOpts = yield* postJson(
      `${apiUrl}/auth/passkey/register/options`,
      { deviceLabel: "Prediction" },
      PasskeyRegisterOptionsResponse,
    );
    const attestation = yield* authenticator.register(
      String(regOpts.data.options["challenge"]),
      "localhost",
      "http://localhost",
    );
    const regVerify = yield* postJson(
      `${apiUrl}/auth/passkey/register/verify`,
      { challengeId: regOpts.data.challengeId, deviceLabel: "Prediction", response: attestation },
      AuthSessionResponse,
    );
    const headers = { authorization: `Bearer ${regVerify.data.sessionToken}` };
    const readPrediction = sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/prediction`), headers),
      PredictionDocument,
    );

    const empty = yield* readPrediction;
    expect(empty.status).toBe(200);
    expect(empty.data).toMatchObject({ refusal: "no-cp", standard: [], history: [] });

    // The prediction counts the runs of the last 90 days.
    const now = yield* Clock.currentTimeMillis;
    const days = Arr.map([14, 12, 10], (daysAgo) =>
      DateTime.formatIsoDateUtc(DateTime.makeUnsafe(now - daysAgo * 86_400_000)),
    );
    const runIds = yield* Effect.forEach(days, (day) =>
      Effect.map(
        postJson(
          `${apiUrl}/imports/fit`,
          {
            filename: `${day}.fit`,
            fitBase64: buildSyntheticFitBase64(`${day}T07:30:00.000Z`, 1260),
          },
          ImportFitResponse,
          headers,
        ),
        (imported) => imported.data.runId,
      ),
    );
    const marked = yield* patchJson(
      `${apiUrl}/runs/${runIds[2]}`,
      { isRace: true },
      UpdateRunResponse,
      headers,
    );
    expect(marked.data.run.isRace).toBe(true);
    const goalRace = {
      name: "Goal",
      date: DateTime.formatIsoDateUtc(DateTime.makeUnsafe(now + 100 * 86_400_000)),
      distanceKm: 10,
      targetMinSec: 2700,
      targetMaxSec: 2900,
    };
    yield* putJson(
      `${apiUrl}/plan`,
      { goalRace, blockWeeks: [], adaptations: [] },
      TrainingPlanDocument,
      headers,
    );
    yield* patchJson(
      `${apiUrl}/settings`,
      { cpMode: "manual", manualCpWatts: 280 },
      SettingsDocument,
      headers,
    );

    const prediction = yield* readPrediction;
    expect(prediction.status).toBe(200);
    expect(prediction.data).toMatchObject({
      cpWatts: 280,
      cpSource: "manual",
      goalRace,
      // 10 km is at the critical power itself, and the range has the published error share.
      goal: { distanceM: 10_000, powerWatts: 280, rangeSource: "published" },
      target: { targetSeconds: 2800 },
      // The race has no critical power before its day.
      backtest: { raceCount: 0 },
    });
    expect(prediction.data).not.toHaveProperty("refusal");
    expect(prediction.data.standard).toHaveLength(4);
    const { highSeconds = 0, seconds = 1 } = prediction.data.goal ?? {};
    expect(highSeconds / seconds).toBeCloseTo(1.08, 6);
    expect(prediction.data.computedAt).toBeGreaterThan(empty.data.computedAt);
  }),
);

test(
  "builds a plan of 40 weeks from the training of the runner, one time, and sends it to the watch",
  Effect.gen(function* () {
    const { apiUrl } = yield* context;
    const authenticator = yield* makeSoftwareAuthenticator;
    const regOpts = yield* postJson(
      `${apiUrl}/auth/passkey/register/options`,
      { deviceLabel: "Generation" },
      PasskeyRegisterOptionsResponse,
    );
    const attestation = yield* authenticator.register(
      String(regOpts.data.options["challenge"]),
      "localhost",
      "http://localhost",
    );
    const regVerify = yield* postJson(
      `${apiUrl}/auth/passkey/register/verify`,
      { challengeId: regOpts.data.challengeId, deviceLabel: "Generation", response: attestation },
      AuthSessionResponse,
    );
    const headers = { authorization: `Bearer ${regVerify.data.sessionToken}` };

    // Three run days in each of the last 3 weeks. The weekday of today is one of them.
    const now = yield* Clock.currentTimeMillis;
    const dayAt = (offset: number) =>
      DateTime.formatIsoDateUtc(DateTime.makeUnsafe(now + offset * 86_400_000));
    const daysAgo = Arr.filter(Arr.range(1, 21), (day) => [0, 3, 5].includes(day % 7));
    yield* Effect.forEach(
      daysAgo,
      (day) =>
        postJson(
          `${apiUrl}/imports/fit`,
          {
            filename: `${day}.fit`,
            fitBase64: buildSyntheticFitBase64(`${dayAt(-day)}T07:30:00.000Z`, 900, () => 200),
          },
          ImportFitResponse,
          headers,
        ),
      { concurrency: 4 },
    );
    yield* patchJson(
      `${apiUrl}/settings`,
      { cpMode: "manual", manualCpWatts: 280 },
      SettingsDocument,
      headers,
    );
    const goalRace = {
      name: "Goal",
      date: dayAt(39 * 7),
      distanceKm: 42.195,
      targetMinSec: 12_600,
      targetMaxSec: 13_200,
    };
    yield* putJson(
      `${apiUrl}/plan`,
      { goalRace, blockWeeks: [], adaptations: [] },
      TrainingPlanDocument,
      headers,
    );
    const suggestion = yield* postJson(
      `${apiUrl}/workouts/today`,
      {},
      TodaySuggestionDocument,
      headers,
    );
    expect(suggestion.status).toBe(200);
    expect(suggestion.data.candidates).not.toEqual([]);

    const generate = (body: { readonly applyToken?: string }) =>
      postJson(`${apiUrl}/plan/generate`, body, GeneratePlanResponse, headers);
    const listed = sendJson(
      HttpClientRequest.setHeaders(
        HttpClientRequest.get(`${apiUrl}/scheduled-runs?from=${dayAt(0)}&to=${dayAt(6)}`),
        headers,
      ),
      ScheduledRunListDocument,
    );
    const dryRun = yield* generate({});
    expect(dryRun.status).toBe(200);
    expect(dryRun.data.applied).toBe(false);
    expect(dryRun.data.plan.blockWeeks).toHaveLength(40);
    expect((yield* listed).data.runs).toEqual([]);

    // Two applies at the same time give one set of runs.
    const { applyToken } = dryRun.data;
    const applyRequest = yield* HttpClientRequest.bodyJson(
      HttpClientRequest.setHeaders(HttpClientRequest.post(`${apiUrl}/plan/generate`), headers),
      { applyToken },
    );
    const applies = yield* Effect.all([sendText(applyRequest), sendText(applyRequest)], {
      concurrency: 2,
    });
    expect(new Set(Arr.map(applies, ({ status }) => status))).toEqual(new Set([200, 409]));
    const again = yield* generate({});
    expect([again.data.added, again.data.changed, again.data.removed]).toEqual([[], [], []]);
    expect(again.data.plan.generation).toMatchObject({ revision: 1, stale: false });

    const week = (yield* listed).data.runs;
    expect(week).not.toEqual([]);
    expect(Arr.every(week, (run) => run.origin === "plan" && run.locked === false)).toBe(true);
    const readPrepared = sendJson(
      HttpClientRequest.setHeaders(HttpClientRequest.get(`${apiUrl}/prepared-runs`), headers),
      PreparedRunSet,
    );
    expect(Arr.map((yield* readPrepared).data.runs, (run) => run.scheduledRunId)).toEqual(
      Arr.map(week, (run) => run.id),
    );

    // Six days before a race, the plan has a run today on each weekday that this test runs on.
    yield* putJson(
      `${apiUrl}/plan`,
      {
        goalRace: { ...goalRace, date: dayAt(6), distanceKm: 10 },
        blockWeeks: [],
        adaptations: [],
      },
      TrainingPlanDocument,
      headers,
    );
    const next = yield* generate({});
    expect((yield* generate({ applyToken: next.data.applyToken })).data.applied).toBe(true);
    const ofToday = Arr.filter((yield* listed).data.runs, (run) => run.date === dayAt(0));
    expect(Arr.map(ofToday, (run) => run.origin)).toEqual(["plan"]);
    const preparedIds = Arr.map((yield* readPrepared).data.runs, (run) => run.scheduledRunId);
    expect(preparedIds).toContain(ofToday[0]?.id);
  }),
);

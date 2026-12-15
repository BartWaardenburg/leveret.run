import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import {
  AuthSessionResponse,
  LogoutResponse,
  PasskeyLoginOptionsResponse,
  PasskeyRegisterOptionsResponse,
  SESSION_COOKIE_NAME,
  SessionInfoResponse,
} from "../../packages/contract/src/Auth.ts";
import {
  FitnessReportDocument,
  ImportFitResponse,
  RunDetailDocument,
  RunListDocument,
} from "../../packages/contract/src/Runs.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { FitBaseType, FitEncoder } from "fit-file-parser";
import Stack from "../../alchemy.run.ts";
import {
  MigrateResult,
  UserStoreSnapshot,
  WriteResult,
} from "../../apps/api/src/userStore/schema.ts";
import { makeSoftwareAuthenticator } from "./support/softwareAuthenticator.ts";

/**
 * Local workerd stack tests (`dev: true`, no Cloudflare credentials):
 * - `/health` on API and SSR page on Web through the service binding;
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

const HealthResponse = Schema.Struct({ status: Schema.Literal("ok") });
const AccountsPingResponse = Schema.Struct({ userCount: Schema.Finite });

const sendText = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(request);
    const text = yield* response.text;
    return { status: response.status, text, headers: response.headers };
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

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
};

const buildSyntheticFitBase64 = (isoStart: string, sampleCount: number): string => {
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
      { number: 7, size: 2, baseType: FitBaseType.Uint16, value: 270 + (i % 10) },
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

test(
  "serves /health on API and renders the SSR home page on Web",
  Effect.gen(function* () {
    const { apiUrl, webUrl } = yield* context;
    const health = yield* sendJson(HttpClientRequest.get(`${apiUrl}/health`), HealthResponse);
    expect(health.status).toBe(200);
    expect(health.data).toEqual({ status: "ok" });

    const page = yield* sendText(HttpClientRequest.get(`${webUrl}/`));
    expect(page.status).toBe(200);
    expect(page.text).toContain("<h1>Leveret</h1>");
    expect(page.text).toContain("API: ok");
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
  "upgrades a per-user SQLite Durable Object from v1 to v2 to v3 while preserving rows and monotonic change_seq",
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

    const write1 = yield* postJson(
      `${apiUrl}/internal/test/user-store/${userA}/workouts`,
      {
        id: "w-1",
        title: "Easy 8k",
        createdAt: 1_700_000_000_000,
        targetVersion: 1,
      },
      WriteResult,
    );
    expect(write1.status).toBe(200);
    expect(write1.data).toEqual({ schemaVersion: 1, changeSeq: 1 });

    const write2 = yield* postJson(
      `${apiUrl}/internal/test/user-store/${userA}/planned-runs`,
      {
        id: "pr-1",
        workoutId: "w-1",
        scheduledAt: 1_700_086_400_000,
        targetVersion: 1,
      },
      WriteResult,
    );
    expect(write2.status).toBe(200);
    expect(write2.data).toEqual({ schemaVersion: 1, changeSeq: 2 });

    const v1Snapshot = yield* sendJson(
      HttpClientRequest.get(`${apiUrl}/internal/test/user-store/${userA}/snapshot?targetVersion=1`),
      UserStoreSnapshot,
    );
    expect(v1Snapshot.status).toBe(200);
    expect(v1Snapshot.data.schemaVersion).toBe(1);
    expect(v1Snapshot.data.changeSeq).toBe(2);

    const v2Snapshot = yield* sendJson(
      HttpClientRequest.get(`${apiUrl}/internal/test/user-store/${userA}/snapshot?targetVersion=2`),
      UserStoreSnapshot,
    );
    expect(v2Snapshot.status).toBe(200);
    expect(v2Snapshot.data.schemaVersion).toBe(2);
    expect(v2Snapshot.data.workouts[0]?.family).toBe("easy");

    // Default targetVersion upgrades the store from v2 to v3.
    const upgraded = yield* sendJson(
      HttpClientRequest.get(`${apiUrl}/internal/test/user-store/${userA}/snapshot`),
      UserStoreSnapshot,
    );
    expect(upgraded.status).toBe(200);
    expect(upgraded.data).toEqual({
      schemaVersion: 3,
      changeSeq: 2,
      workouts: [
        {
          id: "w-1",
          title: "Easy 8k",
          createdAt: 1_700_000_000_000,
          family: "easy",
          changeSeq: 1,
        },
      ],
      plannedRuns: [
        {
          id: "pr-1",
          workoutId: "w-1",
          scheduledAt: 1_700_086_400_000,
          changeSeq: 2,
        },
      ],
    });

    const write3 = yield* postJson(
      `${apiUrl}/internal/test/user-store/${userA}/workouts`,
      {
        id: "w-2",
        title: "6x1k intervals",
        createdAt: 1_700_172_800_000,
        family: "reps",
      },
      WriteResult,
    );
    expect(write3.status).toBe(200);
    expect(write3.data).toEqual({ schemaVersion: 3, changeSeq: 3 });

    const otherUser = yield* sendJson(
      HttpClientRequest.get(`${apiUrl}/internal/test/user-store/${userB}/snapshot`),
      UserStoreSnapshot,
    );
    expect(otherUser.status).toBe(200);
    expect(otherUser.data).toEqual({
      schemaVersion: 3,
      changeSeq: 0,
      workouts: [],
      plannedRuns: [],
    });
  }),
);

test(
  "rejects unauthenticated GET /runs and GET /runs/next with 401",
  Effect.gen(function* () {
    const { apiUrl } = yield* context;
    const unauthRuns = yield* sendText(HttpClientRequest.get(`${apiUrl}/runs`));
    expect(unauthRuns.status).toBe(401);
    const unauthNext = yield* sendText(HttpClientRequest.get(`${apiUrl}/runs/next`));
    expect(unauthNext.status).toBe(401);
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

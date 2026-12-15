import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import Stack from "../../alchemy.run.ts";
import {
  MigrateResult,
  UserStoreSnapshot,
  WriteResult,
} from "../../apps/api/src/userStore/schema.ts";

/**
 * Local workerd stack tests (`dev: true`, no Cloudflare credentials):
 * - `/health` on API and SSR page on Web through the service binding;
 * - D1 accounts database binding and initial schema migration;
 * - ADR 0015 Spike 1: per-user Durable Object with SQLite, v1 to v2 migration
 *   preserving existing rows, and monotonic `change_seq`.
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
    return { status: response.status, text };
  }).pipe(Effect.provide(FetchHttpClient.layer), Effect.orDie);

const sendJson = <S extends Schema.Top>(request: HttpClientRequest.HttpClientRequest, schema: S) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(request);
    const data = yield* HttpClientResponse.schemaBodyJson(schema)(response);
    return { status: response.status, data };
  }).pipe(Effect.provide(FetchHttpClient.layer), Effect.orDie);

const postJson = <S extends Schema.Top>(url: string, body: unknown, schema: S) =>
  Effect.flatMap(
    HttpClientRequest.bodyJson(HttpClientRequest.post(url), body).pipe(Effect.orDie),
    (request) => sendJson(request, schema),
  );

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
    expect(ping.data).toEqual({ userCount: 0 });
  }),
);

test(
  "upgrades a per-user SQLite Durable Object from v1 to v2 while preserving rows and monotonic change_seq",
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
    expect(v1Snapshot.data).toEqual({
      schemaVersion: 1,
      changeSeq: 2,
      workouts: [
        {
          id: "w-1",
          title: "Easy 8k",
          createdAt: 1_700_000_000_000,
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

    // Next access with default targetVersion upgrades the store from v1 to v2.
    const upgraded = yield* sendJson(
      HttpClientRequest.get(`${apiUrl}/internal/test/user-store/${userA}/snapshot`),
      UserStoreSnapshot,
    );
    expect(upgraded.status).toBe(200);
    expect(upgraded.data).toEqual({
      schemaVersion: 2,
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
    expect(write3.data).toEqual({ schemaVersion: 2, changeSeq: 3 });

    const afterV2Write = yield* sendJson(
      HttpClientRequest.get(`${apiUrl}/internal/test/user-store/${userA}/snapshot`),
      UserStoreSnapshot,
    );
    expect(afterV2Write.status).toBe(200);
    expect(afterV2Write.data.schemaVersion).toBe(2);
    expect(afterV2Write.data.changeSeq).toBe(3);
    expect(afterV2Write.data.workouts).toEqual([
      {
        id: "w-1",
        title: "Easy 8k",
        createdAt: 1_700_000_000_000,
        family: "easy",
        changeSeq: 1,
      },
      {
        id: "w-2",
        title: "6x1k intervals",
        createdAt: 1_700_172_800_000,
        family: "reps",
        changeSeq: 3,
      },
    ]);

    // A second user owns an isolated store starting at changeSeq 0.
    const otherUser = yield* sendJson(
      HttpClientRequest.get(`${apiUrl}/internal/test/user-store/${userB}/snapshot`),
      UserStoreSnapshot,
    );
    expect(otherUser.status).toBe(200);
    expect(otherUser.data).toEqual({
      schemaVersion: 2,
      changeSeq: 0,
      workouts: [],
      plannedRuns: [],
    });
  }),
);

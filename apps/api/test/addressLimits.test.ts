/**
 * The limits for a caller without a session: the requests of one address, the
 * size of a body, and the rows that stay in the accounts database.
 */
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { maxBodyBytes } from "@leveret/contract/BodyLimit";
import { MAX_RECORDING_BASE64_LENGTH } from "@leveret/contract/Recording";
import {
  ImportStravaRequest,
  MAX_FIT_BASE64_LENGTH,
  MAX_STRAVA_BATCH_BASE64_LENGTH,
} from "@leveret/contract/Runs";
import { MAX_WORKOUT_BYTES } from "@leveret/contract/Workouts";
import { AccountsStoreError, pruneExpiredRows } from "../src/auth/store.ts";
import { DAY_MS, openSessionApi, START_MS, type SessionApi } from "./support/sessions.ts";

const MINUTE_MS = 60 * 1000;

const post = (address: string, body = "{}"): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", "cf-connecting-ip": address },
  body,
});

const statusOf = (api: SessionApi, path: string, init: RequestInit): Effect.Effect<number> =>
  Effect.map(api.request(path, init), ({ status }) => status);

const countOf = (api: SessionApi, table: string): Effect.Effect<unknown> =>
  api.sql.query(`SELECT COUNT(*) AS n FROM ${table}`).pipe(
    Effect.map(([row]) => row?.["n"]),
    Effect.orDie,
  );

const LOGIN = "/auth/passkey/login/options";

describe("the sign-in requests of one address", () => {
  it.effect("stop after 100 in 10 minutes, for that address only", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      const statuses = yield* Effect.forEach(Arr.range(1, 100), () =>
        statusOf(api, LOGIN, post("203.0.113.9")),
      );
      expect(Arr.dedupe(statuses)).toStrictEqual([200]);
      const answer = '{"challengeId":"c","response":{}}';
      for (const [path, body] of [
        [LOGIN, "{}"],
        ["/auth/passkey/login/verify", answer],
        ["/auth/passkey/register/options", "{}"],
        ["/auth/passkey/register/verify", answer],
      ] as const) {
        const response = yield* api.request(path, post("203.0.113.9", body));
        expect(response.status).toBe(429);
        expect(yield* Effect.promise(() => response.text())).toContain("TooManyRequestsError");
      }
      expect(yield* countOf(api, "webauthn_challenges")).toBe(100);
      expect(yield* statusOf(api, LOGIN, post("203.0.113.10"))).toBe(200);
      yield* TestClock.setTime(START_MS + 10 * MINUTE_MS);
      expect(yield* statusOf(api, LOGIN, post("203.0.113.9"))).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("count for a whole IPv6 network, because one connection has all its addresses", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      const code = (address: string) => statusOf(api, "/auth/watch/code", post(address));
      const statuses = yield* Effect.forEach(Arr.range(1, 10), (index) =>
        code(`2001:db8:0:7::${index}`),
      );
      expect(Arr.dedupe(statuses)).toStrictEqual([200]);
      expect(yield* code("2001:DB8::7:1:2:3:4")).toBe(429);
      expect(yield* code("2001:db8:0:8::1")).toBe(200);
    }).pipe(Effect.scoped),
  );
});

describe("the rows of a caller without a session", () => {
  it.effect("go when their time is over, and the others stay", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.request(LOGIN, post("203.0.113.9"));
      yield* api.request("/auth/watch/code", post("203.0.113.9"));
      yield* pruneExpiredRows(api.sql, START_MS + 4 * MINUTE_MS);
      expect(yield* countOf(api, "webauthn_challenges")).toBe(1);
      expect(yield* countOf(api, "watch_link_codes")).toBe(1);
      expect(yield* countOf(api, "rate_limits")).toBe(2);
      yield* pruneExpiredRows(api.sql, START_MS + 60 * MINUTE_MS);
      expect(yield* countOf(api, "webauthn_challenges")).toBe(0);
      expect(yield* countOf(api, "watch_link_codes")).toBe(0);
      expect(yield* countOf(api, "rate_limits")).toBe(0);
    }).pipe(Effect.scoped),
  );
});

describe("the claim of a watch code", () => {
  it.effect("gives the watch no token when the session cannot be stored", () =>
    Effect.gen(function* () {
      const failing = { now: false };
      const api = yield* openSessionApi({
        sql: (sql) => ({
          ...sql,
          batch: (statements) =>
            failing.now
              ? Effect.fail(new AccountsStoreError({ operation: "batch", message: "D1 is down." }))
              : sql.batch(statements),
        }),
      });
      const { code, pollSecret } = yield* api.auth.createWatchCode("Watch");
      const claim = api.auth.claimWatchCode({ userId: "user-1", code, deviceLabel: undefined });
      failing.now = true;
      expect((yield* Effect.result(claim))._tag).toBe("Failure");
      expect(yield* api.auth.pollWatchCode({ code, pollSecret })).toStrictEqual({
        status: "pending",
      });
      failing.now = false;
      expect((yield* claim).deviceLabel).toBe("Watch");
      expect((yield* Effect.result(claim))._tag).toBe("Failure");
      expect((yield* api.auth.pollWatchCode({ code, pollSecret })).status).toBe("claimed");
      expect(yield* countOf(api, "sessions")).toBe(1);
      expect(yield* countOf(api, "devices")).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("reads the claimed device label inside the batch without a post-commit query", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi({
        sql: (sql) => ({
          ...sql,
          query: (statement, params) =>
            Str.includes("FROM devices")(statement)
              ? Effect.fail(
                  new AccountsStoreError({
                    operation: "query",
                    message: "Post-commit device query must not run.",
                  }),
                )
              : sql.query(statement, params),
        }),
      });
      const { code, pollSecret } = yield* api.auth.createWatchCode("Watch");
      const claimed = yield* api.auth.claimWatchCode({
        userId: "user-1",
        code,
        deviceLabel: undefined,
      });
      expect(claimed.deviceLabel).toBe("Watch");
      expect((yield* api.auth.pollWatchCode({ code, pollSecret })).status).toBe("claimed");
    }).pipe(Effect.scoped),
  );
});

describe("the size of a body", () => {
  const large = (length: number): string => `{"deviceLabel":"${Str.repeat(length)("a")}"}`;

  it.effect("has a low limit on the paths without a session", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      const path = "/auth/passkey/register/options";
      expect(yield* statusOf(api, path, post("203.0.113.9", large(1000)))).toBe(200);
      expect(yield* statusOf(api, path, post("203.0.113.9", large(70_000)))).toBe(413);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the auth limit for case, slash, encoded, and parameter path variants", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      for (const path of [
        "/AUTH/passkey/register/options",
        "//auth/passkey/register/options",
        "/auth//passkey/register/options",
        "/%61uth/passkey/register/options",
        "/auth/passkey/register/options;a=1",
        "/auth/passkey/register/options/",
      ]) {
        expect(yield* statusOf(api, path, post("203.0.113.9", large(70_000))), path).toBe(413);
      }
      // Encoded slash and semicolon segment variants are rejected by the router before reading the body.
      for (const path of ["/auth%2fpasskey/register/options", "/auth;/passkey/register/options"]) {
        expect(yield* statusOf(api, path, post("203.0.113.9", large(70_000))), path).toBe(404);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the upload limit for a recording run ID with an encoded slash", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("token-1", "full", START_MS + DAY_MS);
      const body = `{${Str.repeat(9 * 1024 * 1024)(" ")}}`;
      const response = yield* api.request("/runs/club%2f2026/recording", {
        method: "PUT",
        headers: {
          authorization: "Bearer token-1",
          "content-type": "application/json",
        },
        body,
      });
      expect(response.status).toBe(400);
    }).pipe(Effect.scoped),
  );

  it.effect("is checked while the body arrives, also without a length", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      const sent = { chunks: 0 };
      const body = new ReadableStream<Uint8Array>({
        pull: (controller) => {
          sent.chunks += 1;
          controller.enqueue(new Uint8Array(32 * 1024).fill(97));
        },
      });
      const init = { ...post("203.0.113.9"), body, duplex: "half" };
      expect(yield* statusOf(api, "/auth/watch/code", init)).toBe(413);
      expect(sent.chunks).toBeLessThan(10);
    }).pipe(Effect.scoped),
  );

  it("leaves room for the largest upload of each client", () => {
    expect(maxBodyBytes("/runs/run-1/recording")).toBeGreaterThan(MAX_RECORDING_BASE64_LENGTH);
    expect(maxBodyBytes("/imports/fit")).toBeGreaterThan(MAX_FIT_BASE64_LENGTH);
    expect(maxBodyBytes("/imports/strava")).toBeGreaterThan(MAX_STRAVA_BATCH_BASE64_LENGTH);
    expect(maxBodyBytes("/plan")).toBeGreaterThan(200 * MAX_WORKOUT_BYTES);
  });

  it.effect("enforces the aggregate base64 limit on Strava import batches", () =>
    Effect.gen(function* () {
      const decode = Schema.decodeUnknownEffect(ImportStravaRequest);
      const half = Str.repeat(MAX_STRAVA_BATCH_BASE64_LENGTH / 2)("A");
      const atLimit = yield* Effect.result(
        decode({
          activities: [
            { path: "activities/1.fit", dataBase64: half },
            { path: "activities/2.fit", dataBase64: half },
          ],
        }),
      );
      expect(atLimit._tag).toBe("Success");
      const overLimit = yield* Effect.result(
        decode({
          activities: [
            { path: "activities/1.fit", dataBase64: half },
            { path: "activities/2.fit", dataBase64: half },
            { path: "activities/3.fit", dataBase64: "AAAA" },
          ],
        }),
      );
      expect(overLimit._tag).toBe("Failure");
    }),
  );
});

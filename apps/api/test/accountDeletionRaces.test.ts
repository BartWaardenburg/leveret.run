/**
 * The deletion of an account when requests and purge runs overlap. The tests
 * use the real routes, sessions and purge. A hook runs one complete request or
 * run between two steps of another one.
 */
import { InternalError } from "@leveret/contract/Errors";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import {
  type AccountPurgeBackend,
  PURGE_SETTLE_MS,
  runAccountPurge,
} from "../src/account/purge.ts";
import { orInternal } from "../src/errors/internalError.ts";
import { makeMcpTokenService } from "../src/mcp/tokens.ts";
import { refuseWhenClosed } from "../src/userStore/closed.ts";
import { closeDueUserStore, getAccountDeletion } from "../src/userStore/entities.ts";
import { purgeUserStoreData } from "../src/userStore/store.ts";
import { DAY_MS, openSessionApi, START_MS, withBearer } from "./support/sessions.ts";

const HOUR_MS = 60 * 60 * 1000;
const GRACE_MS = 14 * DAY_MS;
/** The end of the grace period of a deletion that a test schedules at the start. */
const DUE_MS = START_MS + GRACE_MS;
const SESSION_END_MS = START_MS + 60 * DAY_MS;

/** A point between two steps of a request or a purge run. */
type Point =
  | "after the read of a request"
  | "before the revokes of a schedule"
  | "before the write of a schedule"
  | "after the write of a schedule"
  | "before the write of a cancel"
  | "after the write of a cancel"
  | "after the read of a purge run";

const stopped = new InternalError({ message: "The Worker stopped." });
const mapFailure = orInternal("userStore");
const Created = Schema.fromJsonString(Schema.Struct({ plaintext: Schema.String }));

const setup = Effect.gen(function* () {
  const hooks = new Map<Point, Effect.Effect<unknown, InternalError>>();
  /** Runs the hook of a point one time. */
  const reach = (point: Point): Effect.Effect<void, InternalError> =>
    Effect.suspend(() => {
      const hook = hooks.get(point) ?? Effect.void;
      hooks.delete(point);
      return Effect.asVoid(hook);
    });
  const api = yield* openSessionApi({
    auth: (auth) => ({
      ...auth,
      revokeNonCurrentSessionsForDeletion: (userId, currentTokenHash) =>
        Effect.andThen(
          reach("before the revokes of a schedule"),
          auth.revokeNonCurrentSessionsForDeletion(userId, currentTokenHash),
        ),
    }),
    backend: (backend) => ({
      ...backend,
      getAccountDeletion: (userId) =>
        Effect.tap(backend.getAccountDeletion(userId), () => reach("after the read of a request")),
      setAccountDeletion: (userId, scheduledForMs, nowMs) => {
        const name = scheduledForMs === null ? "cancel" : "schedule";
        return Effect.andThen(
          reach(`before the write of a ${name}`),
          Effect.tap(backend.setAccountDeletion(userId, scheduledForMs, nowMs), () =>
            reach(`after the write of a ${name}`),
          ),
        );
      },
    }),
  });
  const store = refuseWhenClosed(api.userSql);
  const purge: AccountPurgeBackend = {
    sql: api.sql,
    getAccountDeletion: () =>
      Effect.tap(mapFailure(getAccountDeletion(store)), () =>
        reach("after the read of a purge run"),
      ),
    closeDueUserStore: (_userId, nowMs) => mapFailure(closeDueUserStore(api.userSql, nowMs)),
    purgeUserStore: () => mapFailure(purgeUserStoreData(api.userSql)),
    listObjectKeys: () => Effect.succeed([]),
    deleteObjects: () => Effect.void,
  };

  /** Signs a device in, with a passkey check at the present time. */
  const signIn = (token: string) =>
    Effect.gen(function* () {
      const nowMs = yield* TestClock.testClockWith((clock) => clock.currentTimeMillis);
      yield* api.addSession(token, "full", SESSION_END_MS, { passkeyCheckedAt: nowMs });
    });
  /** Sends one request for the deletion, and gives the status of its answer. */
  const deletion = (method: "GET" | "POST" | "DELETE", token = "phone") =>
    Effect.map(
      api.request("/account/deletion", { method, ...withBearer(token) }),
      ({ status }) => status,
    );
  const createToken = api.request("/account/mcp-tokens", {
    method: "POST",
    headers: { authorization: "Bearer phone", "content-type": "application/json" },
    body: '{"label":"Desk"}',
  });
  const plaintextOf = (response: Response) =>
    Effect.gen(function* () {
      expect(response.status).toBe(200);
      const text = yield* Effect.promise(() => response.text());
      return (yield* Schema.decodeEffect(Created)(text)).plaintext;
    });

  yield* signIn("phone");
  return {
    api,
    hooks,
    purge,
    signIn,
    deletion,
    createToken,
    plaintextOf,
    verifyToken: makeMcpTokenService(api.sql).verify,
    /** The time of the deletion that the user store holds. */
    storedAt: Effect.map(getAccountDeletion(store), ({ scheduledForMs }) => scheduledForMs),
    queue: api.sql.query("SELECT scheduled_for, status FROM account_deletion_queue"),
    /** A purge run that stops after it claimed the account. */
    stopAfterClaim: runAccountPurge(
      { ...purge, closeDueUserStore: () => Effect.fail(stopped) },
      DUE_MS,
    ),
  };
});

describe("a cancel that wrote the user store", () => {
  it.effect("keeps the account when a purge run claims a row that a status read added again", () =>
    Effect.gen(function* () {
      const { deletion, hooks, purge, queue, storedAt } = yield* setup;
      expect(yield* deletion("POST")).toBe(200);
      yield* TestClock.setTime(DUE_MS);
      const answers: Array<number> = [];
      const answer = (method: "GET" | "DELETE") =>
        Effect.map(deletion(method), (status) => answers.push(status));
      hooks.set("after the read of a purge run", answer("GET"));
      hooks.set("after the read of a request", answer("DELETE"));

      const report = yield* runAccountPurge(purge, DUE_MS);

      expect(answers).toEqual([200, 200]);
      expect(report).toMatchObject({ claimed: [], deferred: ["user-1"], failed: [] });
      expect(yield* storedAt).toBeNull();
      expect(yield* deletion("GET")).toBe(200);
      const later = yield* runAccountPurge(purge, DUE_MS + HOUR_MS);
      expect(later).toMatchObject({ purged: [], cancelled: ["user-1"], failed: [] });
      expect(yield* queue).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the account when a purge run claims it before that write", () =>
    Effect.gen(function* () {
      const { deletion, hooks, purge, queue, stopAfterClaim, storedAt } = yield* setup;
      expect(yield* deletion("POST")).toBe(200);
      yield* TestClock.setTime(DUE_MS);
      hooks.set("before the write of a cancel", stopAfterClaim);

      expect(yield* deletion("DELETE")).toBe(200);

      expect(yield* queue).toEqual([{ scheduled_for: DUE_MS, status: "purging" }]);
      const report = yield* runAccountPurge(purge, DUE_MS + HOUR_MS);
      expect(report).toMatchObject({ purged: [], deferred: ["user-1"], failed: [] });
      expect(yield* storedAt).toBeNull();
      expect(yield* deletion("GET")).toBe(200);
      yield* runAccountPurge(purge, DUE_MS + 2 * HOUR_MS);
      expect(yield* queue).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

describe("the close of a user store", () => {
  it.effect("happens only when a deletion is due, and keeps its first time", () =>
    Effect.gen(function* () {
      const { api, deletion, storedAt } = yield* setup;
      const close = (nowMs: number) => closeDueUserStore(api.userSql, nowMs);
      expect(yield* close(DUE_MS)).toBeNull();
      expect(yield* deletion("POST")).toBe(200);
      expect(yield* close(DUE_MS - 1)).toBeNull();
      expect(yield* storedAt).toBe(DUE_MS);

      expect(yield* close(DUE_MS)).toBe(DUE_MS);

      expect((yield* Effect.flip(storedAt)).message).toContain("closed");
      expect(yield* close(DUE_MS + HOUR_MS)).toBe(DUE_MS);
    }).pipe(Effect.scoped),
  );
});

describe("a deletion that nobody cancelled", () => {
  it.effect("deletes the account in two runs, also when the first run stops after its claim", () =>
    Effect.gen(function* () {
      const { api, deletion, purge, queue, stopAfterClaim } = yield* setup;
      expect(yield* deletion("POST")).toBe(200);
      yield* TestClock.setTime(DUE_MS);
      expect(yield* stopAfterClaim).toMatchObject({ claimed: [], failed: [{ userId: "user-1" }] });
      expect(yield* deletion("DELETE")).toBe(401);

      const report = yield* runAccountPurge(purge, DUE_MS + HOUR_MS);
      expect(report).toMatchObject({ purged: [], deferred: ["user-1"], failed: [] });
      const later = yield* runAccountPurge(purge, DUE_MS + HOUR_MS + PURGE_SETTLE_MS);
      expect(later).toMatchObject({ purged: ["user-1"], failed: [] });
      expect(yield* queue).toEqual([]);
      expect(yield* api.sql.query("SELECT id FROM users")).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

describe("a deletion that the user store holds has a queue row", () => {
  it.effect("when a purge run read the state before the schedule", () =>
    Effect.gen(function* () {
      const { deletion, hooks, purge, queue, signIn, storedAt } = yield* setup;
      expect(yield* deletion("POST")).toBe(200);
      hooks.set("after the write of a cancel", Effect.fail(stopped));
      expect(yield* deletion("DELETE")).toBe(500);
      yield* TestClock.setTime(DUE_MS);
      yield* signIn("laptop");
      const answers: Array<number> = [];
      hooks.set(
        "after the read of a purge run",
        Effect.map(deletion("POST", "laptop"), (status) => answers.push(status)),
      );

      yield* runAccountPurge(purge, DUE_MS);

      expect(answers).toEqual([200]);
      expect(yield* storedAt).toBe(DUE_MS + GRACE_MS);
      expect(yield* queue).toEqual([{ scheduled_for: DUE_MS + GRACE_MS, status: "scheduled" }]);
    }).pipe(Effect.scoped),
  );

  it.effect("when the cancel of another client ends after the schedule", () =>
    Effect.gen(function* () {
      const { deletion, hooks, queue, signIn, storedAt } = yield* setup;
      expect(yield* deletion("POST")).toBe(200);
      yield* signIn("laptop");
      yield* TestClock.setTime(START_MS + 1000);
      const answers: Array<number> = [];
      hooks.set(
        "after the write of a cancel",
        Effect.map(deletion("POST"), (status) => answers.push(status)),
      );

      answers.push(yield* deletion("DELETE", "laptop"));

      expect(answers).toEqual([200, 200]);
      expect(yield* storedAt).toBe(DUE_MS + 1000);
      expect(yield* queue).toEqual([{ scheduled_for: DUE_MS + 1000, status: "scheduled" }]);
    }).pipe(Effect.scoped),
  );

  it.effect("when another client schedules and cancels before the write of the schedule", () =>
    Effect.gen(function* () {
      const { deletion, hooks, queue, signIn, storedAt } = yield* setup;
      yield* signIn("laptop");
      const answers: Array<number> = [];
      hooks.set(
        "before the revokes of a schedule",
        Effect.gen(function* () {
          yield* TestClock.setTime(START_MS + 1000);
          answers.push(yield* deletion("POST"));
          answers.push(yield* deletion("DELETE"));
        }),
      );

      answers.push(yield* deletion("POST", "laptop"));

      expect(answers).toEqual([200, 200, 200]);
      expect(yield* storedAt).toBe(DUE_MS);
      expect(yield* queue).toEqual([{ scheduled_for: DUE_MS, status: "scheduled" }]);
    }).pipe(Effect.scoped),
  );

  it.effect("when a cancel ends after a schedule that started before it", () =>
    Effect.gen(function* () {
      const { deletion, hooks, queue, signIn, storedAt } = yield* setup;
      yield* signIn("laptop");
      const started = yield* Deferred.make<void>();
      const goOn = yield* Deferred.make<void>();
      hooks.set(
        "before the revokes of a schedule",
        Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(goOn)),
      );
      const laptop = yield* Effect.forkChild(deletion("POST", "laptop"));
      yield* Deferred.await(started);
      yield* TestClock.setTime(START_MS + 1000);
      expect(yield* deletion("POST")).toBe(200);
      hooks.set(
        "after the write of a cancel",
        Effect.andThen(Deferred.succeed(goOn, undefined), Fiber.join(laptop)),
      );

      expect(yield* deletion("DELETE")).toBe(200);

      expect(yield* Fiber.join(laptop)).toBe(200);
      expect(yield* storedAt).toBe(DUE_MS);
      expect(yield* queue).toEqual([{ scheduled_for: DUE_MS, status: "scheduled" }]);
    }).pipe(Effect.scoped),
  );
});

describe("a scheduled deletion leaves no access", () => {
  const liveTokens = "SELECT id FROM mcp_tokens WHERE revoked_at IS NULL";

  it.effect("through a token whose create read the state before the schedule", () =>
    Effect.gen(function* () {
      const { api, createToken, deletion, hooks } = yield* setup;
      const answers: Array<number> = [];
      hooks.set(
        "after the read of a request",
        Effect.map(deletion("POST"), (status) => answers.push(status)),
      );

      answers.push((yield* createToken).status);

      expect(answers).toEqual([200, 400]);
      expect(yield* api.sql.query(liveTokens)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("through a token that a client creates before the write of the schedule", () =>
    Effect.gen(function* () {
      const { api, createToken, deletion, hooks } = yield* setup;
      const answers: Array<number> = [];
      hooks.set(
        "before the write of a schedule",
        Effect.map(createToken, ({ status }) => answers.push(status)),
      );

      answers.push(yield* deletion("POST"));

      expect(answers).toEqual([200, 200]);
      expect(yield* api.sql.query(liveTokens)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "after a status read, through a token from before the write of a stopped schedule",
    () =>
      Effect.gen(function* () {
        const { createToken, deletion, hooks, plaintextOf, verifyToken } = yield* setup;
        const tokens: Array<string> = [];
        hooks.set(
          "before the write of a schedule",
          Effect.orDie(
            Effect.map(Effect.flatMap(createToken, plaintextOf), (token) => tokens.push(token)),
          ),
        );
        hooks.set("after the write of a schedule", Effect.fail(stopped));
        expect(yield* deletion("POST")).toBe(500);
        expect(yield* deletion("GET")).toBe(200);
        expect(yield* Effect.forEach(tokens, verifyToken)).toEqual([null]);
      }).pipe(Effect.scoped),
  );

  it.effect("when the schedule stops after its write in the user store", () =>
    Effect.gen(function* () {
      const { createToken, deletion, hooks, plaintextOf, signIn, storedAt, verifyToken } =
        yield* setup;
      const token = yield* plaintextOf(yield* createToken);
      yield* signIn("laptop");
      expect(yield* verifyToken(token)).not.toBeNull();
      expect(yield* deletion("GET", "laptop")).toBe(200);
      hooks.set("after the write of a schedule", Effect.fail(stopped));

      expect(yield* deletion("POST")).toBe(500);

      expect(yield* storedAt).toBe(DUE_MS);
      expect(yield* verifyToken(token)).toBeNull();
      expect(yield* deletion("GET", "laptop")).toBe(401);
      expect(yield* deletion("GET")).toBe(200);
    }).pipe(Effect.scoped),
  );
});

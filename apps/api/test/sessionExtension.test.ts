import { SESSION_COOKIE_NAME } from "@leveret/contract/Auth";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as TestClock from "effect/testing/TestClock";
import { AccountsStoreError } from "../src/auth/store.ts";
import {
  DAY_MS,
  openSessionApi,
  type SessionApi,
  START_MS,
  withBearer,
  withCookie,
} from "./support/sessions.ts";

const SESSION = "/auth/session";
/** An endpoint that a watch credential can call. */
const WATCH_READ = "/runs/next";
const FULL_END = START_MS + 30 * DAY_MS;
const WATCH_END = START_MS + 90 * DAY_MS;
const YEAR_END = START_MS + 365 * DAY_MS;

/** Moves the test clock to a number of days after the sign-in. */
const toDay = (day: number): Effect.Effect<void> => TestClock.setTime(START_MS + day * DAY_MS);

const extensionFails = () =>
  Effect.fail(new AccountsStoreError({ operation: "d1.execute", message: "D1 is down." }));

/**
 * One request on each day from `from` to `to`. Gives the days whose request
 * failed. No answer may set a cookie: the cookie of the sign-in lives one year.
 */
const useDaily = (api: SessionApi, path: string, init: RequestInit, from: number, to: number) =>
  Effect.gen(function* () {
    const refused: Array<number> = [];
    for (let day = from; day <= to; day += 1) {
      yield* toDay(day);
      const answer = yield* api.request(path, init);
      expect(answer.headers.getSetCookie()).toStrictEqual([]);
      if (answer.status !== 200) {
        refused.push(day);
      }
      yield* api.runBackground;
    }
    return refused;
  });

describe("the end of a session in use", () => {
  it.effect.each([
    ["a web cookie", SESSION, withCookie("token"), "full", FULL_END],
    ["a phone token", SESSION, withBearer("token"), "full", FULL_END],
    ["a watch token", WATCH_READ, withBearer("token"), "watch", WATCH_END],
  ] as const)("keeps %s signed in through daily use", ([, path, init, scope, end]) =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("token", scope, end);
      expect(yield* useDaily(api, path, init, 1, 120)).toStrictEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("extends a session on day 29 to 30 days after that use", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("token", "full", FULL_END);
      yield* toDay(29);

      const answer = yield* api.request(SESSION, withCookie("token"));
      yield* api.runBackground;

      const end = START_MS + 59 * DAY_MS;
      expect(yield* Effect.promise(() => answer.json())).toMatchObject({ expiresAt: end });
      expect(yield* api.stored("token")).toStrictEqual({ expiresAt: end, revokedAt: null });
    }).pipe(Effect.scoped),
  );

  it.effect("gives a stored watch session of 30 days the 90 days at its next use", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("token", "watch", FULL_END);
      yield* toDay(5);
      yield* api.request(WATCH_READ, withBearer("token"));
      yield* api.runBackground;
      expect((yield* api.stored("token")).expiresAt).toBe(START_MS + 95 * DAY_MS);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["full", SESSION, FULL_END],
    ["watch", WATCH_READ, WATCH_END],
  ] as const)("ends a %s session without use", ([scope, path, end]) =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("used", scope, end);
      yield* api.addSession("unused", scope, end);
      yield* TestClock.setTime(end - 1);
      expect((yield* api.request(path, withBearer("used"))).status).toBe(200);
      yield* api.runBackground;

      yield* TestClock.setTime(end);

      expect((yield* api.request(path, withBearer("used"))).status).toBe(200);
      expect((yield* api.request(path, withBearer("unused"))).status).toBe(401);
      yield* api.runBackground;
      expect((yield* api.stored("unused")).expiresAt).toBe(end);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["full", SESSION, FULL_END],
    ["watch", WATCH_READ, WATCH_END],
  ] as const)("ends a %s session one year after its start, also with daily use", (input) =>
    Effect.gen(function* () {
      const [scope, path, end] = input;
      const api = yield* openSessionApi();
      yield* api.addSession("token", scope, end);
      expect(yield* useDaily(api, path, withBearer("token"), 1, 363)).toStrictEqual([]);
      expect(yield* useDaily(api, path, withBearer("token"), 365, 366)).toStrictEqual([365, 366]);
      const { expiresAt } = yield* api.stored("token");
      expect(expiresAt).toBeGreaterThanOrEqual(YEAR_END - DAY_MS);
      expect(expiresAt).toBeLessThanOrEqual(YEAR_END);
    }).pipe(Effect.scoped),
  );

  it.effect("moves the end to the limit of one year and not past it", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("token", "full", START_MS + 360 * DAY_MS);
      yield* toDay(350);
      yield* api.request(SESSION, withCookie("token"));
      yield* api.runBackground;
      expect((yield* api.stored("token")).expiresAt).toBe(YEAR_END);
      yield* TestClock.setTime(YEAR_END - 1);
      expect((yield* api.request(SESSION, withCookie("token"))).status).toBe(200);
      expect(api.backgroundSize()).toBe(0);
      yield* TestClock.setTime(YEAR_END);
      expect((yield* api.request(SESSION, withCookie("token"))).status).toBe(401);
    }).pipe(Effect.scoped),
  );

  it.effect("writes only when the end moves by more than one day", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("token", "full", FULL_END);

      yield* toDay(1);
      const early = yield* api.request(SESSION, withCookie("token"));
      expect(api.backgroundSize()).toBe(0);
      expect(yield* Effect.promise(() => early.json())).toMatchObject({ expiresAt: FULL_END });

      yield* TestClock.setTime(START_MS + DAY_MS + 1);
      yield* api.request(SESSION, withCookie("token"));
      expect(api.backgroundSize()).toBe(1);
      yield* api.runBackground;
      yield* api.request(SESSION, withCookie("token"));
      expect(api.backgroundSize()).toBe(0);
    }).pipe(Effect.scoped),
  );
});

describe("an extension and another change of the session", () => {
  it.effect("does not bring back a session that a revoke ended before the write", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("token", "full", FULL_END);
      yield* api.addSession("other", "full", FULL_END);
      yield* toDay(10);
      expect((yield* api.request(SESSION, withBearer("token"))).status).toBe(200);
      expect(api.backgroundSize()).toBe(1);

      yield* api.auth.revokeSession({
        userId: "user-1",
        sessionId: "token-device",
        currentDeviceId: "other-device",
      });
      yield* api.runBackground;

      expect(yield* api.stored("token")).toStrictEqual({
        expiresAt: FULL_END,
        revokedAt: START_MS + 10 * DAY_MS,
      });
      expect((yield* api.request(SESSION, withBearer("token"))).status).toBe(401);
    }).pipe(Effect.scoped),
  );

  it.effect("does not bring back a session that reached its end before the write", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("token", "full", FULL_END);
      yield* TestClock.setTime(FULL_END - 1);
      expect((yield* api.request(SESSION, withBearer("token"))).status).toBe(200);
      expect(api.backgroundSize()).toBe(1);

      yield* TestClock.setTime(FULL_END);
      yield* api.runBackground;

      expect((yield* api.stored("token")).expiresAt).toBe(FULL_END);
      expect((yield* api.request(SESSION, withBearer("token"))).status).toBe(401);
    }).pipe(Effect.scoped),
  );

  it.effect("does not bring back a session that ended by the clock of the database", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* TestClock.setTime(Date.UTC(2020, 0, 1));
      const end = Date.UTC(2020, 0, 31);
      yield* api.addSession("token", "full", end);
      yield* TestClock.setTime(end - 1);
      yield* api.request(SESSION, withBearer("token"));
      expect(api.backgroundSize()).toBe(1);
      yield* api.runBackground;
      expect((yield* api.stored("token")).expiresAt).toBe(end);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the latest end after two requests at the same time", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("token", "full", FULL_END);
      yield* toDay(10);
      yield* api.request(SESSION, withCookie("token"));
      yield* toDay(12);
      const fibers = yield* Effect.forEach([1, 2], () =>
        Effect.forkChild(api.request(SESSION, withCookie("token"))),
      );
      const answers = yield* Fiber.joinAll(fibers);
      expect(Arr.map(answers, ({ status }) => status)).toStrictEqual([200, 200]);
      expect(api.backgroundSize()).toBe(3);
      yield* api.runBackground;
      expect(yield* api.stored("token")).toStrictEqual({
        expiresAt: START_MS + 42 * DAY_MS,
        revokedAt: null,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the later end when the earlier request writes last", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("token", "full", FULL_END);
      yield* toDay(10);
      yield* api.request(SESSION, withCookie("token"));
      yield* toDay(12);
      yield* api.request(SESSION, withCookie("token"));
      expect(api.backgroundSize()).toBe(2);
      yield* api.runBackgroundReversed;
      expect((yield* api.stored("token")).expiresAt).toBe(START_MS + 42 * DAY_MS);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves the cookie cleared when a request from before the sign-out answers last", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const api = yield* openSessionApi({
        auth: (auth) => ({
          ...auth,
          listSessions: (userId, tokenHash) =>
            Deferred.succeed(reached, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(auth.listSessions(userId, tokenHash)),
            ),
        }),
      });
      yield* api.addSession("token", "full", FULL_END);
      yield* toDay(10);
      const slow = yield* Effect.forkChild(api.request("/account/sessions", withCookie("token")));
      yield* Deferred.await(reached);
      expect(api.backgroundSize()).toBe(1);

      const out = yield* api.request("/auth/logout", { method: "POST", ...withCookie("token") });
      expect(out.headers.getSetCookie()).toStrictEqual([
        `${SESSION_COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax`,
      ]);
      yield* Deferred.succeed(release, undefined);

      const late = yield* Fiber.join(slow);
      expect(late.status).toBe(200);
      expect(late.headers.getSetCookie()).toStrictEqual([]);
      yield* api.runBackground;
      expect(yield* api.stored("token")).toStrictEqual({
        expiresAt: FULL_END,
        revokedAt: START_MS + 10 * DAY_MS,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("never extends a session of an account with a scheduled deletion", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("token", "full", FULL_END, { passkeyCheckedAt: START_MS });
      const schedule = yield* api.request("/account/deletion", {
        method: "POST",
        ...withBearer("token"),
      });
      expect(schedule.status).toBe(200);

      yield* toDay(10);
      const during = yield* api.request(SESSION, withCookie("token"));
      expect(during.status).toBe(200);
      expect(api.backgroundSize()).toBe(0);

      const cancel = yield* api.request("/account/deletion", {
        method: "DELETE",
        ...withBearer("token"),
      });
      expect(cancel.status).toBe(200);
      yield* api.request(SESSION, withBearer("token"));
      yield* api.runBackground;
      expect((yield* api.stored("token")).expiresAt).toBe(START_MS + 40 * DAY_MS);
    }).pipe(Effect.scoped),
  );

  it.effect("does not extend a session whose account got a deletion before the write", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("token", "full", FULL_END);
      yield* toDay(10);
      yield* api.request(SESSION, withBearer("token"));
      expect(api.backgroundSize()).toBe(1);
      yield* api.sql.execute(
        "INSERT INTO account_deletion_queue (user_id, scheduled_for, requested_at) VALUES ('user-1', 1, 1)",
      );
      yield* api.runBackground;
      expect((yield* api.stored("token")).expiresAt).toBe(FULL_END);
    }).pipe(Effect.scoped),
  );
});

describe("an extension that fails", () => {
  it.effect.each([
    ["an error", extensionFails],
    ["a defect", () => Effect.die("D1 broke.")],
  ] as const)("answers the request after %s of D1, and tries again at the next one", (input) =>
    Effect.gen(function* () {
      const [, execute] = input;
      let down = true;
      const api = yield* openSessionApi({
        sql: (sql) => ({
          ...sql,
          execute: (statement, params) => (down ? execute() : sql.execute(statement, params)),
        }),
      });
      yield* api.addSession("token", "full", FULL_END);
      yield* toDay(20);

      expect((yield* api.request(SESSION, withCookie("token"))).status).toBe(200);
      const logs: Array<unknown> = [];
      const collect = Logger.make(({ cause, logLevel, message }) => {
        logs.push([logLevel, message, Cause.pretty(cause)]);
      });
      yield* Effect.provide(api.runBackground, Logger.layer([collect]));
      expect(logs).toStrictEqual([
        ["Warn", ["Session extension failed"], expect.stringContaining("D1")],
      ]);
      expect((yield* api.stored("token")).expiresAt).toBe(FULL_END);

      down = false;
      yield* api.request(SESSION, withCookie("token"));
      yield* api.runBackground;
      expect((yield* api.stored("token")).expiresAt).toBe(START_MS + 50 * DAY_MS);
    }).pipe(Effect.scoped),
  );

  it.effect("answers while the write still runs", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi({
        sql: (sql) => ({ ...sql, execute: () => Effect.never }),
      });
      yield* api.addSession("token", "full", FULL_END);
      yield* toDay(20);
      expect((yield* api.request(SESSION, withCookie("token"))).status).toBe(200);
      expect(api.backgroundSize()).toBe(1);
    }).pipe(Effect.scoped),
  );
});

describe("the first end of a session", () => {
  it.effect("gives a paired watch 90 days", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      const { code, pollSecret } = yield* api.auth.createWatchCode("Watch");
      const claimed = yield* api.auth.claimWatchCode({
        userId: "user-1",
        code,
        deviceLabel: undefined,
      });
      expect(claimed.expiresAt).toBe(WATCH_END);
      const poll = yield* api.auth.pollWatchCode({ code, pollSecret });
      const token = poll.status === "claimed" ? poll.sessionToken : "";
      expect(yield* api.stored(token)).toStrictEqual({ expiresAt: WATCH_END, revokedAt: null });
    }).pipe(Effect.scoped),
  );
});

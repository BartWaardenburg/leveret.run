/** The list, the add, the rename and the removal of passkeys in the settings (ADR 0009). */
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import type { AccountsSql } from "../src/auth/store.ts";
import { type Gesture, makePasskey, makePasskeyOf, type TestPasskey } from "./support/passkey.ts";
import {
  DAY_MS,
  openSessionApi,
  type SessionApi,
  START_MS,
  withBearer,
} from "./support/sessions.ts";

const MINUTE_MS = 60 * 1000;
const FULL_END = START_MS + 30 * DAY_MS;
const PASSKEYS = "/account/passkeys";

/** Moves the test clock to a number of minutes after the sign-in. */
const toMinute = (minute: number): Effect.Effect<void> =>
  TestClock.setTime(START_MS + minute * MINUTE_MS);

const Asked = Schema.Struct({
  challengeId: Schema.String,
  options: Schema.Struct({
    challenge: Schema.String,
    user: Schema.optional(Schema.Struct({ id: Schema.String })),
    excludeCredentials: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
  }),
});

const jsonOf = (answer: Response): Effect.Effect<unknown> => Effect.promise(() => answer.json());

/** The status of an answer, with the tag of its error. */
const outcomeOf = (answer: Response) =>
  Effect.map(jsonOf(answer), (body) => ({
    status: answer.status,
    tag: Schema.is(Schema.Struct({ _tag: Schema.String }))(body) ? body._tag : null,
  }));

const REQUIRED = { status: 403, tag: "@leveret/contract/PasskeyCheckRequired" };
const REFUSED = { status: 400, tag: "@leveret/contract/BadRequestError" };
const CONFLICT = { status: 409, tag: "@leveret/contract/ConflictError" };
const MISSING = { status: 404, tag: "@leveret/contract/NotFoundError" };
const SIGNED_OUT = { status: 401, tag: "@leveret/contract/Unauthorized" };

const JsonText = Schema.fromJsonString(Schema.Unknown);

/** Sends a request with a JSON body in the session of `token`. */
const send = (api: SessionApi, token: string, method: string, path: string, body?: unknown) =>
  Effect.gen(function* () {
    const text = body === undefined ? undefined : yield* Schema.encodeEffect(JsonText)(body);
    return yield* api.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(text === undefined ? {} : { body: text }),
    });
  }).pipe(Effect.orDie);

const rename = (api: SessionApi, token: string, id: string, label: string) =>
  send(api, token, "PATCH", `${PASSKEYS}/${id}`, { label });

const remove = (api: SessionApi, token: string, id: string) =>
  send(api, token, "DELETE", `${PASSKEYS}/${id}`);

/** Asks for the challenge of a new passkey. */
const askAdd = (api: SessionApi, token: string) =>
  Effect.gen(function* () {
    const answer = yield* send(api, token, "POST", `${PASSKEYS}/options`);
    expect(answer.status).toBe(200);
    return yield* Effect.orDie(Schema.decodeUnknownEffect(Asked)(yield* jsonOf(answer)));
  });

/** Answers the challenge of a new passkey, in the session of `token`. */
const finishAdd = (
  api: SessionApi,
  token: string,
  asked: typeof Asked.Type,
  passkey: TestPasskey,
  label?: string,
  gesture?: Gesture,
) =>
  Effect.flatMap(passkey.register(asked.options.challenge, gesture), (response) =>
    send(api, token, "POST", PASSKEYS, {
      challengeId: asked.challengeId,
      response,
      ...(label === undefined ? {} : { label }),
    }),
  );

const listed = (api: SessionApi, token: string) =>
  Effect.gen(function* () {
    const answer = yield* api.request(PASSKEYS, withBearer(token));
    expect(answer.status).toBe(200);
    return yield* jsonOf(answer);
  });

const eventsOf = (api: SessionApi) =>
  api.sql
    .query("SELECT user_id, kind, created_at, detail FROM security_events ORDER BY created_at")
    .pipe(Effect.orDie);

const storedIds = (api: SessionApi) =>
  api.sql
    .query("SELECT id FROM passkeys ORDER BY created_at, id")
    .pipe(Effect.map(Arr.map((row) => row["id"])), Effect.orDie);

/** The API with one passkey of `user-1` and a session whose last check was at the sign-in. */
const openChecked = (options?: Parameters<typeof openSessionApi>[0]) =>
  Effect.gen(function* () {
    const api = yield* openSessionApi(options);
    const passkey = yield* makePasskey;
    yield* api.addPasskey(passkey);
    yield* api.addSession("token", "full", FULL_END, { passkeyCheckedAt: START_MS });
    return { api, passkey };
  });

/** `openChecked` with a second account, which has its own passkey and session. */
const openTwoAccounts = Effect.gen(function* () {
  const { api, passkey } = yield* openChecked();
  const other = yield* makePasskey;
  yield* api.addPasskey(other, "user-2");
  yield* api.addSession("other", "full", FULL_END, {
    userId: "user-2",
    passkeyCheckedAt: START_MS,
  });
  return { api, passkey, other };
});

describe("the list of passkeys", () => {
  it.effect("holds only the passkeys of the user, without the key", () =>
    Effect.gen(function* () {
      const { api, passkey, other } = yield* openTwoAccounts;
      expect(yield* listed(api, "token")).toStrictEqual({
        version: 1,
        passkeys: [{ id: passkey.id, label: "Laptop", createdAt: 1, lastUsedAt: null }],
      });
      expect(yield* listed(api, "other")).toStrictEqual({
        version: 1,
        passkeys: [{ id: other.id, label: "Laptop", createdAt: 1, lastUsedAt: null }],
      });
    }).pipe(Effect.scoped),
  );

  it.effect("shows the time of the last sign-in and of the last check", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      const lastUsed = Effect.map(
        api.sql.query("SELECT last_used_at FROM passkeys"),
        (rows) => rows[0]?.["last_used_at"],
      );
      yield* toMinute(20);
      const login = yield* api.auth.beginLogin;
      yield* api.auth.completeLogin({
        challengeId: login.challengeId,
        deviceLabel: undefined,
        response: yield* passkey.answer(String(login.options["challenge"])),
      });
      expect(yield* lastUsed).toBe(START_MS + 20 * MINUTE_MS);

      yield* toMinute(40);
      const check = yield* send(api, "token", "POST", "/auth/passkey/check/options");
      const asked = yield* Schema.decodeUnknownEffect(Asked)(yield* jsonOf(check));
      const passed = yield* send(api, "token", "POST", "/auth/passkey/check/verify", {
        challengeId: asked.challengeId,
        response: yield* passkey.answer(asked.options.challenge),
      });
      expect(passed.status).toBe(200);
      expect(yield* listed(api, "token")).toStrictEqual({
        version: 1,
        passkeys: [
          {
            id: passkey.id,
            label: "Laptop",
            createdAt: 1,
            lastUsedAt: START_MS + 40 * MINUTE_MS,
          },
        ],
      });
    }).pipe(Effect.scoped),
  );
});

describe("a new passkey of a signed-in user", () => {
  it.effect("belongs to the account, signs in to it, and gives one event", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      const second = yield* makePasskey;
      yield* toMinute(5);
      const asked = yield* askAdd(api, "token");
      expect(Arr.map(asked.options.excludeCredentials ?? [], ({ id }) => id)).toStrictEqual([
        passkey.id,
      ]);
      // The user handle of the account, as at its registration.
      expect(asked.options.user?.id).toBe("dXNlci0x");
      const answer = yield* finishAdd(api, "token", asked, second, " Security key ");
      expect(answer.status).toBe(200);
      const now = START_MS + 5 * MINUTE_MS;
      const added = { id: second.id, label: "Security key", createdAt: now, lastUsedAt: null };
      expect(yield* jsonOf(answer)).toStrictEqual({ version: 1, passkey: added });
      // The browser keeps its session.
      expect(answer.headers.getSetCookie()).toStrictEqual([]);
      expect(yield* listed(api, "token")).toStrictEqual({
        version: 1,
        passkeys: [{ id: passkey.id, label: "Laptop", createdAt: 1, lastUsedAt: null }, added],
      });
      expect(yield* eventsOf(api)).toStrictEqual([
        { user_id: "user-1", kind: "passkey_added", created_at: now, detail: "Security key" },
      ]);

      const login = yield* api.auth.beginLogin;
      const session = yield* api.auth.completeLogin({
        challengeId: login.challengeId,
        deviceLabel: undefined,
        response: yield* second.answer(String(login.options["challenge"])),
      });
      expect(session.userId).toBe("user-1");
    }).pipe(Effect.scoped),
  );

  it.effect("gets the first free number as its name", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      const add = Effect.gen(function* () {
        const next = yield* makePasskey;
        const answer = yield* finishAdd(api, "token", yield* askAdd(api, "token"), next);
        expect(answer.status).toBe(200);
      });
      const labels = Effect.map(
        api.sql.query("SELECT device_label FROM passkeys ORDER BY device_label"),
        Arr.map((row) => row["device_label"]),
      );
      yield* add;
      yield* add;
      expect(yield* labels).toStrictEqual(["Laptop", "Passkey 2", "Passkey 3"]);
      expect((yield* remove(api, "token", passkey.id)).status).toBe(200);
      yield* add;
      expect(yield* labels).toStrictEqual(["Passkey 2", "Passkey 3", "Passkey 4"]);
    }).pipe(Effect.scoped),
  );

  it.effect("stores if it verified its user", () =>
    Effect.gen(function* () {
      const { api } = yield* openChecked();
      const [touched, verified] = [yield* makePasskey, yield* makePasskey];
      yield* finishAdd(api, "token", yield* askAdd(api, "token"), touched, "Key", "present");
      yield* finishAdd(api, "token", yield* askAdd(api, "token"), verified, "Face", "verified");
      expect(
        yield* api.sql.query(
          "SELECT device_label, user_verified FROM passkeys WHERE created_at > 1 ORDER BY device_label",
        ),
      ).toStrictEqual([
        { device_label: "Face", user_verified: 1 },
        { device_label: "Key", user_verified: 0 },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("needs a check of the last 10 minutes for the challenge and for the answer", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      const second = yield* makePasskey;
      yield* toMinute(10);
      const asked = yield* askAdd(api, "token");
      yield* TestClock.setTime(START_MS + 10 * MINUTE_MS + 1);
      const late = yield* finishAdd(api, "token", asked, second);
      expect(yield* outcomeOf(late)).toStrictEqual(REQUIRED);
      const options = yield* send(api, "token", "POST", `${PASSKEYS}/options`);
      expect(yield* outcomeOf(options)).toStrictEqual(REQUIRED);
      expect(yield* storedIds(api)).toStrictEqual([passkey.id]);

      // A new check opens the same challenge, so the runner makes one passkey.
      yield* api.sql.execute("UPDATE sessions SET passkey_checked_at = ?", [
        START_MS + 10 * MINUTE_MS,
      ]);
      expect((yield* finishAdd(api, "token", asked, second)).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("is refused when a passkey with its identifier exists, in each account", () =>
    Effect.gen(function* () {
      const { api, passkey, other } = yield* openTwoAccounts;
      for (const known of [passkey, other]) {
        const answer = yield* finishAdd(api, "token", yield* askAdd(api, "token"), known, "Again");
        expect(yield* outcomeOf(answer)).toStrictEqual(CONFLICT);
      }
      expect(yield* eventsOf(api)).toStrictEqual([]);
      expect(
        yield* api.sql.query("SELECT user_id, device_label FROM passkeys ORDER BY user_id"),
      ).toStrictEqual([
        { user_id: "user-1", device_label: "Laptop" },
        { user_id: "user-2", device_label: "Laptop" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("takes a challenge one time, for 5 minutes, and only in its own session", () =>
    Effect.gen(function* () {
      const { api } = yield* openTwoAccounts;
      yield* api.addSession("tab", "full", FULL_END, { passkeyCheckedAt: START_MS });
      const asked = yield* askAdd(api, "token");
      for (const token of ["tab", "other"]) {
        const stolen = yield* finishAdd(api, token, asked, yield* makePasskey);
        expect(yield* outcomeOf(stolen)).toStrictEqual(REFUSED);
      }
      expect((yield* finishAdd(api, "token", asked, yield* makePasskey)).status).toBe(200);
      const again = yield* finishAdd(api, "token", asked, yield* makePasskey);
      expect(yield* outcomeOf(again)).toStrictEqual(REFUSED);

      const old = yield* askAdd(api, "token");
      yield* toMinute(5);
      expect(
        yield* outcomeOf(yield* finishAdd(api, "token", old, yield* makePasskey)),
      ).toStrictEqual(REFUSED);
    }).pipe(Effect.scoped),
  );

  it.effect("and a registration of an account never take the challenge of each other", () =>
    Effect.gen(function* () {
      const { api } = yield* openChecked();
      const start = yield* api.auth.beginRegister("Web");
      const register = {
        challengeId: start.challengeId,
        options: { challenge: String(start.options["challenge"]) },
      };
      const crossed = yield* finishAdd(api, "token", register, yield* makePasskey);
      expect(yield* outcomeOf(crossed)).toStrictEqual(REFUSED);

      const asked = yield* askAdd(api, "token");
      const account = yield* Effect.exit(
        api.auth.completeRegister({
          challengeId: asked.challengeId,
          deviceLabel: undefined,
          response: yield* (yield* makePasskey).register(asked.options.challenge),
        }),
      );
      expect(account._tag).toBe("Failure");
    }).pipe(Effect.scoped),
  );

  it.effect("is refused for a wrong challenge, and the session goes on", () =>
    Effect.gen(function* () {
      const { api } = yield* openChecked();
      const asked = yield* askAdd(api, "token");
      const wrong = { ...asked, options: { challenge: "AAEC" } };
      const answer = yield* finishAdd(api, "token", wrong, yield* makePasskey);
      expect(yield* outcomeOf(answer)).toStrictEqual(REFUSED);
      expect((yield* api.request("/auth/session", withBearer("token"))).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("is not stored in a session that ends before the write", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked({
        sql: (sql): AccountsSql => ({
          ...sql,
          batch: (statements) =>
            Effect.andThen(
              sql.execute("UPDATE sessions SET revoked_at = 1"),
              sql.batch(statements),
            ),
        }),
      });
      const asked = yield* askAdd(api, "token");
      const answer = yield* finishAdd(api, "token", asked, yield* makePasskey);
      expect(yield* outcomeOf(answer)).toStrictEqual(SIGNED_OUT);
      expect(yield* storedIds(api)).toStrictEqual([passkey.id]);
      expect(yield* eventsOf(api)).toStrictEqual([]);
    }).pipe(Effect.scoped),
  );
});

describe("a passkey with a long identifier", () => {
  // 1023 bytes is the limit of the WebAuthn standard.
  for (const [bytes, length] of [
    [96, 128],
    [1023, 1364],
  ] as const) {
    it.effect(`of ${bytes} bytes gets an add, a new name and a removal`, () =>
      Effect.gen(function* () {
        const { api, passkey } = yield* openChecked();
        const long = yield* makePasskeyOf(bytes);
        expect(long.id).toHaveLength(length);
        const added = yield* finishAdd(api, "token", yield* askAdd(api, "token"), long);
        expect(added.status).toBe(200);
        const renamed = yield* rename(api, "token", long.id, "Key");
        expect(renamed.status).toBe(200);
        expect(yield* jsonOf(renamed)).toMatchObject({ passkey: { id: long.id, label: "Key" } });
        const removed = yield* remove(api, "token", long.id);
        expect(yield* jsonOf(removed)).toStrictEqual({ version: 1, removedPasskeyId: long.id });
        expect(yield* storedIds(api)).toStrictEqual([passkey.id]);
      }).pipe(Effect.scoped),
    );
  }
});

describe("the name of a passkey", () => {
  it.effect("changes without a check, and gives one event", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      yield* toMinute(60);
      const answer = yield* rename(api, "token", passkey.id, "  MacBook Pro ");
      expect(answer.status).toBe(200);
      expect(yield* jsonOf(answer)).toStrictEqual({
        version: 1,
        passkey: { id: passkey.id, label: "MacBook Pro", createdAt: 1, lastUsedAt: null },
      });
      // A repeat changes nothing, so it gives no second event.
      expect((yield* rename(api, "token", passkey.id, "MacBook Pro")).status).toBe(200);
      expect(yield* eventsOf(api)).toStrictEqual([
        {
          user_id: "user-1",
          kind: "passkey_renamed",
          created_at: START_MS + 60 * MINUTE_MS,
          detail: "MacBook Pro",
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("is refused when it is empty or longer than 64 characters", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      for (const label of ["", "   ", Str.repeat(65)("x")]) {
        const answer = yield* rename(api, "token", passkey.id, label);
        expect(yield* outcomeOf(answer)).toStrictEqual(REFUSED);
      }
      expect(yield* eventsOf(api)).toStrictEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("does not change in another account", () =>
    Effect.gen(function* () {
      const { api, other } = yield* openTwoAccounts;
      expect(yield* outcomeOf(yield* rename(api, "token", other.id, "Mine"))).toStrictEqual(
        MISSING,
      );
      expect(yield* eventsOf(api)).toStrictEqual([]);
      expect(
        yield* api.sql.query("SELECT device_label FROM passkeys WHERE user_id = 'user-2'"),
      ).toStrictEqual([{ device_label: "Laptop" }]);
    }).pipe(Effect.scoped),
  );
});

describe("the removal of a passkey", () => {
  /** `openChecked` with a second passkey of the same user. */
  const openTwo = Effect.gen(function* () {
    const { api, passkey } = yield* openChecked();
    const second = yield* makePasskey;
    yield* api.addPasskey(second);
    return { api, passkey, second };
  });

  it.effect("ends its sign-in, and gives one event", () =>
    Effect.gen(function* () {
      const { api, passkey, second } = yield* openTwo;
      const answer = yield* remove(api, "token", second.id);
      expect(answer.status).toBe(200);
      expect(yield* jsonOf(answer)).toStrictEqual({ version: 1, removedPasskeyId: second.id });
      expect(yield* storedIds(api)).toStrictEqual([passkey.id]);
      expect(yield* eventsOf(api)).toStrictEqual([
        { user_id: "user-1", kind: "passkey_removed", created_at: START_MS, detail: "Laptop" },
      ]);
      const login = yield* api.auth.beginLogin;
      const session = yield* Effect.exit(
        api.auth.completeLogin({
          challengeId: login.challengeId,
          deviceLabel: undefined,
          response: yield* second.answer(String(login.options["challenge"])),
        }),
      );
      expect(session._tag).toBe("Failure");
      expect(yield* outcomeOf(yield* remove(api, "token", second.id))).toStrictEqual(MISSING);
    }).pipe(Effect.scoped),
  );

  it.effect("needs a check of the last 10 minutes", () =>
    Effect.gen(function* () {
      const { api, second } = yield* openTwo;
      yield* TestClock.setTime(START_MS + 10 * MINUTE_MS + 1);
      expect(yield* outcomeOf(yield* remove(api, "token", second.id))).toStrictEqual(REQUIRED);
      expect(yield* storedIds(api)).toHaveLength(2);
      yield* toMinute(10);
      expect((yield* remove(api, "token", second.id)).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("is refused for the last passkey", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openTwoAccounts;
      const answer = yield* remove(api, "token", passkey.id);
      expect(answer.status).toBe(409);
      expect(yield* jsonOf(answer)).toStrictEqual({
        _tag: CONFLICT.tag,
        message: "The last passkey of an account cannot be removed.",
      });
      expect(yield* storedIds(api)).toHaveLength(2);
      expect(yield* eventsOf(api)).toStrictEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps one passkey when two requests remove both at the same time", () =>
    Effect.gen(function* () {
      const { api, passkey, second } = yield* openTwo;
      const answers = yield* Effect.all(
        [remove(api, "token", passkey.id), remove(api, "token", second.id)],
        { concurrency: 2 },
      );
      const statuses = Arr.map(answers, ({ status }) => status);
      expect(Arr.sort(statuses, Order.Number)).toStrictEqual([200, 409]);
      expect(yield* storedIds(api)).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("ends the check of the other sessions of the user, and no session", () =>
    Effect.gen(function* () {
      const { api, second } = yield* openTwo;
      yield* api.addPasskey(yield* makePasskey, "user-2");
      const checked = { passkeyCheckedAt: START_MS };
      yield* api.addSession("lost", "full", FULL_END, checked);
      yield* api.addSession("other", "full", FULL_END, { ...checked, userId: "user-2" });
      expect((yield* remove(api, "token", second.id)).status).toBe(200);
      expect(yield* api.checkedAt("lost")).toBeNull();
      expect(yield* api.checkedAt("token")).toBe(START_MS);
      expect(yield* api.checkedAt("other")).toBe(START_MS);
      const add = yield* send(api, "lost", "POST", `${PASSKEYS}/options`);
      expect(yield* outcomeOf(add)).toStrictEqual(REQUIRED);
      expect((yield* api.request(PASSKEYS, withBearer("lost"))).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("ends no check when it is refused", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      yield* api.addSession("phone", "full", FULL_END, { passkeyCheckedAt: START_MS });
      expect(yield* outcomeOf(yield* remove(api, "token", passkey.id))).toStrictEqual(CONFLICT);
      expect(yield* api.checkedAt("phone")).toBe(START_MS);
    }).pipe(Effect.scoped),
  );

  it.effect("stops a sign-in and a check with that passkey before their write", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked({
        sql: (sql): AccountsSql => ({
          ...sql,
          batch: (statements) =>
            Effect.andThen(sql.execute("DELETE FROM passkeys"), sql.batch(statements)),
        }),
      });
      yield* toMinute(20);
      const login = yield* api.auth.beginLogin;
      const refused = yield* Effect.flip(
        api.auth.completeLogin({
          challengeId: login.challengeId,
          deviceLabel: undefined,
          response: yield* passkey.answer(String(login.options["challenge"])),
        }),
      );
      expect(refused._tag).toBe(SIGNED_OUT.tag);
      expect(yield* api.sql.query("SELECT token_hash FROM sessions")).toHaveLength(1);
      expect(yield* api.sql.query("SELECT id FROM devices")).toHaveLength(1);

      yield* api.addPasskey(passkey);
      const check = yield* send(api, "token", "POST", "/auth/passkey/check/options");
      const asked = yield* Schema.decodeUnknownEffect(Asked)(yield* jsonOf(check));
      const answer = yield* send(api, "token", "POST", "/auth/passkey/check/verify", {
        challengeId: asked.challengeId,
        response: yield* passkey.answer(asked.options.challenge),
      });
      expect(yield* outcomeOf(answer)).toStrictEqual(REFUSED);
      expect(yield* api.checkedAt("token")).toBe(START_MS);
      expect(yield* eventsOf(api)).toStrictEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("stops an add and a removal of another session before their write", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked({
        sql: (sql): AccountsSql => ({
          ...sql,
          batch: (statements) =>
            Effect.andThen(
              sql.execute("UPDATE sessions SET passkey_checked_at = NULL"),
              sql.batch(statements),
            ),
        }),
      });
      const second = yield* makePasskey;
      yield* api.addPasskey(second);
      const asked = yield* askAdd(api, "token");
      const added = yield* finishAdd(api, "token", asked, yield* makePasskey);
      expect(yield* outcomeOf(added)).toStrictEqual(REQUIRED);

      yield* api.addSession("phone", "full", FULL_END, { passkeyCheckedAt: START_MS });
      expect(yield* outcomeOf(yield* remove(api, "phone", second.id))).toStrictEqual(REQUIRED);
      expect(new Set(yield* storedIds(api))).toStrictEqual(new Set([passkey.id, second.id]));
      expect(yield* eventsOf(api)).toStrictEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("does not reach another account", () =>
    Effect.gen(function* () {
      const { api, other } = yield* openTwoAccounts;
      yield* api.addPasskey(yield* makePasskey, "user-2");
      expect(yield* outcomeOf(yield* remove(api, "token", other.id))).toStrictEqual(MISSING);
      expect(yield* storedIds(api)).toHaveLength(3);
      expect(yield* eventsOf(api)).toStrictEqual([]);
    }).pipe(Effect.scoped),
  );
});

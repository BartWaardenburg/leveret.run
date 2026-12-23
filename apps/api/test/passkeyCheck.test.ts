/** The passkey check before a sensitive action (ADR 0009, step-up). */
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { completeCheckBatch } from "../src/auth/store.ts";
import { sha256HexString } from "../src/auth/crypto.ts";
import { type Gesture, makePasskey, type TestPasskey } from "./support/passkey.ts";
import { recordingUpload } from "./support/runs.ts";
import {
  DAY_MS,
  openSessionApi,
  type SessionApi,
  START_MS,
  withBearer,
  withCookie,
} from "./support/sessions.ts";

const MINUTE_MS = 60 * 1000;
const FULL_END = START_MS + 30 * DAY_MS;
const CHECK = "/auth/passkey/check";

/** Moves the test clock to a number of minutes after the sign-in. */
const toMinute = (minute: number): Effect.Effect<void> =>
  TestClock.setTime(START_MS + minute * MINUTE_MS);

const Options = Schema.Struct({
  challengeId: Schema.String,
  options: Schema.Struct({
    challenge: Schema.String,
    userVerification: Schema.optional(Schema.String),
    allowCredentials: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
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
const SIGNED_OUT = { status: 401, tag: "@leveret/contract/Unauthorized" };

const post = (token: string, body?: string): RequestInit => ({
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  ...(body === undefined ? {} : { body }),
});

/** Asks for a challenge in a session. */
const askCheck = (api: SessionApi, token: string) =>
  Effect.gen(function* () {
    const answer = yield* api.request(`${CHECK}/options`, post(token));
    expect(answer.status).toBe(200);
    return yield* Effect.orDie(Schema.decodeUnknownEffect(Options)(yield* jsonOf(answer)));
  });

type Asked = Effect.Success<ReturnType<typeof askCheck>>;

const JsonText = Schema.fromJsonString(Schema.Unknown);

const VerifyBody = Schema.fromJsonString(
  Schema.Struct({ challengeId: Schema.String, response: Schema.Unknown }),
);

/** Answers a challenge with a passkey, in the session of `token`. */
const answerCheck = (
  api: SessionApi,
  token: string,
  asked: Asked,
  passkey: TestPasskey,
  gesture?: Gesture,
) =>
  passkey.answer(asked.options.challenge, gesture).pipe(
    Effect.flatMap((response) =>
      Schema.encodeEffect(VerifyBody)({ challengeId: asked.challengeId, response }),
    ),
    Effect.orDie,
    Effect.flatMap((body) => api.request(`${CHECK}/verify`, post(token, body))),
  );

const eventsOf = (api: SessionApi) =>
  api.sql
    .query("SELECT user_id, kind, created_at, detail FROM security_events ORDER BY created_at")
    .pipe(Effect.orDie);

/** The API with a passkey of `user-1` and a session whose last check was at the sign-in. */
const openChecked = (options?: Parameters<typeof openSessionApi>[0]) =>
  Effect.gen(function* () {
    const api = yield* openSessionApi(options);
    const passkey = yield* makePasskey;
    yield* api.addPasskey(passkey);
    yield* api.addSession("token", "full", FULL_END, { passkeyCheckedAt: START_MS });
    return { api, passkey };
  });

const WRITE_TOKEN = '{"label":"Desk","scopes":["read_plan","write_plan"]}';
const READ_TOKEN = '{"label":"Desk","scopes":["read_runs"]}';
const DEFAULT_TOKEN = '{"label":"Desk"}';

/** The actions that need a check. Without a run, the archive answers 404 after the check. */
const SENSITIVE = [
  ["the export", "/account/export", withBearer("token"), 200],
  ["an archive", "/account/export/files?archive=0", withBearer("token"), 404],
  ["the schedule of a deletion", "/account/deletion", post("token"), 200],
  ["a new token with write rights", "/account/mcp-tokens", post("token", WRITE_TOKEN), 200],
  ["a new token that can only read", "/account/mcp-tokens", post("token", READ_TOKEN), 200],
  ["a new token without named scopes", "/account/mcp-tokens", post("token", DEFAULT_TOKEN), 200],
] as const;

describe.each(SENSITIVE)("%s", (_name, path, init, allowed) => {
  it.effect("passes for 10 minutes after the check, and not later", () =>
    Effect.gen(function* () {
      const { api } = yield* openChecked();
      yield* TestClock.setTime(START_MS + 10 * MINUTE_MS + 1);
      expect(yield* outcomeOf(yield* api.request(path, init))).toStrictEqual(REQUIRED);
      expect(yield* api.sql.query("SELECT 1 FROM account_deletion_queue")).toStrictEqual([]);
      expect(yield* api.sql.query("SELECT 1 FROM mcp_tokens")).toStrictEqual([]);

      yield* toMinute(10);
      expect((yield* api.request(path, init)).status).toBe(allowed);
    }).pipe(Effect.scoped),
  );

  it.effect("needs a check in a session that never had one", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("token", "full", FULL_END);
      expect(yield* outcomeOf(yield* api.request(path, init))).toStrictEqual(REQUIRED);
    }).pipe(Effect.scoped),
  );

  it.effect("passes again after a new check in the same session", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      yield* toMinute(60);
      expect((yield* api.request(path, init)).status).toBe(403);
      const asked = yield* askCheck(api, "token");
      expect((yield* answerCheck(api, "token", asked, passkey)).status).toBe(200);
      expect((yield* api.request(path, init)).status).toBe(allowed);
    }).pipe(Effect.scoped),
  );
});

describe("the actions that need no check", () => {
  it.effect(
    "are the cancel of a deletion, the list of archives and each action that ends access",
    () =>
      Effect.gen(function* () {
        const { api } = yield* openChecked();
        yield* api.addSession("other", "full", FULL_END);
        const newToken = post("token", '{"id":"desk-1","label":"Desk"}');
        expect((yield* api.request("/account/mcp-tokens", newToken)).status).toBe(200);
        expect((yield* api.request("/account/deletion", post("token"))).status).toBe(200);
        yield* api.addSession("third", "full", FULL_END);
        yield* toMinute(60);

        const cancel = { method: "DELETE", ...withBearer("token") };
        expect((yield* api.request("/account/deletion", cancel)).status).toBe(200);
        expect((yield* api.request("/account/sessions/third-device", cancel)).status).toBe(200);
        const read = withBearer("token");
        expect((yield* api.request("/account/export/archives", read)).status).toBe(200);
        expect((yield* api.request("/account/mcp-tokens/desk-1", cancel)).status).toBe(200);
      }).pipe(Effect.scoped),
  );

  it.effect("let a download that started go on after the check is too old", () =>
    Effect.gen(function* () {
      const { api } = yield* openChecked();
      yield* api.addSession("watch", "watch", FULL_END);
      const upload = yield* recordingUpload("run-1", "sr.none.1", START_MS - DAY_MS);
      const stored = yield* api.request("/runs/run-1/recording", {
        ...post("watch", yield* Schema.encodeEffect(JsonText)(upload)),
        method: "PUT",
      });
      expect(stored.status).toBe(200);

      const path = "/account/export/files?archive=0";
      yield* toMinute(10);
      const download = yield* api.request(path, withBearer("token"));
      expect(download.status).toBe(200);
      yield* toMinute(30);
      const bytes = new Uint8Array(yield* Effect.promise(() => download.arrayBuffer()));
      // The last record of a ZIP file: the archive is whole.
      expect(Arr.fromIterable(bytes.subarray(-22, -18))).toStrictEqual([0x50, 0x4b, 0x05, 0x06]);
      expect((yield* api.request(path, withBearer("token"))).status).toBe(403);
    }).pipe(Effect.scoped),
  );
});

describe("a passkey check", () => {
  it.effect("stores its time and one event, and changes nothing else of the session", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      yield* toMinute(60);
      const before = yield* api.stored("token");
      const answer = yield* answerCheck(api, "token", yield* askCheck(api, "token"), passkey);
      expect(answer.status).toBe(200);
      expect(answer.headers.getSetCookie()).toStrictEqual([]);
      expect(yield* jsonOf(answer)).toStrictEqual({ ok: true });
      const now = START_MS + 60 * MINUTE_MS;
      expect(yield* api.checkedAt("token")).toBe(now);
      expect(yield* api.stored("token")).toStrictEqual(before);
      expect(yield* eventsOf(api)).toStrictEqual([
        { user_id: "user-1", kind: "passkey_check", created_at: now, detail: "Laptop" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("tells a link one minute early that it needs a check", () =>
    Effect.gen(function* () {
      const { api } = yield* openChecked();
      const status = Effect.flatMap(api.request(CHECK, withCookie("token")), jsonOf);
      yield* toMinute(9);
      expect(yield* status).toStrictEqual({ needed: false });
      yield* TestClock.setTime(START_MS + 9 * MINUTE_MS + 1);
      expect(yield* status).toStrictEqual({ needed: true });
    }).pipe(Effect.scoped),
  );

  it.effect("offers only the passkeys of the user", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      yield* api.addPasskey(yield* makePasskey, "user-2");
      const { options } = yield* askCheck(api, "token");
      expect(Arr.map(options.allowCredentials ?? [], ({ id }) => id)).toStrictEqual([passkey.id]);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses the passkey of another account, and leaves the session open", () =>
    Effect.gen(function* () {
      const { api } = yield* openChecked();
      const other = yield* makePasskey;
      yield* api.addPasskey(other, "user-2");
      yield* toMinute(60);
      const answer = yield* answerCheck(api, "token", yield* askCheck(api, "token"), other);
      expect(yield* outcomeOf(answer)).toStrictEqual(REFUSED);
      expect(yield* api.checkedAt("token")).toBe(START_MS);
      expect(yield* eventsOf(api)).toStrictEqual([]);
      expect((yield* api.request("/auth/session", withBearer("token"))).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a wrong signature, and that ends the challenge", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      yield* toMinute(60);
      const asked = yield* askCheck(api, "token");
      const wrong = { ...asked, options: { challenge: "AAEC" } };
      expect(yield* outcomeOf(yield* answerCheck(api, "token", wrong, passkey))).toStrictEqual(
        REFUSED,
      );
      expect(yield* outcomeOf(yield* answerCheck(api, "token", asked, passkey))).toStrictEqual(
        REFUSED,
      );
      expect(yield* api.checkedAt("token")).toBe(START_MS);
    }).pipe(Effect.scoped),
  );

  it.effect("uses a challenge one time", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      yield* toMinute(60);
      const asked = yield* askCheck(api, "token");
      expect((yield* answerCheck(api, "token", asked, passkey)).status).toBe(200);
      yield* toMinute(61);
      expect(yield* outcomeOf(yield* answerCheck(api, "token", asked, passkey))).toStrictEqual(
        REFUSED,
      );
      expect(yield* api.checkedAt("token")).toBe(START_MS + 60 * MINUTE_MS);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a challenge that is 5 minutes old", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      const asked = yield* askCheck(api, "token");
      yield* toMinute(5);
      expect(yield* outcomeOf(yield* answerCheck(api, "token", asked, passkey))).toStrictEqual(
        REFUSED,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("takes a challenge only in the session that asked for it", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      yield* api.addSession("other", "full", FULL_END);
      const asked = yield* askCheck(api, "token");
      expect(yield* outcomeOf(yield* answerCheck(api, "other", asked, passkey))).toStrictEqual(
        REFUSED,
      );
      expect(yield* api.checkedAt("other")).toBeNull();
      expect((yield* answerCheck(api, "token", asked, passkey)).status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("and a sign-in never take the challenge of each other", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      const signIn = yield* api.auth.beginLogin;
      const login: Asked = {
        challengeId: signIn.challengeId,
        options: { challenge: String(signIn.options["challenge"]) },
      };
      expect(yield* outcomeOf(yield* answerCheck(api, "token", login, passkey))).toStrictEqual(
        REFUSED,
      );
      const asked = yield* askCheck(api, "token");
      const session = yield* Effect.exit(
        api.auth.completeLogin({
          challengeId: asked.challengeId,
          deviceLabel: undefined,
          response: yield* passkey.answer(asked.options.challenge),
        }),
      );
      expect(session._tag).toBe("Failure");
    }).pipe(Effect.scoped),
  );

  it.effect("is refused in a revoked session, before the request and before the write", () =>
    Effect.gen(function* () {
      const revoke = "UPDATE sessions SET revoked_at = 1 WHERE revoked_at IS NULL";
      const races = { on: false };
      const { api, passkey } = yield* openChecked({
        sql: (sql) => ({
          ...sql,
          batch: (statements) =>
            races.on
              ? Effect.andThen(sql.execute(revoke), sql.batch(statements))
              : sql.batch(statements),
        }),
      });
      yield* toMinute(60);
      const first = yield* askCheck(api, "token");
      races.on = true;
      expect(yield* outcomeOf(yield* answerCheck(api, "token", first, passkey))).toStrictEqual(
        SIGNED_OUT,
      );
      races.on = false;
      expect(yield* outcomeOf(yield* answerCheck(api, "token", first, passkey))).toStrictEqual(
        SIGNED_OUT,
      );
      expect((yield* api.request(`${CHECK}/options`, post("token"))).status).toBe(401);
      expect(yield* api.checkedAt("token")).toBe(START_MS);
      expect(yield* eventsOf(api)).toStrictEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("passes in two tabs that ask at the same time, and opens the actions of both", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      yield* toMinute(60);
      const first = yield* askCheck(api, "token");
      const second = yield* askCheck(api, "token");
      expect((yield* answerCheck(api, "token", second, passkey)).status).toBe(200);
      expect((yield* api.request("/account/export", withCookie("token"))).status).toBe(200);
      yield* toMinute(61);
      expect((yield* answerCheck(api, "token", first, passkey)).status).toBe(200);
      expect(yield* api.checkedAt("token")).toBe(START_MS + 61 * MINUTE_MS);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the later time when the earlier check writes last", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      const tokenHash = yield* sha256HexString("token");
      for (const minute of [61, 60]) {
        yield* completeCheckBatch(api.sql, {
          passkeyId: passkey.id,
          newCounter: minute,
          userVerified: true,
          deviceLabel: "Laptop",
          tokenHash,
          securityEventId: `event-${minute}`,
          nowMs: START_MS + minute * MINUTE_MS,
        });
      }
      expect(yield* api.checkedAt("token")).toBe(START_MS + 61 * MINUTE_MS);
    }).pipe(Effect.scoped),
  );

  it.effect("comes with a sign-in, and never with an extension or a watch credential", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      yield* toMinute(5);
      const { challengeId, options } = yield* api.auth.beginLogin;
      const { sessionToken } = yield* api.auth.completeLogin({
        challengeId,
        deviceLabel: undefined,
        response: yield* passkey.answer(String(options["challenge"])),
      });
      expect(yield* api.checkedAt(sessionToken)).toBe(START_MS + 5 * MINUTE_MS);

      const { code, pollSecret } = yield* api.auth.createWatchCode(undefined);
      yield* api.auth.claimWatchCode({ userId: "user-1", code, deviceLabel: undefined });
      const claimed = yield* api.auth.pollWatchCode({ code, pollSecret });
      expect(claimed.status).toBe("claimed");
      if (claimed.status === "claimed") {
        expect(yield* api.checkedAt(claimed.sessionToken)).toBeNull();
      }

      yield* TestClock.setTime(START_MS + 10 * DAY_MS);
      yield* api.request("/auth/session", withBearer("token"));
      yield* api.runBackground;
      expect((yield* api.stored("token")).expiresAt).toBe(START_MS + 40 * DAY_MS);
      expect(yield* api.checkedAt("token")).toBe(START_MS);
    }).pipe(Effect.scoped),
  );

  it.effect("stops after 20 requests of a user in 10 minutes, for that user only", () =>
    Effect.gen(function* () {
      const { api } = yield* openChecked();
      yield* api.addPasskey(yield* makePasskey, "user-2");
      yield* api.addSession("other", "full", FULL_END, { userId: "user-2" });
      const statusOf = (token: string) =>
        Effect.map(api.request(`${CHECK}/options`, post(token)), ({ status }) => status);
      const statuses = yield* Effect.forEach(Arr.range(1, 21), () => statusOf("token"));
      expect(statuses).toStrictEqual([...Arr.makeBy(20, () => 200), 429]);
      const verify = post("token", '{"challengeId":"challenge-1","response":{}}');
      expect((yield* api.request(`${CHECK}/verify`, verify)).status).toBe(429);
      expect(yield* statusOf("other")).toBe(200);
      yield* toMinute(10);
      expect(yield* statusOf("token")).toBe(200);
    }).pipe(Effect.scoped),
  );
});

describe("the user verification of a passkey check", () => {
  /** Signs in with a passkey, and gives the token of the new session. */
  const signIn = (api: SessionApi, passkey: TestPasskey, gesture: Gesture) =>
    Effect.gen(function* () {
      const { challengeId, options } = yield* api.auth.beginLogin;
      const { sessionToken } = yield* api.auth.completeLogin({
        challengeId,
        deviceLabel: undefined,
        response: yield* passkey.answer(String(options["challenge"]), gesture),
      });
      return sessionToken;
    });

  /** Makes an account with a new passkey, and gives the token of its session. */
  const register = (api: SessionApi, passkey: TestPasskey, gesture: Gesture) =>
    Effect.gen(function* () {
      const { challengeId, options } = yield* api.auth.beginRegister(undefined);
      const { sessionToken } = yield* api.auth.completeRegister({
        challengeId,
        deviceLabel: undefined,
        response: yield* passkey.register(String(options["challenge"]), gesture),
      });
      return sessionToken;
    });

  /** Runs a check, and gives the verification that the API asked for with the status of the answer. */
  const check = (api: SessionApi, token: string, passkey: TestPasskey, gesture: Gesture) =>
    Effect.gen(function* () {
      const asked = yield* askCheck(api, token);
      const { status } = yield* answerCheck(api, token, asked, passkey, gesture);
      return [asked.options.userVerification, status];
    });

  const exportStatus = (api: SessionApi, token: string) =>
    Effect.map(api.request("/account/export", withBearer(token)), ({ status }) => status);

  it.effect("stays necessary after a registration that verified the user", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      const passkey = yield* makePasskey;
      const token = yield* register(api, passkey, "verified");
      yield* toMinute(60);
      expect(yield* check(api, token, passkey, "present")).toStrictEqual(["required", 400]);
      expect(yield* api.checkedAt(token)).toBe(START_MS);
      expect(yield* exportStatus(api, token)).toBe(403);
      expect(yield* check(api, token, passkey, "verified")).toStrictEqual(["required", 200]);
      expect(yield* exportStatus(api, token)).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("stays necessary after a sign-in that verified the user", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      yield* signIn(api, passkey, "verified");
      yield* toMinute(60);
      expect(yield* check(api, "token", passkey, "present")).toStrictEqual(["required", 400]);
      expect(yield* exportStatus(api, "token")).toBe(403);
    }).pipe(Effect.scoped),
  );

  it.effect("stays necessary after a check that verified the user, also after a later touch", () =>
    Effect.gen(function* () {
      const { api, passkey } = yield* openChecked();
      yield* toMinute(60);
      // The database does not know yet if this passkey can verify its user.
      expect(yield* check(api, "token", passkey, "present")).toStrictEqual(["preferred", 200]);
      expect(yield* check(api, "token", passkey, "verified")).toStrictEqual(["preferred", 200]);
      expect(yield* check(api, "token", passkey, "present")).toStrictEqual(["required", 400]);
      // A sign-in takes a touch, and does not make the check weaker.
      yield* signIn(api, passkey, "present");
      expect(yield* check(api, "token", passkey, "present")).toStrictEqual(["required", 400]);
    }).pipe(Effect.scoped),
  );

  it.effect("does not come with a sign-in that is weaker than a check", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      const passkey = yield* makePasskey;
      yield* register(api, passkey, "verified");
      const touched = yield* signIn(api, passkey, "present");
      expect((yield* api.request("/auth/session", withBearer(touched))).status).toBe(200);
      expect(yield* api.checkedAt(touched)).toBeNull();
      expect(yield* exportStatus(api, touched)).toBe(403);
      expect(yield* check(api, touched, passkey, "verified")).toStrictEqual(["required", 200]);
      expect(yield* exportStatus(api, touched)).toBe(200);
      expect(yield* exportStatus(api, yield* signIn(api, passkey, "verified"))).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.effect("is not necessary for a key that never verified its user", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      const key = yield* makePasskey;
      yield* register(api, key, "present");
      const token = yield* signIn(api, key, "present");
      for (const minute of [60, 120]) {
        yield* toMinute(minute);
        expect(yield* exportStatus(api, token)).toBe(403);
        expect(yield* check(api, token, key, "present")).toStrictEqual(["preferred", 200]);
        expect(yield* exportStatus(api, token)).toBe(200);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("holds for each passkey of an account with a phone and a key", () =>
    Effect.gen(function* () {
      const { api, passkey: phone } = yield* openChecked();
      const key = yield* makePasskey;
      yield* api.addPasskey(key);
      yield* signIn(api, phone, "verified");
      yield* toMinute(60);
      expect(yield* check(api, "token", phone, "present")).toStrictEqual(["preferred", 400]);
      expect(yield* exportStatus(api, "token")).toBe(403);
      expect(yield* check(api, "token", key, "present")).toStrictEqual(["preferred", 200]);
      expect(yield* check(api, "token", phone, "verified")).toStrictEqual(["preferred", 200]);
      expect(yield* check(api, "token", key, "verified")).toStrictEqual(["preferred", 200]);
      expect(yield* check(api, "token", key, "present")).toStrictEqual(["required", 400]);
    }).pipe(Effect.scoped),
  );

  it.effect("of another account changes nothing in that account", () =>
    Effect.gen(function* () {
      const { api } = yield* openChecked();
      const other = yield* makePasskey;
      yield* api.addPasskey(other, "user-2");
      yield* api.addSession("other", "full", FULL_END, { userId: "user-2" });
      expect(yield* check(api, "token", other, "verified")).toStrictEqual(["preferred", 400]);
      expect(yield* check(api, "other", other, "present")).toStrictEqual(["preferred", 200]);
    }).pipe(Effect.scoped),
  );
});

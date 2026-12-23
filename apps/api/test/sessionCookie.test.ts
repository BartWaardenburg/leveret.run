import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { DAY_MS, openSessionApi, START_MS, withCookie } from "./support/sessions.ts";

const YEAR_SECONDS = 365 * 24 * 60 * 60;

const SIGN_IN = {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: '{"challengeId":"challenge-1","response":{}}',
};

const SESSION = {
  userId: "user-1",
  deviceId: "device-1",
  sessionToken: "token",
  expiresAt: START_MS + 30 * DAY_MS,
};

/** The API whose sign-in always gives `SESSION`. */
const openApi = (secureCookie: boolean) =>
  openSessionApi({
    secureCookie,
    auth: (auth) => ({
      ...auth,
      completeLogin: () => Effect.succeed(SESSION),
      completeRegister: () => Effect.succeed(SESSION),
    }),
  });

describe.each([
  ["a local origin", false, ""],
  ["an https origin", true, "; Secure"],
] as const)("the session cookie on %s", (_name, secureCookie, secure) => {
  it.effect.each(["/auth/passkey/login/verify", "/auth/passkey/register/verify"])(
    "lives one year, the longest life of a session, after %s",
    (path) =>
      Effect.gen(function* () {
        const api = yield* openApi(secureCookie);
        const answer = yield* api.request(path, SIGN_IN);
        expect(answer.status).toBe(200);
        expect(answer.headers.getSetCookie()).toStrictEqual([
          `leveret_session=token; Max-Age=${YEAR_SECONDS}; Path=/; HttpOnly${secure}; SameSite=Lax`,
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect("ends at a sign-out", () =>
    Effect.gen(function* () {
      const api = yield* openApi(secureCookie);
      yield* api.addSession("token", "full", SESSION.expiresAt);
      const answer = yield* api.request("/auth/logout", { method: "POST", ...withCookie("token") });
      expect(answer.status).toBe(200);
      expect(answer.headers.getSetCookie()).toStrictEqual([
        `leveret_session=; Max-Age=0; Path=/; HttpOnly${secure}; SameSite=Lax`,
      ]);
    }).pipe(Effect.scoped),
  );
});

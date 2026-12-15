import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { verifyPasskey } from "../src/app/leveret.ts";
import { apiRoutes, bodiesOf, posted, unauthorized, urlsOf } from "./apiFake.ts";

/** The check of one passkey, as the page sends it. */
const payload = { challengeId: "c1", response: { id: "credential-1" } };

describe("the passkey check of the browser", () => {
  it.effect("reads the session from an answer without a session token", () =>
    Effect.gen(function* () {
      const api = apiRoutes({
        "/auth/passkey/login/verify": {
          status: 200,
          body: { userId: "user-1", deviceId: "device-1", expiresAt: 1 },
        },
      });
      const session = yield* verifyPasskey("signIn", payload).pipe(Effect.provide(api.layer));
      expect(session).toStrictEqual({ userId: "user-1", deviceId: "device-1", expiresAt: 1 });
      expect(urlsOf(posted(api))).toStrictEqual(["http://api.test/auth/passkey/login/verify"]);
      expect(yield* bodiesOf(posted(api))).toStrictEqual([payload]);
    }),
  );

  it.effect("posts a registration to the register path", () =>
    Effect.gen(function* () {
      const api = apiRoutes({
        "/auth/passkey/register/verify": {
          status: 200,
          body: { userId: "user-1", deviceId: "device-1", expiresAt: 1 },
        },
      });
      yield* verifyPasskey("register", payload).pipe(Effect.provide(api.layer));
      expect(urlsOf(posted(api))).toStrictEqual(["http://api.test/auth/passkey/register/verify"]);
    }),
  );

  it.effect("fails with the contract error of a refused passkey", () =>
    Effect.gen(function* () {
      const refused = apiRoutes({ "/auth/passkey/login/verify": unauthorized });
      const bad = apiRoutes({
        "/auth/passkey/login/verify": {
          status: 400,
          body: { _tag: "@leveret/contract/BadRequestError", message: "Challenge expired." },
        },
      });
      const down = apiRoutes({
        "/auth/passkey/login/verify": { status: 502, body: { message: "Bad gateway" } },
      });
      const run = (layer: typeof refused.layer) =>
        verifyPasskey("signIn", payload).pipe(Effect.flip, Effect.provide(layer));
      expect((yield* run(refused.layer))._tag).toBe("@leveret/contract/Unauthorized");
      const badError = yield* run(bad.layer);
      assert.strictEqual(badError._tag, "@leveret/contract/BadRequestError");
      expect(badError).toMatchObject({ message: "Challenge expired." });
      expect((yield* run(down.layer))._tag).toBe("@leveret/web/ApiUnavailable");
    }),
  );
});

import { afterEach, assert, describe, expect, it, vi } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { bytesToBase64Url } from "../src/app/base64.ts";
import { creationOptions, Passkeys, requestOptions } from "../src/app/passkeys.ts";

const challenge = new Uint8Array([1, 2, 3, 250, 251, 252]);
const userId = new TextEncoder().encode("user-1");
const credentialId = new Uint8Array([9, 8, 7]);

describe("the passkey options", () => {
  it.effect("decode the registration JSON of the API into browser options", () =>
    Effect.gen(function* () {
      const options = yield* creationOptions({
        challenge: bytesToBase64Url(challenge),
        rp: { name: "Leveret", id: "localhost" },
        user: { id: bytesToBase64Url(userId), name: "runner", displayName: "Leveret Runner" },
        pubKeyCredParams: [{ alg: -7, type: "public-key" }],
        timeout: 60_000,
        attestation: "none",
        excludeCredentials: [
          { id: bytesToBase64Url(credentialId), type: "public-key", transports: ["usb"] },
        ],
        authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
        extensions: { credProps: true },
      });
      expect(options.challenge).toStrictEqual(challenge);
      expect(options.user.id).toStrictEqual(userId);
      expect(options.rp).toStrictEqual({ name: "Leveret", id: "localhost" });
      expect(options.excludeCredentials).toStrictEqual([{ id: credentialId, type: "public-key" }]);
      expect(options.authenticatorSelection).toStrictEqual({
        residentKey: "preferred",
        userVerification: "preferred",
      });
    }),
  );

  it.effect("decode the sign-in JSON of the API into browser options", () =>
    Effect.gen(function* () {
      const options = yield* requestOptions({
        challenge: bytesToBase64Url(challenge),
        rpId: "localhost",
        userVerification: "preferred",
      });
      expect(options).toStrictEqual({
        challenge,
        allowCredentials: [],
        rpId: "localhost",
        userVerification: "preferred",
      });
    }),
  );

  it.effect("fail with a PasskeyFailed on a bad challenge or a missing field", () =>
    Effect.gen(function* () {
      const badChallenge = yield* Effect.exit(requestOptions({ challenge: "a$" }));
      const missing = yield* Effect.exit(creationOptions({ challenge: "AAEC" }));
      assert.isTrue(Exit.isFailure(badChallenge));
      assert.isTrue(Exit.isFailure(missing));
      expect(String(badChallenge)).toContain("PasskeyFailed");
      expect(String(missing)).toContain("PasskeyFailed");
    }),
  );
});

describe("an interrupted passkey request", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const registration = {
    challenge: "AAEC",
    rp: { name: "Leveret", id: "localhost" },
    user: { id: "AAEC", name: "runner", displayName: "Leveret Runner" },
    pubKeyCredParams: [{ alg: -7, type: "public-key" }],
  };

  it.effect.each([
    ["registration", "register", registration],
    ["sign-in", "authenticate", { challenge: "AAEC" }],
  ] as const)("closes the dialog of a %s", ([, ceremony, options]) =>
    Effect.gen(function* () {
      const signals = new Array<AbortSignal | undefined>();
      // The browser ends a request only after an answer or an abort.
      const open = ({ signal }: { readonly signal?: AbortSignal }) => {
        signals.push(signal);
        return Promise.race([]);
      };
      vi.stubGlobal("PublicKeyCredential", class {});
      vi.stubGlobal("navigator", { credentials: { create: open, get: open } });
      const passkeys = yield* Passkeys;
      const request = yield* Effect.forkChild(passkeys[ceremony](options), {
        startImmediately: true,
      });
      yield* Effect.yieldNow;
      expect(Arr.map(signals, (signal) => signal?.aborted)).toStrictEqual([false]);
      yield* Fiber.interrupt(request);
      expect(Arr.map(signals, (signal) => signal?.aborted)).toStrictEqual([true]);
    }).pipe(Effect.provide(Passkeys.layerBrowser)),
  );
});

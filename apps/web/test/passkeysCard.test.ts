/** The passkeys card of the account tab: the list, the add, the rename and the removal. */
import { afterEach, beforeEach, describe, expect, layer, vi } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { FocusProbe } from "../src/app/focus.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, type ApiFake, pending, prepareRoutes, samplePasskeys } from "./apiFake.ts";

class FakeAssertion {
  readonly clientDataJSON = new ArrayBuffer(1);
  readonly authenticatorData = new ArrayBuffer(1);
  readonly signature = new ArrayBuffer(1);
  readonly userHandle = null;
}

class FakeAttestation {
  readonly clientDataJSON = new ArrayBuffer(1);
  readonly attestationObject = new ArrayBuffer(1);
  readonly getTransports = () => ["usb"];
}

class FakeCredential {
  readonly id = "AAEC";
  readonly rawId = new ArrayBuffer(3);
  readonly authenticatorAttachment = "platform";
  readonly response: FakeAssertion | FakeAttestation;
  constructor(response: FakeAssertion | FakeAttestation) {
    this.response = response;
  }
}

const confirmed = (): Promise<unknown> => Promise.resolve(new FakeCredential(new FakeAssertion()));
const created = (): Promise<unknown> => Promise.resolve(new FakeCredential(new FakeAttestation()));
const failsWith = (name: string) => (): Promise<unknown> =>
  Promise.reject(new DOMException("Refused.", name));

/** The browser of the runner: the dialogs that opened, and what each one gives. */
const browser = {
  opened: new Array<"check" | "create">(),
  excluded: new Array<number>(),
  signals: new Array<AbortSignal | undefined>(),
  check: confirmed,
  create: created,
};

const ok = (body: unknown) => ({ status: 200, body });
const refusal = (status: number, tag: string, message: string) => ({
  status,
  body: { _tag: `@leveret/contract/${tag}`, message },
});
const required = refusal(403, "PasskeyCheckRequired", "Check the passkey.");

const [laptop, key] = samplePasskeys;
const phone = { ...key, id: "passkey_phone", label: "Passkey 3" };
const listOf = (...passkeys: ReadonlyArray<unknown>) => ok({ version: 1, passkeys });

const addOptions = ok({
  challengeId: "add-1",
  options: {
    challenge: "AAEC",
    rp: { name: "Leveret", id: "localhost" },
    user: { id: "AAEC", name: "runner", displayName: "Leveret Runner" },
    pubKeyCredParams: [{ alg: -7, type: "public-key" }],
    excludeCredentials: [
      { id: "AAEC", type: "public-key", transports: ["internal"] },
      { id: "AAED", type: "public-key" },
    ],
  },
});

const base: Parameters<typeof apiRoutes>[0] = {
  ...prepareRoutes,
  "POST /auth/passkey/check/options": ok({
    challengeId: "check-1",
    options: { challenge: "AAEC", rpId: "localhost" },
  }),
  "POST /auth/passkey/check/verify": ok({ ok: true }),
  "POST /account/passkeys/options": addOptions,
  "POST /account/passkeys": ok({ version: 1, passkey: phone }),
  "GET /account/mcp-tokens": ok({ version: 1, tokens: [], audit: [] }),
};

/** Reads the focus of the test host, which has no document. */
const testProbe = Layer.effect(
  FocusProbe,
  Effect.map(TestHtmlHost.TestHtmlHost, (host) =>
    Effect.sync(() => host.activeElement() === undefined),
  ),
);

const appTest = (api: ApiFake) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: "/settings" }),
    AtomRegistry.layer,
    api.layer,
    testProbe,
  ).pipe(Layer.provideMerge(TestHtmlHost.layer()), Layer.provideMerge(TestHost.layer()));

const openAccount = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
  return play;
});

const card = HtmlLocator.role("region", { name: "Passkeys" });
const within = (locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(card, locator);
const button = (name: string) => within(HtmlLocator.role("button", { name }));
const rows = within(Locator.tag("li"));
const alert = within(HtmlLocator.role("alert"));
const notice = within(Locator.className("rr-set-notice"));
const add = button("Add passkey");
const label = within(HtmlLocator.label("Label"));

/** The requests that change a passkey or check one, in order. */
const callsOf = (api: ApiFake): ReadonlyArray<string> =>
  Arr.filter(
    Arr.map(api.requests, ({ method, url }) => `${method} ${new URL(url).pathname}`),
    (call) => !Str.startsWith("GET ")(call) && Str.includes("/passkey")(call),
  );

const CHECKED = ["POST /auth/passkey/check/options", "POST /auth/passkey/check/verify"];
const OPTIONS = "POST /account/passkeys/options";
const ADD = "POST /account/passkeys";

const JsonText = Schema.fromJsonString(Schema.Unknown);
const lastBody = (api: ApiFake, method: string) =>
  Schema.decodeEffect(JsonText)(
    Arr.findLast(api.requests, (request) => request.method === method).pipe((found) =>
      found._tag === "Some" ? found.value.body : "null",
    ),
  ).pipe(Effect.orDie);

describe("the passkeys card", () => {
  beforeEach(() => {
    browser.opened = [];
    browser.excluded = [];
    browser.signals = [];
    browser.check = confirmed;
    browser.create = created;
    vi.stubGlobal("PublicKeyCredential", FakeCredential);
    vi.stubGlobal("AuthenticatorAssertionResponse", FakeAssertion);
    vi.stubGlobal("AuthenticatorAttestationResponse", FakeAttestation);
    vi.stubGlobal("navigator", {
      credentials: {
        get: ({ signal }: CredentialRequestOptions) => {
          browser.opened.push("check");
          browser.signals.push(signal);
          return browser.check();
        },
        create: ({ signal, publicKey }: CredentialCreationOptions) => {
          browser.opened.push("create");
          browser.signals.push(signal);
          browser.excluded.push(publicKey?.excludeCredentials?.length ?? 0);
          return browser.create();
        },
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const list = apiRoutes(base);
  layer(appTest(list), { buildPerTest: true })("with two passkeys", (it) => {
    it.effect("shows the name, the dates and the actions of each one", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        expect(play.root.all(rows)).toHaveLength(2);
        yield* play.expect(within(Locator.text("2 passkeys"))).toExist();
        yield* play.expect(within(Locator.text("Added 2 Nov 2026"))).toExist();
        yield* play.expect(within(Locator.text("Used 20 Dec 2026"))).toExist();
        yield* play.expect(within(Locator.text("Added 1 Dec 2026"))).toExist();
        yield* play.expect(button("Rename MacBook Pro")).toBeDisabled(false);
        yield* play.expect(button("Remove MacBook Pro")).toBeDisabled(false);
        yield* play.expect(within(Locator.text("Only passkey"))).toBeAbsent();
      }),
    );
  });

  const single = apiRoutes({ ...base, "GET /account/passkeys": listOf(laptop) });
  layer(appTest(single), { buildPerTest: true })("with one passkey", (it) => {
    it.effect("does not offer its removal, and says why", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.expect(within(Locator.text("1 passkey"))).toExist();
        yield* play.expect(button("Remove MacBook Pro")).toBeDisabled();
        yield* play.expect(within(Locator.text("Only passkey"))).toExist();
        yield* play.expect(button("Rename MacBook Pro")).toBeDisabled(false);
        yield* play.expect(add).toBeDisabled(false);
      }),
    );
  });

  const fresh = apiRoutes({
    ...base,
    "GET /account/passkeys": [listOf(laptop, key), listOf(laptop, key, phone)],
  });
  layer(appTest(fresh), { buildPerTest: true })("with a recent check", (it) => {
    it.effect("adds a passkey with one dialog", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(add);
        expect(browser.opened).toStrictEqual(["create"]);
        // The browser knows the passkeys of the account, so it makes no second one on a device.
        expect(browser.excluded).toStrictEqual([2]);
        expect(callsOf(fresh)).toStrictEqual([OPTIONS, ADD]);
        expect(yield* lastBody(fresh, "POST")).toMatchObject({
          challengeId: "add-1",
          response: { id: "AAEC", response: { transports: ["usb"] } },
        });
        expect(play.root.all(rows)).toHaveLength(3);
        yield* play.expect(notice).toHaveText("Passkey 3 added");
        yield* play.expect(add).toBeFocused();
        yield* play.expect(alert).toBeAbsent();
      }),
    );
  });

  const old = apiRoutes({ ...base, "POST /account/passkeys/options": [required, addOptions] });
  layer(appTest(old), { buildPerTest: true })("with an old check", (it) => {
    it.effect("asks for a known passkey first, and then makes the new one", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(add);
        expect(browser.opened).toStrictEqual(["check", "create"]);
        expect(callsOf(old)).toStrictEqual([OPTIONS, ...CHECKED, OPTIONS, ADD]);
        yield* play.expect(notice).toHaveText("Passkey 3 added");
      }),
    );
  });

  const lapsed = apiRoutes({
    ...base,
    "POST /account/passkeys": [required, ok({ version: 1, passkey: phone })],
  });
  layer(appTest(lapsed), { buildPerTest: true })("with a check that ends in the dialog", (it) => {
    it.effect("makes the passkey one time, and sends it again after a new check", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(add);
        expect(browser.opened).toStrictEqual(["create", "check"]);
        expect(callsOf(lapsed)).toStrictEqual([OPTIONS, ADD, ...CHECKED, ADD]);
        yield* play.expect(notice).toHaveText("Passkey 3 added");
      }),
    );
  });

  const cancelled = apiRoutes(base);
  layer(appTest(cancelled), { buildPerTest: true })("with a closed dialog", (it) => {
    it.effect("keeps the list, and the next click starts again", () =>
      Effect.gen(function* () {
        browser.create = failsWith("NotAllowedError");
        const play = yield* openAccount;
        yield* play.expect(notice).toHaveText("");
        yield* play.click(add);
        yield* play.expect(notice).toHaveText("No passkey was added.");
        yield* play.expect(add).toBeFocused();
        yield* play.expect(alert).toBeAbsent();
        expect(play.root.all(rows)).toHaveLength(2);
        expect(callsOf(cancelled)).toStrictEqual([OPTIONS]);

        browser.create = created;
        yield* play.click(add);
        yield* play.expect(notice).toHaveText("Passkey 3 added");
      }),
    );

    it.effect("names a device that already has a passkey of the account", () =>
      Effect.gen(function* () {
        browser.create = failsWith("InvalidStateError");
        const play = yield* openAccount;
        yield* play.click(add);
        yield* play.expect(alert).toHaveText("This device already has a passkey for this account.");
        yield* play.expect(add).toBeDisabled(false);
      }),
    );
  });

  const known = apiRoutes({
    ...base,
    "POST /account/passkeys": refusal(409, "ConflictError", "This passkey already exists."),
  });
  layer(appTest(known), { buildPerTest: true })("with a passkey that the API knows", (it) => {
    it.effect("names the reason", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(add);
        yield* play.expect(alert).toHaveText("This passkey already exists.");
        yield* play.expect(add).toBeFocused();
      }),
    );
  });

  const left = apiRoutes(base);
  layer(appTest(left), { buildPerTest: true })("when the runner goes to another tab", (it) => {
    it.effect("closes the dialog of a new passkey, and adds nothing", () =>
      Effect.gen(function* () {
        const answer = yield* Deferred.make<unknown>();
        const services = yield* Effect.context<never>();
        browser.create = () => Effect.runPromiseWith(services)(Deferred.await(answer));
        const play = yield* openAccount;
        yield* play.click(add);
        expect(Arr.map(browser.signals, (signal) => signal?.aborted)).toStrictEqual([false]);
        yield* play.click(HtmlLocator.role("tab", { name: "General & Units" }));
        expect(Arr.map(browser.signals, (signal) => signal?.aborted)).toStrictEqual([true]);
        yield* Deferred.succeed(answer, new FakeCredential(new FakeAttestation()));
        yield* TestHost.settle;
        expect(callsOf(left)).toStrictEqual([OPTIONS]);
      }),
    );
  });

  const renamed = apiRoutes({
    ...base,
    "GET /account/passkeys": [listOf(laptop, key), listOf(laptop, { ...key, label: "Home key" })],
    "PATCH /account/passkeys/passkey_key": ok({
      version: 1,
      passkey: { ...key, label: "Home key" },
    }),
  });
  layer(appTest(renamed), { buildPerTest: true })("with a new name", (it) => {
    it.effect("saves it, and gives the focus back", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(button("Rename Security key"));
        yield* play.expect(label).toBeFocused();
        expect(HtmlLocator.value(play.root.get(label))).toBe("Security key");
        yield* play.type(label, " Home key ");
        yield* play.click(button("Save label"));
        expect(callsOf(renamed)).toStrictEqual(["PATCH /account/passkeys/passkey_key"]);
        expect(yield* lastBody(renamed, "PATCH")).toStrictEqual({ label: "Home key" });
        yield* play.expect(label).toBeAbsent();
        yield* play.expect(button("Rename Home key")).toBeFocused();
        expect(browser.opened).toStrictEqual([]);
      }),
    );

    it.effect("sends nothing after a cancel, for the same name and for an empty one", () =>
      Effect.gen(function* () {
        const before = callsOf(renamed).length;
        const play = yield* openAccount;
        yield* play.click(button("Rename MacBook Pro"));
        yield* play.click(button("Cancel"));
        yield* play.expect(label).toBeAbsent();
        yield* play.expect(button("Rename MacBook Pro")).toBeFocused();
        yield* play.click(button("Rename MacBook Pro"));
        yield* play.click(button("Save label"));
        yield* play.expect(label).toBeAbsent();
        yield* play.click(button("Rename MacBook Pro"));
        yield* play.type(label, " ");
        yield* play.click(button("Save label"));
        yield* play.expect(alert).toHaveText("Enter a label.");
        yield* play.expect(label).toBeFocused();
        expect(callsOf(renamed)).toHaveLength(before);
      }),
    );
  });

  const draft = apiRoutes(base);
  layer(appTest(draft), { buildPerTest: true })("with an open name", (it) => {
    it.effect("starts no other action until the save or the cancel", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(button("Rename Security key"));
        yield* play.type(label, "Home key");
        const others = [
          add,
          button("Rename MacBook Pro"),
          button("Remove MacBook Pro"),
          button("Remove Security key"),
        ];
        for (const other of others) {
          yield* play.expect(other).toBeDisabled();
        }
        expect(HtmlLocator.value(play.root.get(label))).toBe("Home key");
        yield* play.click(button("Cancel"));
        for (const other of others) {
          yield* play.expect(other).toBeDisabled(false);
        }
        yield* play.expect(button("Rename Security key")).toBeFocused();
      }),
    );
  });

  const slow = apiRoutes({ ...base, "PATCH /account/passkeys/passkey_key": pending });
  layer(appTest(slow), { buildPerTest: true })("during a save", (it) => {
    it.effect("takes no change of the name", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(button("Rename Security key"));
        yield* play.type(label, "Home key");
        yield* play.expect(label).toBeDisabled(false);
        yield* play.click(button("Save label"));
        yield* play.expect(button("Saving")).toBeDisabled();
        yield* play.expect(label).toBeDisabled();
        expect(HtmlLocator.value(play.root.get(label))).toBe("Home key");
      }),
    );
  });

  const gone = apiRoutes({
    ...base,
    "GET /account/passkeys": [listOf(laptop, key), listOf(laptop, phone)],
    "PATCH /account/passkeys/passkey_key": refusal(404, "NotFoundError", "Passkey not found."),
  });
  layer(appTest(gone), { buildPerTest: true })("with a removal of the open name", (it) => {
    it.effect("offers the actions of the other passkeys again", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(button("Rename Security key"));
        yield* play.type(label, "Home key");
        yield* play.click(button("Save label"));
        yield* play.expect(label).toBeAbsent();
        yield* play.expect(alert).toExist();
        yield* play.expect(add).toBeDisabled(false);
        yield* play.expect(button("Rename MacBook Pro")).toBeDisabled(false);
        yield* play.expect(button("Remove Passkey 3")).toBeDisabled(false);
      }),
    );
  });

  const down = apiRoutes({
    ...base,
    "PATCH /account/passkeys/passkey_key": refusal(500, "InternalError", "Failed."),
  });
  layer(appTest(down), { buildPerTest: true })("with a failed save", (it) => {
    it.effect("keeps the typed name", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(button("Rename Security key"));
        yield* play.type(label, "Home key");
        yield* play.click(button("Save label"));
        yield* play.expect(alert).toHaveText("Leveret does not answer.");
        expect(HtmlLocator.value(play.root.get(label))).toBe("Home key");
        yield* play.expect(label).toBeDisabled(false);
        yield* play.expect(label).toBeFocused();
        yield* play.expect(button("Save label")).toBeDisabled(false);
      }),
    );
  });

  const REMOVE = "DELETE /account/passkeys/passkey_key";
  const removed = ok({ version: 1, removedPasskeyId: key.id });

  const removal = apiRoutes({
    ...base,
    "GET /account/passkeys": [listOf(laptop, key), listOf(laptop)],
    [REMOVE]: [required, removed],
  });
  layer(appTest(removal), { buildPerTest: true })("with a removal", (it) => {
    it.effect("asks the question, checks the passkey, and removes it", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(button("Remove Security key"));
        yield* play.expect(within(Locator.text("Remove Security key?"))).toExist();
        yield* play.expect(button("Keep")).toBeFocused();
        expect(callsOf(removal)).toStrictEqual([]);
        yield* play.click(button("Keep"));
        yield* play.expect(button("Remove Security key")).toBeFocused();

        yield* play.click(button("Remove Security key"));
        yield* play.click(button("Remove passkey"));
        expect(browser.opened).toStrictEqual(["check"]);
        expect(callsOf(removal)).toStrictEqual([REMOVE, ...CHECKED, REMOVE]);
        expect(play.root.all(rows)).toHaveLength(1);
        yield* play.expect(notice).toHaveText("Passkey removed");
        yield* play.expect(add).toBeFocused();
        yield* play.expect(button("Remove MacBook Pro")).toBeDisabled();
      }),
    );
  });

  const kept = apiRoutes({ ...base, [REMOVE]: required });
  layer(appTest(kept), { buildPerTest: true })("with a closed check", (it) => {
    it.effect("keeps the question of a removal", () =>
      Effect.gen(function* () {
        browser.check = failsWith("NotAllowedError");
        const play = yield* openAccount;
        yield* play.click(button("Remove Security key"));
        yield* play.click(button("Remove passkey"));
        yield* play.expect(notice).toHaveText("No passkey was confirmed.");
        yield* play.expect(button("Remove passkey")).toBeFocused();
        expect(play.root.all(rows)).toHaveLength(2);
        yield* play.expect(alert).toBeAbsent();
      }),
    );
  });

  const last = apiRoutes({
    ...base,
    "GET /account/passkeys": [listOf(laptop, key), listOf(key)],
    [REMOVE]: refusal(409, "ConflictError", "The last passkey of an account cannot be removed."),
  });
  layer(appTest(last), { buildPerTest: true })("with a removal on another device", (it) => {
    it.effect("tells that the last passkey stays, and reads the list again", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(button("Remove Security key"));
        yield* play.click(button("Remove passkey"));
        yield* play.expect(alert).toHaveText("The last passkey cannot be removed.");
        expect(play.root.all(rows)).toHaveLength(1);
        yield* play.expect(button("Remove Security key")).toBeDisabled();
        yield* play.expect(button("Remove passkey")).toBeAbsent();
      }),
    );
  });
});

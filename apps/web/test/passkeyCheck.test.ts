/** The passkey check before a sensitive action of the account tab. */
import { afterEach, beforeEach, describe, expect, layer, vi } from "@effect/vitest";
import type { McpToken } from "@leveret/contract/Mcp";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { FocusProbe } from "../src/app/focus.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, type ApiFake, posted, prepareRoutes, sampleDeletion } from "./apiFake.ts";

class FakeAssertion {
  readonly clientDataJSON = new ArrayBuffer(1);
  readonly authenticatorData = new ArrayBuffer(1);
  readonly signature = new ArrayBuffer(1);
  readonly userHandle = null;
}

class FakeCredential {
  readonly id = "AAEC";
  readonly rawId = new ArrayBuffer(3);
  readonly authenticatorAttachment = "platform";
  readonly response = new FakeAssertion();
}

/** The browser of the runner: what the passkey dialog does, and the downloads that started. */
const browser = {
  dialogs: 0,
  downloads: new Array<string>(),
  dialog: (): Promise<unknown> => Promise.resolve(new FakeCredential()),
  /** The abort signals of the dialogs. */
  signals: new Array<AbortSignal | undefined>(),
};

const cancelled = (): Promise<never> =>
  Promise.reject(new DOMException("Not allowed.", "NotAllowedError"));

const storage = new Map<string, string>();

const required = {
  status: 403,
  body: { _tag: "@leveret/contract/PasskeyCheckRequired", message: "Check the passkey." },
};
const ok = (body: unknown) => ({ status: 200, body });
const scheduled = { ...sampleDeletion, scheduledFor: "2026-12-31T08:00:00.000Z" };
const desk: McpToken = {
  id: "mcp_desk",
  label: "Desk",
  prefix: "lvr_mcp_0123",
  scopes: ["read_runs", "read_plan", "write_plan"],
  createdAt: Date.UTC(2026, 11, 20, 9),
  lastUsedAt: null,
  revokedAt: null,
};
const PLAINTEXT = "lvr_mcp_0123456789abcdef0123456789abcdef";

/** The API of a session whose last check is too old, until the passkey passes. */
const oldCheck: Parameters<typeof apiRoutes>[0] = {
  ...prepareRoutes,
  "GET /auth/passkey/check": [ok({ needed: true }), ok({ needed: false })],
  "POST /auth/passkey/check/options": ok({
    challengeId: "c1",
    options: { challenge: "AAEC", rpId: "localhost" },
  }),
  "POST /auth/passkey/check/verify": ok({ ok: true }),
  "GET /account/deletion": [ok(sampleDeletion), ok(scheduled)],
  "POST /account/deletion": [required, ok(scheduled)],
  "GET /account/mcp-tokens": ok({ version: 1, tokens: [], audit: [] }),
  "POST /account/mcp-tokens": [required, ok({ version: 1, token: desk, plaintext: PLAINTEXT })],
};

/** Reads the focus of the test host, which has no document. */
const testProbe = Layer.effect(
  FocusProbe,
  Effect.map(TestHtmlHost.TestHtmlHost, (host) =>
    Effect.sync(() => host.activeElement() === undefined),
  ),
);

/** The API of a session whose check stays too old. */
const unchecked: Parameters<typeof apiRoutes>[0] = {
  ...oldCheck,
  "GET /auth/passkey/check": ok({ needed: true }),
  "GET /account/deletion": ok(sampleDeletion),
  "POST /account/deletion": required,
  "POST /account/mcp-tokens": required,
};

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

const alert = Locator.inside(Locator.className("rr-set-account"), HtmlLocator.role("alert"));
const exportLink = HtmlLocator.role("link", { name: /^Export data/u });
const ask = HtmlLocator.role("button", { name: "Delete account" });
const question = HtmlLocator.role("group", { name: "Delete account" });
const schedule = HtmlLocator.role("button", { name: "Schedule deletion" });
const createToken = HtmlLocator.role("button", { name: "Create token" });
const accountTab = HtmlLocator.role("tab", { name: "Account" });
const unitsTab = HtmlLocator.role("tab", { name: "General & Units" });

/** The status line of each card with a sensitive action. */
const noticeOf = (card: string) =>
  Locator.inside(HtmlLocator.role("region", { name: card }), Locator.className("rr-set-notice"));

const NO_PASSKEY = "No passkey was confirmed.";

const EXPORT_HREF = "/api/account/export?page-user=user-1";

/** The paths of the writes, in order, without the read of the suggestion for today. */
const writesOf = (api: ApiFake): ReadonlyArray<string> =>
  Arr.filter(
    Arr.map(posted(api), ({ url }) => new URL(url).pathname),
    (path) => path !== "/workouts/today",
  );

const CHECKED = ["/auth/passkey/check/options", "/auth/passkey/check/verify"];

describe("the passkey check of the account tab", () => {
  beforeEach(() => {
    browser.dialogs = 0;
    browser.downloads = [];
    browser.signals = [];
    browser.dialog = () => Promise.resolve(new FakeCredential());
    storage.clear();
    vi.stubGlobal("PublicKeyCredential", FakeCredential);
    vi.stubGlobal("AuthenticatorAssertionResponse", FakeAssertion);
    vi.stubGlobal("navigator", {
      credentials: {
        get: ({ signal }: CredentialRequestOptions) => {
          browser.dialogs += 1;
          browser.signals.push(signal);
          return browser.dialog();
        },
      },
    });
    vi.stubGlobal("document", {
      createElement: () => {
        const link = {
          href: "",
          download: "",
          click: () => {
            browser.downloads.push(`${link.download} ${link.href}`);
          },
        };
        return link;
      },
    });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const fresh = apiRoutes({ ...oldCheck, "GET /auth/passkey/check": ok({ needed: false }) });
  layer(appTest(fresh), { buildPerTest: true })("with a recent check", (it) => {
    it.effect("downloads at once", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(exportLink);
        expect(browser.downloads).toStrictEqual([`leveret-export.json ${EXPORT_HREF}`]);
        expect(browser.dialogs).toBe(0);
      }),
    );
  });

  const download = apiRoutes(oldCheck);
  layer(appTest(download), { buildPerTest: true })("with an old check", (it) => {
    it.effect("asks for the passkey, then starts the download by itself", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(HtmlLocator.role("link", { name: /Recordings 2 of 3/u }));
        expect(browser.dialogs).toBe(1);
        expect(browser.downloads).toStrictEqual([
          " /api/account/export/files?archive=1&page-user=user-1",
        ]);
        expect(writesOf(download)).toStrictEqual(CHECKED);
        // The proxy refuses a check from a page of another user.
        const checks = Arr.filter(download.requests, ({ url }) => Str.includes("/check")(url));
        expect(Arr.map(checks, ({ headers }) => headers["x-leveret-user"])).toStrictEqual([
          "user-1",
          "user-1",
          "user-1",
          "user-1",
        ]);
        yield* play.expect(alert).toBeAbsent();
      }),
    );
  });

  const deletion = apiRoutes(oldCheck);
  layer(appTest(deletion), { buildPerTest: true })("with an old check", (it) => {
    it.effect("asks for the passkey, then schedules the deletion by itself", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(ask);
        yield* play.click(schedule);
        yield* play.expect(Locator.text("Deletion scheduled for 31 Dec 2026")).toExist();
        expect(browser.dialogs).toBe(1);
        expect(writesOf(deletion)).toStrictEqual([
          "/account/deletion",
          ...CHECKED,
          "/account/deletion",
        ]);
        yield* play.expect(alert).toBeAbsent();
      }),
    );
  });

  const token = apiRoutes(oldCheck);
  layer(appTest(token), { buildPerTest: true })("with an old check", (it) => {
    it.effect("asks for the passkey, then creates the token with the same identifier", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.type(HtmlLocator.label("Token name"), "Desk");
        yield* play.click(HtmlLocator.role("switch", { name: "Write plan" }));
        yield* play.click(createToken);
        yield* play.expect(Locator.text(PLAINTEXT)).toExist();
        expect(browser.dialogs).toBe(1);
        const bodies = Arr.filter(posted(token), ({ url }) => Str.endsWith("/mcp-tokens")(url));
        expect(bodies).toHaveLength(2);
        expect(bodies[1]?.body).toBe(bodies[0]?.body);
      }),
    );
  });

  const closed = apiRoutes(unchecked);
  layer(appTest(closed), { buildPerTest: true })("with a closed passkey dialog", (it) => {
    it.effect("leaves the page as it was, and says that no passkey was confirmed", () =>
      Effect.gen(function* () {
        browser.dialog = cancelled;
        const play = yield* openAccount;
        yield* play.type(HtmlLocator.label("Token name"), "Desk");
        yield* play.click(HtmlLocator.role("switch", { name: "Write plan" }));
        yield* play.click(ask);

        yield* play.expect(noticeOf("Privacy & data")).toHaveText("");
        yield* play.click(exportLink);
        yield* play.expect(noticeOf("Privacy & data")).toHaveText(NO_PASSKEY);
        yield* play.click(schedule);
        yield* play.expect(noticeOf("Privacy & data")).toHaveText("");
        yield* play.expect(noticeOf("Delete account")).toHaveText(NO_PASSKEY);
        yield* play.expect(schedule).toBeFocused();
        yield* play.click(createToken);
        yield* play.expect(noticeOf("MCP server")).toHaveText(NO_PASSKEY);
        yield* play.expect(createToken).toBeFocused();
        expect(browser.dialogs).toBe(3);

        expect(browser.downloads).toStrictEqual([]);
        yield* play.expect(question).toExist();
        yield* play.expect(schedule).toExist();
        yield* play.expect(createToken).toExist();
        expect(HtmlLocator.value(play.root.get(HtmlLocator.label("Token name")))).toBe("Desk");
        yield* play
          .expect(HtmlLocator.role("switch", { name: "Write plan", checked: true }))
          .toExist();
        yield* play.expect(alert).toBeAbsent();
        expect(writesOf(closed)).not.toContain("/auth/passkey/check/verify");

        // The next click asks again.
        yield* play.click(exportLink);
        expect(browser.dialogs).toBe(4);
      }),
    );
  });

  const refused = apiRoutes({
    ...oldCheck,
    "GET /account/deletion": ok(sampleDeletion),
    "POST /auth/passkey/check/verify": {
      status: 400,
      body: {
        _tag: "@leveret/contract/BadRequestError",
        message: "The passkey was not accepted.",
      },
    },
  });
  layer(appTest(refused), { buildPerTest: true })("with a refused passkey", (it) => {
    it.effect("names the reason, and does not send the action again", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(ask);
        yield* play.click(schedule);
        yield* play.expect(alert).toHaveText("The passkey was not accepted.");
        yield* play.expect(question).toExist();
        expect(writesOf(refused)).toStrictEqual(["/account/deletion", ...CHECKED]);
      }),
    );
  });

  const limited = apiRoutes({
    ...oldCheck,
    "POST /auth/passkey/check/options": {
      status: 429,
      body: { _tag: "@leveret/contract/TooManyRequestsError", message: "Too many." },
    },
  });
  layer(appTest(limited), { buildPerTest: true })("after too many checks", (it) => {
    it.effect("names the reason, and opens no dialog", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(exportLink);
        yield* play
          .expect(alert)
          .toHaveText("Too many passkey checks. Try again later, or sign out and sign in again.");
        expect(browser.dialogs).toBe(0);
        expect(browser.downloads).toStrictEqual([]);
      }),
    );
  });

  const slow = apiRoutes(oldCheck);
  layer(appTest(slow), { buildPerTest: true })("with a runner who takes a minute", (it) => {
    it.effect("waits for the dialog longer than for an answer of the API", () =>
      Effect.gen(function* () {
        const confirmed = yield* Deferred.make<FakeCredential>();
        const services = yield* Effect.context<never>();
        browser.dialog = () => Effect.runPromiseWith(services)(Deferred.await(confirmed));
        const play = yield* openAccount;
        yield* play.click(exportLink);
        yield* play.click(exportLink);
        yield* TestClock.adjust("1 minute");
        yield* play.expect(alert).toBeAbsent();
        expect(browser.dialogs).toBe(1);
        yield* Deferred.succeed(confirmed, new FakeCredential());
        yield* TestHost.settle;
        expect(browser.downloads).toHaveLength(1);
      }),
    );
  });

  const changed = apiRoutes(oldCheck);
  layer(appTest(changed), { buildPerTest: true })("when the session changes", (it) => {
    it.effect("sends nothing more after the dialog", () =>
      Effect.gen(function* () {
        browser.dialog = () => {
          // Another tab signs in while the dialog is open.
          storage.set("leveret.session-marker", `${Date.UTC(2100, 0, 1)}.1`);
          return Promise.resolve(new FakeCredential());
        };
        const play = yield* openAccount;
        yield* play.click(ask);
        yield* play.click(schedule);
        yield* play.expect(alert).toHaveText("Signed out.");
        expect(writesOf(changed)).toStrictEqual(["/account/deletion", CHECKED[0]]);
      }),
    );
  });

  type Play = Effect.Success<typeof openAccount>;

  /** Each action: what the runner does before it, its control, and the write that needs the check. */
  const ACTIONS = [
    {
      name: "a deletion",
      card: "Delete account",
      path: "/account/deletion",
      prepare: (play: Play) => play.click(ask),
      control: schedule,
      done: Locator.text("Deletion scheduled for 31 Dec 2026"),
    },
    {
      name: "an export",
      card: "Privacy & data",
      path: null,
      prepare: () => Effect.void,
      control: exportLink,
      done: null,
    },
    {
      name: "a new token",
      card: "MCP server",
      path: "/account/mcp-tokens",
      prepare: (play: Play) => play.type(HtmlLocator.label("Token name"), "Desk"),
      control: createToken,
      done: Locator.text(PLAINTEXT),
    },
  ];

  for (const { name, card, path, prepare, control, done } of ACTIONS) {
    /** Starts the action, leaves with `leave` while the dialog is open, and then confirms the passkey. */
    const confirmTooLate = <E, R>(
      api: ApiFake,
      leave: (play: Play) => Effect.Effect<unknown, E, R>,
    ) =>
      Effect.gen(function* () {
        const confirmed = yield* Deferred.make<FakeCredential>();
        const services = yield* Effect.context<never>();
        browser.dialog = () => Effect.runPromiseWith(services)(Deferred.await(confirmed));
        const play = yield* openAccount;
        yield* prepare(play);
        yield* play.click(control);
        expect(Arr.map(browser.signals, (signal) => signal?.aborted)).toStrictEqual([false]);
        yield* leave(play);
        expect(Arr.map(browser.signals, (signal) => signal?.aborted)).toStrictEqual([true]);

        yield* Deferred.succeed(confirmed, new FakeCredential());
        yield* TestHost.settle;
        expect(browser.downloads).toStrictEqual([]);
        expect(writesOf(api)).toStrictEqual([
          ...(path === null ? [] : [path]),
          "/auth/passkey/check/options",
        ]);
        return play;
      });

    const tab = apiRoutes(unchecked);
    layer(appTest(tab), { buildPerTest: true })("when the runner goes to another tab", (it) => {
      it.effect(`closes the dialog of ${name}, and does not do the action`, () =>
        Effect.gen(function* () {
          const play = yield* confirmTooLate(tab, (page) => page.click(unitsTab));
          yield* play.click(accountTab);
          yield* play.expect(noticeOf(card)).toHaveText(NO_PASSKEY);
          // The controls work again.
          yield* play.click(control);
          expect(browser.dialogs).toBe(2);
        }),
      );
    });

    const page = apiRoutes(unchecked);
    layer(appTest(page), { buildPerTest: true })("when the runner goes to another page", (it) => {
      it.effect(`closes the dialog of ${name}, and does not do the action`, () =>
        confirmTooLate(page, (play) =>
          Effect.gen(function* () {
            const router = yield* Router.Router;
            yield* router.navigate(AppRoute.Fitness.href());
            if (path === "/account/mcp-tokens") {
              yield* play.click(HtmlLocator.role("button", { name: "Leave" }));
            }
            yield* TestHost.settle;
          }),
        ),
      );
    });

    const again = apiRoutes(oldCheck);
    layer(appTest(again), { buildPerTest: true })("after a tab that the runner left", (it) => {
      it.effect(`does ${name} with a new check`, () =>
        Effect.gen(function* () {
          const play = yield* openAccount;
          yield* play.click(unitsTab);
          yield* play.click(accountTab);
          yield* prepare(play);
          yield* play.click(control);
          expect(browser.dialogs).toBe(1);
          if (done === null) {
            expect(browser.downloads).toHaveLength(1);
          } else {
            yield* play.expect(done).toExist();
          }
        }),
      );
    });
  }

  const early = apiRoutes({
    ...unchecked,
    "POST /account/deletion": { ...required, delay: 1000 },
  });
  layer(appTest(early), { buildPerTest: true })(
    "when the runner leaves before the dialog",
    (it) => {
      it.effect("opens no dialog", () =>
        Effect.gen(function* () {
          const play = yield* openAccount;
          yield* play.click(ask);
          yield* play.click(schedule);
          yield* play.click(unitsTab);
          yield* TestClock.adjust("1 second");
          expect(browser.dialogs).toBe(0);
          expect(writesOf(early)).toStrictEqual(["/account/deletion"]);
        }),
      );
    },
  );

  const sent = apiRoutes({
    ...oldCheck,
    "POST /account/deletion": { ...ok(scheduled), delay: 1000 },
  });
  layer(appTest(sent), { buildPerTest: true })("with a recent check", (it) => {
    it.effect("shows the end of an action that was on its way when the runner left", () =>
      Effect.gen(function* () {
        const play = yield* openAccount;
        yield* play.click(ask);
        yield* play.click(schedule);
        yield* play.click(unitsTab);
        yield* TestClock.adjust("1 second");
        yield* play.click(accountTab);
        yield* play.expect(Locator.text("Deletion scheduled for 31 Dec 2026")).toExist();
        expect(browser.dialogs).toBe(0);
      }),
    );
  });
});

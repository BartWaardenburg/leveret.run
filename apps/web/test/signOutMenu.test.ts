import { describe, expect, layer } from "@effect/vitest";
import { narrowShellStyle } from "@leveret/ui/shellStyle";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestGlobalEvents } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, signedInRoutes } from "./apiFake.ts";

const api = apiRoutes({
  ...signedInRoutes,
  "/auth/logout": { status: 502, body: { message: "Bad gateway" } },
});

const services = Layer.mergeAll(
  Router.memory({ routes: AppRoute, url: "/" }),
  AtomRegistry.layer,
  api.layer,
  TestGlobalEvents.layer,
).pipe(Layer.provideMerge(TestHost.layer()));

describe("a failed sign-out in the open menu", () => {
  layer(services, { buildPerTest: true })((it) => {
    it.effect("shows its alert in the menu, and Escape closes the menu", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const button = HtmlLocator.role("button", { name: "Menu" });
        const menu = Locator.className("rr-rail-menu");
        const alert = Locator.inside(menu, HtmlLocator.role("alert"));
        yield* play.click(button);
        yield* play.click(HtmlLocator.role("button", { name: "Sign out" }));
        yield* play.expect(alert).toHaveText(/^Sign out failed/u);
        yield* play.expect(menu).toHaveAttribute("data-open", "true");
        yield* TestGlobalEvents.fire("document", "keydown", { key: "Escape" });
        yield* play.expect(button).toHaveAttribute("aria-expanded", "false");
        expect(play.root.get(menu).attrs?.["data-open"]).toBeUndefined();
        // Only the open state shows the menu. A rule for the alert would keep it over the page.
        expect(narrowShellStyle).not.toMatch(/\.rr-rail-menu[^{]*:has\(/u);
      }),
    );
  });
});

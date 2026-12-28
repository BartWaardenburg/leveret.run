import { layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, TestGlobalEvents } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { AppShell } from "../src/components/AppShell.ts";

/** A page that fills the content slot of the shell, as an application page does. */
const ShellPage = Html.component({
  name: "ShellPage",
  props: Schema.Struct({ current: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    AppShell(h, {
      props: {
        current: h.props.current,
        links: [
          { href: "/runs", label: "Runs", icon: "runs" },
          { href: "/workouts", label: "Workouts", icon: "fitness" },
          { href: "/routes", label: "Routes", icon: "routes" },
        ],
        footLinks: [{ href: "/settings", label: "Settings", icon: "watch" }],
      },
      slots: { content: h.a.attr("href", "/runs/1").children("Tempo") },
    }),
});

const services = TestGlobalEvents.layer.pipe(Layer.provideMerge(TestHost.layer()));

layer(services, { buildPerTest: true })("the menu of the shell", (it) => {
  it.effect("AppShell opens its menu from the button, and Escape or a link closes it", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ShellPage, { current: "/runs" });
      const button = HtmlLocator.role("button", { name: "Menu" });
      yield* play.expect(button).toHaveAttribute("aria-expanded", "false");
      yield* play.click(button);
      yield* play.expect(button).toHaveAttribute("aria-expanded", "true");
      yield* TestGlobalEvents.fire("document", "keydown", { key: "Escape" });
      yield* play.expect(button).toHaveAttribute("aria-expanded", "false");
      yield* play.expect(button).toBeFocused();
      yield* play.click(button);
      yield* play.click(HtmlLocator.role("link", { name: "Routes" }));
      yield* play.expect(button).toHaveAttribute("aria-expanded", "false");
    }),
  );

  it.effect("closes its menu when the focus goes to the page behind it, and not within it", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ShellPage, { current: "/runs" });
      const button = HtmlLocator.role("button", { name: "Menu" });
      yield* play.click(button);
      yield* play.focus(HtmlLocator.role("link", { name: "Settings" }));
      yield* play.expect(button).toHaveAttribute("aria-expanded", "true");
      yield* play.focus(HtmlLocator.role("link", { name: "Tempo" }));
      yield* play.expect(button).toHaveAttribute("aria-expanded", "false");
    }),
  );
});

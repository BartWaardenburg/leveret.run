// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { isFocusLost } from "../src/app/focus.ts";
import { headingFocus } from "../src/app/pageFocus.ts";

/** Lets the mutation observer of the page run. */
const observed = Effect.sleep("5 millis");

const pageArea = (html: string): HTMLElement => {
  const area = document.createElement("div");
  area.innerHTML = html;
  document.body.replaceChildren(area);
  return area;
};

const focusedText = (): string | null =>
  document.activeElement === document.body ? null : (document.activeElement?.textContent ?? null);

describe("the focus after a navigation", () => {
  afterEach(() => document.body.replaceChildren());

  it.effect("goes to the heading of the page that shows", () =>
    Effect.sync(() => {
      const area = pageArea("<div hidden><h1>Plan</h1></div><div><h1>Runs</h1></div>");
      const focus = headingFocus(area);
      expect(focusedText()).toBeNull();
      focus.move();
      expect(focusedText()).toBe("Runs");
      focus.stop();
    }),
  );

  it.live("follows a heading that the page replaces when its data arrives", () =>
    Effect.gen(function* () {
      const area = pageArea("<h1>Run</h1>");
      const focus = headingFocus(area);
      focus.move();
      area.innerHTML = "<header><h1>Morning run</h1></header>";
      yield* observed;
      expect(focusedText()).toBe("Morning run");
      focus.stop();
    }),
  );

  it.live("stays where the runner put it", () =>
    Effect.gen(function* () {
      const area = pageArea("<h1>Run</h1><button>Edit run</button>");
      const focus = headingFocus(area);
      focus.move();
      area.querySelector("button")?.focus();
      area.querySelector("h1")?.replaceWith(document.createElement("h1"));
      yield* observed;
      expect(focusedText()).toBe("Edit run");
      focus.stop();
    }),
  );

  it.effect(
    "stays on a control outside the page after a navigation that the runner did not start",
    () =>
      Effect.sync(() => {
        const area = pageArea("<h1>Runs</h1>");
        const rail = document.createElement("a");
        rail.textContent = "Fitness";
        rail.href = "/fitness";
        document.body.replaceChildren(area, rail);
        const focus = headingFocus(area);
        rail.focus();
        focus.move();
        expect(focusedText()).toBe("Fitness");

        rail.href = location.pathname;
        focus.move();
        expect(focusedText()).toBe("Runs");
        focus.stop();
      }),
  );
});

describe("a lost focus", () => {
  afterEach(() => document.body.replaceChildren());

  it.effect("is on the body, or on a control that is disabled or hidden", () =>
    Effect.sync(() => {
      const area = pageArea("<div><button>Save</button></div>");
      const button = area.querySelector("button");
      expect(isFocusLost(document)).toBe(true);
      button?.focus();
      expect(isFocusLost(document)).toBe(false);
      button?.setAttribute("disabled", "");
      expect(isFocusLost(document)).toBe(true);
      button?.removeAttribute("disabled");
      button?.focus();
      area.setAttribute("hidden", "");
      expect(isFocusLost(document)).toBe(true);
    }),
  );
});

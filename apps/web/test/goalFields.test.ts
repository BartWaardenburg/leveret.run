/** The notes of the goal form: why a field keeps Save goal off. */
import { describe, expect, it, layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { goalClockProblem } from "../src/app/plan.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, prepareRoutes } from "./apiFake.ts";

const services = Layer.mergeAll(
  Router.memory({ routes: AppRoute, url: "/plan/race" }),
  AtomRegistry.layer,
  apiRoutes(prepareRoutes).layer,
  Layer.succeed(DeviceTimeZone, "UTC"),
).pipe(Layer.provideMerge(TestHost.layer()));

/** The identifier of the note of each field. */
const NOTES = {
  "Distance km": "goal-length-note",
  "Race date": "goal-date-note",
  "Target time": "goal-time-note",
} as const;

const button = (name: string) => HtmlLocator.role("button", { name });
const save = button("Save goal");

layer(services)("the goal form", (it) => {
  it.effect("names the field that keeps Save goal off", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      /** The text that a field names as its description. */
      const noteOf = (label: keyof typeof NOTES, text: string, isWrong: boolean) =>
        Effect.gen(function* () {
          const field = HtmlLocator.label(label);
          const id = NOTES[label];
          yield* play.expect(field).toHaveAttribute("aria-describedby", id);
          yield* play.expect(Locator.attr("id", id)).toHaveText(text);
          const invalid = play.root.all(Locator.and(field, Locator.attr("aria-invalid", "true")));
          expect(invalid).toHaveLength(isWrong ? 1 : 0);
        });
      yield* play.click(button("Add goal"));
      yield* play.click(button("Other"));
      yield* play.expect(save).toHaveAttribute("disabled", "");
      yield* noteOf("Distance km", "Enter a distance", false);
      yield* noteOf("Race date", "Enter a date", false);
      yield* noteOf("Target time", "Enter a time", false);
      yield* play.type(HtmlLocator.label("Distance km"), "0");
      yield* noteOf("Distance km", "Use a number above 0, like 5.5", true);
      yield* play.type(HtmlLocator.label("Distance km"), "5,5");
      yield* noteOf("Distance km", "", false);
      yield* play.change(HtmlLocator.label("Race date"), "2027-03-07");
      yield* play.type(HtmlLocator.label("Target time"), "25");
      yield* noteOf("Target time", "Use h:mm:ss", true);
      yield* play.type(HtmlLocator.label("Target time"), "0:25:00");
      yield* noteOf("Target time", "4:33 /km", false);
      yield* play.expect(button("Save goal")).toExist();
      const off = play.root.all(Locator.and(save, Locator.attr("disabled", "")));
      expect(off).toHaveLength(0);
    }),
  );
});

describe("the problem of a goal time", () => {
  for (const [text, metres, problem] of [
    ["22:00", 5000, null],
    ["9:00", 5000, "Use 10:00 or more"],
    ["1:29", 21_097.5, "Use h:mm:ss"],
    ["0:05:00", 21_097.5, "Use 10:00 or more"],
    ["1:29:00", 21_097.5, null],
    ["soon", 5000, "Use h:mm:ss"],
    ["soon", null, "Use h:mm:ss"],
    ["22:00", null, null],
  ] as const) {
    it(`is ${problem ?? "nothing"} for ${text} over ${metres === null ? "an unknown distance" : `${metres} m`}`, () => {
      expect(goalClockProblem(text, metres)).toBe(problem);
    });
  }
});

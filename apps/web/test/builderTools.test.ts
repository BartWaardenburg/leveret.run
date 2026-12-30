/** The tools over the map of the route builder: the toolbar and the grade switch. */
import { describe } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { builderTest, button, clickMap, EDIT, NEW, passWait } from "./builderPage.ts";
import { A, B } from "./routeFake.ts";

const grade = HtmlLocator.role("switch", { name: "Grade" });
const gradeOn = HtmlLocator.role("switch", { name: "Grade", checked: true });
const legend = HtmlLocator.role("img", { name: "Grade colours from -5 to 5%" });

describe("the toolbar", () => {
  builderTest("has the history, the shape and Clear", NEW, ({ play }) =>
    play
      .expect(HtmlLocator.role("toolbar", { name: "Map tools" }))
      .toHaveText("UndoRedoOut and backReverseClear"),
  );
});

describe("the grade switch", () => {
  builderTest("shows the legend only while it is on", EDIT, ({ play }) =>
    Effect.gen(function* () {
      yield* play.expect(legend).toBeAbsent();
      yield* play.change(grade, { checked: true });
      yield* play.expect(legend).toExist();
      yield* play.change(grade, { checked: false });
      yield* play.expect(legend).toBeAbsent();
    }),
  );

  builderTest("stays on after a change of the route", EDIT, ({ play }) =>
    Effect.gen(function* () {
      yield* play.change(grade, { checked: true });
      yield* play.click(button("Reverse"));
      yield* passWait;
      yield* play.expect(gradeOn).toExist();
    }),
  );

  builderTest("is off and disabled without a route and on a synthetic profile", NEW, (page) =>
    Effect.gen(function* () {
      const { play, router } = page;
      yield* play.expect(grade).toBeDisabled();
      yield* clickMap(play, A);
      yield* clickMap(play, B);
      yield* passWait;
      yield* play.change(grade, { checked: true });
      yield* play.expect(gradeOn).toExist();
      router.state = "down";
      yield* play.click(button("Reverse"));
      yield* passWait;
      yield* play.expect(Locator.text("Elevation profile, synthetic")).toExist();
      yield* play.expect(grade).toBeDisabled();
      yield* play.expect(gradeOn).toBeAbsent();
      yield* play.expect(legend).toBeAbsent();
    }),
  );
});

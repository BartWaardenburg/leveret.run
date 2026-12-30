/** The tools over the map of the route builder: the toolbar and the grade switch. */
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { builderTest, button, clickMap, EDIT, NEW, passWait } from "./builderPage.ts";
import { builderStyle } from "../src/app/pages/prepare/builderStyle.ts";
import { A, B, drawnRoute } from "./routeFake.ts";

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

/** The number of the last fit of a route outside the live map. */
const fitNumber = Effect.gen(function* () {
  const test = yield* TestHost.TestHost;
  const args = Arr.findLast(test.host.mounts(), ({ mount }) => mount.name === "LeveretMap").pipe(
    Option.map(({ mount }) => mount.args),
  );
  return yield* Schema.decodeUnknownEffect(Schema.Struct({ fitOutsideSeq: Schema.Int }))(
    Option.getOrNull(args),
  );
}).pipe(Effect.map(({ fitOutsideSeq }) => fitOutsideSeq));

describe("the fit after Reverse", () => {
  builderTest("waits for the new line", EDIT, ({ play }) =>
    Effect.gen(function* () {
      yield* play.click(button("Reverse"));
      yield* TestHost.settle;
      expect(yield* fitNumber).toBe(0);
      yield* passWait;
      expect(yield* fitNumber).toBe(1);
      // The second reverse gives the saved draft, which needs no answer.
      yield* play.click(button("Reverse"));
      yield* TestHost.settle;
      expect(yield* fitNumber).toBe(2);
    }),
  );

  builderTest("waits for the answer of a retry", EDIT, ({ play, router }) =>
    Effect.gen(function* () {
      router.state = "fails";
      yield* play.click(button("Reverse"));
      yield* passWait;
      expect(yield* fitNumber).toBe(0);
      router.state = "works";
      yield* play.click(button("Retry"));
      yield* passWait;
      expect(yield* fitNumber).toBe(1);
    }),
  );
});

describe("the style of the tools", () => {
  it("gives a pressed button a light focus ring on its dark ground", () => {
    expect(builderStyle).toMatch(
      /button\[aria-pressed="true"\]:focus-visible \{ outline-color: var\(--color-paper\)/u,
    );
  });

  it("keeps the grade panel inside a narrow map", () => {
    expect(builderStyle).toMatch(/\.rr-builder-grade \{[^}]*max-width: calc\(100% - 16px\)/u);
    expect(builderStyle).toMatch(/\.rr-builder-grade-legend i \{ flex: 0 1 auto; width: 22px/u);
  });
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

  builderTest(
    "is disabled for a route that is too short for a grade",
    EDIT,
    ({ play }) => play.expect(grade).toBeDisabled(),
    [{ ...drawnRoute, elevation: { source: "terrain", distanceM: [0, 20], elevationM: [2, 4] } }],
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

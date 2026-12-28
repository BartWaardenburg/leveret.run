import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as RegExpEscape from "effect/RegExp";
import * as Str from "effect/String";
import { NARROW_BREAKPOINT, reedRhythmStyle } from "../src/styles.ts";

/** The declarations of every rule of the style sheet with exactly `selector`. */
const rulesOf = (sheet: string, selector: string): ReadonlyArray<string> =>
  Arr.map(
    Arr.fromIterable(
      Str.matchAll(new RegExp(`(?:^|\\n)\\s*${RegExpEscape.escape(selector)} \\{([^}]*)\\}`, "gu"))(
        sheet,
      ),
    ),
    (match) => match[1] ?? "",
  );

/** The body of the first narrow-screen media block of the style sheet. */
const narrowBlock = (): string => {
  const opening = `@media (max-width: ${NARROW_BREAKPOINT}px) {`;
  const start = Option.getOrElse(Str.indexOf(opening)(reedRhythmStyle), () => -1);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = Str.slice(start)(reedRhythmStyle);
  return Str.slice(
    0,
    Option.getOrElse(Str.indexOf("\n}\n")(rest), () => rest.length),
  )(rest);
};

describe("the layout of long names on a narrow screen", () => {
  it("wraps a long route name inside its card", () => {
    expect(Arr.join(rulesOf(reedRhythmStyle, ".rr-prep-route-title h2"), ";")).toContain(
      "overflow-wrap: anywhere",
    );
  });

  it("lets the last import line shrink and cut a long file name", () => {
    const rules = Arr.join(rulesOf(reedRhythmStyle, ".rr-prep-drop-last"), ";");
    expect(rules).toContain("min-width: 0");
    expect(Arr.join(rulesOf(reedRhythmStyle, ".rr-prep-drop-last b"), ";")).toContain(
      "text-overflow: ellipsis",
    );
  });

  it("keeps the hidden name of the mark inside the bar on a narrow screen", () => {
    const tip = Arr.join(rulesOf(narrowBlock(), ".rr-brand .rr-rail-tip"), ";");
    expect(tip).toContain("left: 0");
    expect(tip).toContain("top: 0");
  });
});

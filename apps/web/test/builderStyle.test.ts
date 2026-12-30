import { describe, expect, it } from "@effect/vitest";
import * as Str from "effect/String";
import { builderStyle } from "../src/app/pages/prepare/builderStyle.ts";

/** The number that `pattern` finds in the page rules of the builder. */
const pixels = (pattern: RegExp): number => Number(pattern.exec(builderStyle)?.[1]);

describe("the place search on a low map", () => {
  it("ends above the grade switch of a narrow page", () => {
    const top = pixels(/\.rr-place-search \{[^}]* top: (\d+)px/u);
    const cleared = pixels(
      /\.rr-place-search \{[^}]* max-height: max\(\d+px, calc\(100% - (\d+)px/u,
    );
    const gradeBottom = pixels(/@container[^{]*\{[^@]*\.rr-builder-grade \{ bottom: (\d+)px/u);
    const gradeHeight = pixels(/@media[^{]*\{[^@]*\.rr-builder-grade \{[^}]* height: (\d+)px/u);
    expect(cleared - top).toBeGreaterThan(gradeBottom + gradeHeight);
    expect(
      Str.includes(".rr-place-list { flex: 0 1 auto; min-height: 0; overflow-y: auto")(
        builderStyle,
      ),
    ).toBe(true);
  });
});

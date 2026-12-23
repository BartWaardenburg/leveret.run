/** The width rules of the week calendar. A browser alone can lay the cards out, so this checks the rules. */
import { describe, expect, it } from "@effect/vitest";
import { weekStyle } from "../src/app/pages/plan/weekStyle.ts";

describe("seven days on a narrow screen", () => {
  it("measures the days, not the card with the totals beside them", () => {
    expect(weekStyle).toMatch(/\.rr-cal-rows \{[^}]*container-type: inline-size;/u);
  });

  it("uses less space around the km and the load, so both stay inside the card", () => {
    const compact =
      /@container \(max-width: 76em\) and \(min-width: 66\.01em\) \{([\s\S]*?)\n\}/u.exec(
        weekStyle,
      )?.[1];
    expect(compact).toContain(".rr-cal-day { padding: 10px 6px; }");
    expect(compact).toContain(".rr-cal-volume :is(th, td) { padding-left: 4px; }");
  });
});

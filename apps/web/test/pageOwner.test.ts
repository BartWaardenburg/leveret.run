/** The owner of the pages while a check of the session runs. */
import { describe, expect, it } from "@effect/vitest";
import { afterAnswer, afterReturn, PageOwner } from "../src/app/pageOwner.ts";
import { AppRoute } from "../src/app/routes.ts";

describe("a check of the session", () => {
  const plan = AppRoute.Plan();
  const open = PageOwner.Open({ userId: "user-1", marker: "1.a", refused: [], kept: [] });
  const checking = afterReturn(open, "2.b", plan);

  it.each(["2.b", "3.c"])("ends at an answer for its own marker or a later one (%s)", (marker) => {
    const owner = afterAnswer(checking, { userId: "user-1", marker }, plan);
    expect(owner).toMatchObject({ _tag: "Open", userId: "user-1", marker });
  });

  it.each(["1.a", "2.c", null])("goes on at an answer for another marker (%s)", (marker) => {
    expect(checking._tag).toBe("Checking");
    expect(afterAnswer(checking, { userId: "user-1", marker }, plan)).toBe(checking);
  });
});

/** The owner of the pages while a check of the session runs. */
import { describe, expect, it } from "@effect/vitest";
import { afterAnswer, afterReturn, PageOwner } from "../src/app/pageOwner.ts";
import { AppRoute } from "../src/app/routes.ts";

describe("a check of the session", () => {
  const plan = AppRoute.Plan();
  const open = PageOwner.Open({ userId: "user-1", marker: "400.a", refused: [], kept: [] });

  it.each([
    ["its own marker", "500.b"],
    ["a later marker that the page did not hear", "600.c"],
    ["a marker of a clock that went back", "300.c"],
  ])("ends at an answer for the marker that the browser has now: %s", (_, now) => {
    const checking = afterReturn(open, "500.b", plan);
    const owner = afterAnswer(checking, { userId: "user-1", marker: now, now }, plan);
    expect(owner).toMatchObject({ _tag: "Open", userId: "user-1", marker: now });
  });

  it.each([
    ["the session changed", "500.b", "500.b"],
    ["the session changed two times", "500.b", "600.c"],
    ["the browser lost its storage", "0.77", "0.77"],
    ["the storage is full", "?", "?"],
    ["the clock went back", "300.b", "300.b"],
  ])("goes on at the answer from before: %s", (_, marker, now) => {
    const checking = afterReturn(open, marker, plan);
    expect(checking._tag).toBe("Checking");
    expect(afterAnswer(checking, { userId: "user-1", marker: "400.a", now }, plan)).toBe(checking);
  });

  it("goes on at an answer for its own marker when the session changed again", () => {
    const checking = afterReturn(open, "500.b", plan);
    const seen = { userId: "user-1", marker: "500.b", now: "600.c" };
    expect(afterAnswer(checking, seen, plan)).toBe(checking);
  });

  it("keeps an ended session closed at an answer from before its end", () => {
    const ended = afterAnswer(open, { userId: null, marker: "500.b", now: "500.b" }, plan);
    const seen = { userId: "user-1", marker: "400.a", now: "500.b" };
    expect(ended).toMatchObject({ _tag: "Ended", userId: "user-1" });
    expect(afterAnswer(ended, seen, plan)).toBe(ended);
    expect(afterAnswer(ended, { ...seen, marker: "500.b" }, plan)._tag).toBe("Open");
  });

  it("goes on at the answer of the server render", () => {
    const checking = afterReturn(open, "500.b", plan);
    const seen = { userId: "user-1", marker: null, now: "500.b" };
    expect(afterAnswer(checking, seen, plan)).toBe(checking);
  });
});

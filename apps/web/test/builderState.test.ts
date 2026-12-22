import { describe, expect, it } from "@effect/vitest";
import { haversineM } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import {
  addWaypoint,
  answered,
  type BuilderState,
  clear,
  clickWaypoint,
  HISTORY_LIMIT,
  initialBuilder,
  insertWaypoint,
  moveWaypoint,
  nudgeWaypoint,
  redo,
  removeWaypoint,
  reorderWaypoint,
  requestWaypoints,
  reverse,
  RouteRequest,
  selectWaypoint,
  setPreference,
  setSnap,
  toggleOutAndBack,
  undo,
} from "../src/app/pages/prepare/builderState.ts";

const A = { lat: 52.36, lon: 4.88 };
const B = { lat: 52.37, lon: 4.88 };
const C = { lat: 52.37, lon: 4.9 };
const D = { lat: 52.36, lon: 4.9 };

/** A builder with the waypoints in order. */
const withPoints = (points: ReadonlyArray<{ lat: number; lon: number }>): BuilderState =>
  Arr.reduce(points, initialBuilder, (state, point) => addWaypoint(state, point));

/** The positions of the waypoints of a builder. */
const positions = (state: BuilderState): ReadonlyArray<{ lat: number; lon: number }> =>
  Arr.map(state.draft.waypoints, ({ lat, lon }) => ({ lat, lon }));

/** The ids of the waypoints of a builder. */
const ids = (state: BuilderState): ReadonlyArray<string> =>
  Arr.map(state.draft.waypoints, (waypoint) => waypoint.id);

describe("the route builder state", () => {
  it("adds waypoints at the end with new ids and selects the last one", () => {
    const state = withPoints([A, B]);
    expect(positions(state)).toStrictEqual([A, B]);
    expect(ids(state)).toStrictEqual(["w1", "w2"]);
    expect(state.selectedId).toBe("w2");
    expect(state.past).toHaveLength(2);
  });

  it("inserts a waypoint after an index", () => {
    const state = insertWaypoint(withPoints([A, C]), 0, B);
    expect(positions(state)).toStrictEqual([A, B, C]);
    expect(state.selectedId).toBe("w3");
  });

  it("moves, nudges and removes a waypoint", () => {
    const moved = moveWaypoint(withPoints([A, B]), "w1", D);
    expect(positions(moved)).toStrictEqual([D, B]);
    const nudged = nudgeWaypoint(moved, "w2", 0, 100);
    expect(haversineM(B, nudged.draft.waypoints[1] ?? B)).toBeCloseTo(100, 0);
    const removed = removeWaypoint(nudged, "w2");
    expect(ids(removed)).toStrictEqual(["w1"]);
    expect(removed.selectedId).toBeNull();
    expect(moveWaypoint(removed, "w9", A)).toBe(removed);
    expect(removeWaypoint(removed, "w9")).toBe(removed);
  });

  it("reorders, reverses and clears the waypoints", () => {
    const state = withPoints([A, B, C]);
    expect(ids(reorderWaypoint(state, "w3", 0))).toStrictEqual(["w3", "w1", "w2"]);
    expect(ids(reorderWaypoint(state, "w1", 1))).toStrictEqual(["w2", "w1", "w3"]);
    expect(reorderWaypoint(state, "w1", -1)).toBe(state);
    expect(ids(reverse(state))).toStrictEqual(["w3", "w2", "w1"]);
    const cleared = clear(state);
    expect(cleared.draft.waypoints).toStrictEqual([]);
    expect(cleared.selectedId).toBeNull();
    expect(clear(cleared)).toBe(cleared);
  });

  it("changes the options as history entries and ignores a change to the same value", () => {
    const state = withPoints([A, B]);
    const off = setSnap(state, false);
    expect(off.draft.snapToPaths).toBe(false);
    expect(setSnap(off, false)).toBe(off);
    const trail = setPreference(off, "trail");
    expect(trail.draft.preference).toBe("trail");
    expect(setPreference(trail, "trail")).toBe(trail);
    const back = toggleOutAndBack(trail);
    expect(back.draft.outAndBack).toBe(true);
    expect(back.past).toHaveLength(state.past.length + 3);
  });

  it("asks the way back to the start for an out-and-back route", () => {
    const state = toggleOutAndBack(withPoints([A, B, C]));
    expect(requestWaypoints(state.draft)).toStrictEqual([A, B, C, B, A]);
    expect(requestWaypoints(withPoints([A, B, C]).draft)).toStrictEqual([A, B, C]);
    expect(requestWaypoints(toggleOutAndBack(withPoints([A])).draft)).toStrictEqual([A]);
  });

  it("undoes and redoes through a mixed sequence, and a new change empties redo", () => {
    const three = withPoints([A, B, C]);
    const reversed = reverse(three);
    const removed = removeWaypoint(reversed, "w2");
    const once = undo(removed);
    expect(once.draft).toStrictEqual(reversed.draft);
    const twice = undo(once);
    expect(twice.draft).toStrictEqual(three.draft);
    expect(redo(twice).draft).toStrictEqual(reversed.draft);
    expect(redo(redo(twice)).draft).toStrictEqual(removed.draft);
    expect(redo(redo(redo(twice)))).toStrictEqual(redo(redo(twice)));
    const branched = addWaypoint(twice, D);
    expect(branched.future).toStrictEqual([]);
    expect(redo(branched)).toBe(branched);
    expect(undo(initialBuilder)).toBe(initialBuilder);
  });

  it("keeps at most 100 drafts for undo", () => {
    const many = Arr.reduce(Arr.range(1, 120), withPoints([A, B]), (state) => reverse(state));
    expect(many.past).toHaveLength(HISTORY_LIMIT);
    const undone = Arr.reduce(Arr.range(1, 150), many, (state) => undo(state));
    expect(undone.past).toStrictEqual([]);
    expect(undone.future).toHaveLength(HISTORY_LIMIT);
  });

  it("keeps a selection only for a waypoint of the draft", () => {
    const state = withPoints([A, B]);
    expect(selectWaypoint(state, "w1").selectedId).toBe("w1");
    expect(selectWaypoint(state, "w7").selectedId).toBeNull();
    expect(selectWaypoint(state, "w1").past).toBe(state.past);
    expect(undo(state).selectedId).toBeNull();
  });

  it("refuses a waypoint over the limit of the API", () => {
    const full = withPoints(
      Arr.map(Arr.range(1, 50), (index) => ({ lat: 52 + index / 1000, lon: 5 })),
    );
    expect(full.draft.waypoints).toHaveLength(50);
    expect(addWaypoint(full, A)).toBe(full);
    expect(toggleOutAndBack(full)).toBe(full);
  });

  it("inserts a click near a leg in that leg and adds another click at the end", () => {
    const state = withPoints([A, B, C]);
    const line = [A, B, C];
    const nearFirstLeg = { lat: 52.365, lon: 4.8801 };
    expect(ids(clickWaypoint(state, nearFirstLeg, line, [1, 2]))).toStrictEqual([
      "w1",
      "w4",
      "w2",
      "w3",
    ]);
    expect(ids(clickWaypoint(state, D, line, [1, 2]))).toStrictEqual(["w1", "w2", "w3", "w4"]);
    expect(ids(clickWaypoint(initialBuilder, A, [], []))).toStrictEqual(["w1"]);
  });

  it("drops an answer of an older request", () => {
    const pending = RouteRequest.Pending({ seq: 4 });
    const failed = RouteRequest.Failed({ reason: "The API does not answer." });
    expect(answered(pending, 3, failed)).toBe(pending);
    expect(answered(pending, 4, failed)).toBe(failed);
    expect(answered(RouteRequest.Idle(), 4, failed)._tag).toBe("Idle");
  });
});

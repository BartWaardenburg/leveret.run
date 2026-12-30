import { describe, expect, it } from "@effect/vitest";
import { encodePolyline, type GeoPoint, haversineM, pathDistanceM } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import {
  addWaypoint,
  answered,
  type BuilderState,
  clear,
  clickWaypoint,
  type DrawnLine,
  HISTORY_LIMIT,
  initialBuilder,
  insertOnLine,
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
  waypointDistancesM,
} from "../src/app/pages/prepare/builderState.ts";
import { builderMapData } from "../src/app/pages/prepare/builderMap.ts";
import { GRADE_COLORS, gradeRuns } from "../src/app/pages/prepare/gradeBands.ts";
import { routedAnswer } from "./routeFake.ts";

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

  it("drops an answer of an older request", () => {
    const pending = RouteRequest.Pending({ seq: 4 });
    const failed = RouteRequest.Failed({ reason: "Leveret does not answer." });
    expect(answered(pending, 3, failed)).toBe(pending);
    expect(answered(pending, 4, failed)).toBe(failed);
    expect(answered(RouteRequest.Idle(), 4, failed)._tag).toBe("Idle");
  });
});

/** A point 11 m north and 7 m east of a place on the way from one point to another. */
const along = (from: GeoPoint, to: GeoPoint, share: number): GeoPoint => ({
  lat: from.lat + (to.lat - from.lat) * share + 0.0001,
  lon: from.lon + (to.lon - from.lon) * share + 0.0001,
});

/** The line of the router for the draft of a builder. Its legs are half longer than the straight ones. */
const lineOf = ({ draft }: BuilderState): DrawnLine => ({
  draft,
  route: routedAnswer(requestWaypoints(draft)),
});

/** The answer of a router with one line for each leg. The last point of a leg is the first of the next one. */
const lineThrough = (...legs: ReadonlyArray<ReadonlyArray<GeoPoint>>): DrawnLine["route"] => {
  const ends = Arr.scan(legs, 0, (end, leg) => end + leg.length - 1);
  return {
    ...routedAnswer([A, B]),
    polyline: encodePolyline(Arr.flatMap(legs, (leg, index) => leg.slice(index === 0 ? 0 : 1))),
    legs: Arr.map(legs, (leg, index) => ({
      distanceM: pathDistanceM(leg),
      startIndex: ends[index] ?? 0,
      endIndex: ends[index + 1] ?? 0,
      snapped: true,
    })),
  };
};

describe("a click on the map", () => {
  const drawn = withPoints([A, B, C]);
  const shown = lineOf(drawn);

  it("goes in the leg that it hits, and else at the end", () => {
    const next = clickWaypoint(drawn, along(A, B, 0.4), shown);
    expect(ids(next)).toStrictEqual(["w1", "w4", "w2", "w3"]);
    const besideTheLine = { lat: 52.365, lon: 4.8805 };
    expect(ids(clickWaypoint(drawn, besideTheLine, shown))).toStrictEqual(["w1", "w2", "w3", "w4"]);
    expect(ids(clickWaypoint(initialBuilder, A, null))).toStrictEqual(["w1"]);
  });

  it("goes between the same two waypoints when it hits the way back", () => {
    const [besideTheEnd, besideTheStart] = [along(B, D, 0.4), along(A, D, 0.4)];
    const out = toggleOutAndBack(drawn);
    const thereAndBack = {
      draft: out.draft,
      route: lineThrough([A, B], [B, C], [C, besideTheEnd, B], [B, besideTheStart, A]),
    };
    const clicked = (state: BuilderState, point: GeoPoint) =>
      ids(clickWaypoint(state, point, thereAndBack));
    expect(clicked(out, besideTheEnd)).toStrictEqual(["w1", "w2", "w4", "w3"]);
    expect(clicked(out, besideTheStart)).toStrictEqual(["w1", "w4", "w2", "w3"]);
    expect(clicked(reverse(out), besideTheEnd)).toStrictEqual(["w3", "w4", "w2", "w1"]);
    expect(clicked(toggleOutAndBack(out), besideTheStart)).toStrictEqual(["w1", "w4", "w2", "w3"]);
  });

  it("goes in the leg that it hits when another leg has a shorter detour", () => {
    const nearTheNextLeg = along(B, C, 0.5);
    const winding = {
      draft: drawn.draft,
      route: lineThrough([A, nearTheNextLeg, B], [B, { lat: 52.375, lon: 4.89 }, C]),
    };
    expect(ids(clickWaypoint(drawn, nearTheNextLeg, winding))).toStrictEqual([
      "w1",
      "w4",
      "w2",
      "w3",
    ]);
  });

  it.each([
    ["reversed", reverse(drawn), along(B, C, 0.4), ["w3", "w4", "w2", "w1"]],
    [
      "without its first waypoint",
      removeWaypoint(drawn, "w1"),
      along(B, C, 0.4),
      ["w2", "w4", "w3"],
    ],
    [
      "with a moved waypoint",
      moveWaypoint(drawn, "w1", D),
      along(A, B, 0.4),
      ["w1", "w4", "w2", "w3"],
    ],
    [
      "without an end of the leg",
      removeWaypoint(drawn, "w2"),
      along(A, B, 0.4),
      ["w1", "w4", "w3"],
    ],
    [
      "without the start of the leg",
      removeWaypoint(drawn, "w1"),
      along(A, B, 0.4),
      ["w4", "w2", "w3"],
    ],
    [
      "without its last waypoint",
      removeWaypoint(drawn, "w3"),
      along(B, C, 0.9),
      ["w1", "w2", "w4"],
    ],
    [
      "with a new waypoint before it in the leg",
      insertWaypoint(drawn, 0, along(A, B, 0.4)),
      along(A, B, 0.8),
      ["w1", "w4", "w5", "w2", "w3"],
    ],
    [
      "with a new waypoint after it in the leg",
      insertWaypoint(drawn, 0, along(A, B, 0.8)),
      along(A, B, 0.4),
      ["w1", "w5", "w4", "w2", "w3"],
    ],
  ] as const)("goes in the leg of the shown line for a draft %s", (_name, newer, point, order) => {
    expect(ids(clickWaypoint(newer, point, shown))).toStrictEqual(order);
  });
});

describe("the distance of each waypoint", () => {
  const drawn = withPoints([A, B, C]);
  const shown = lineOf(drawn);
  const [ab, bc] = [haversineM(A, B), haversineM(B, C)];
  const rounded = (state: BuilderState, line: DrawnLine | null) =>
    Arr.map(waypointDistancesM(state.draft, line), (distanceM) => Math.round(distanceM));
  const sums = (...legs: ReadonlyArray<number>) =>
    Arr.map(
      Arr.scan(legs, 0, (total, legM) => total + legM),
      (distanceM) => Math.round(distanceM),
    );

  it("is the sum of the legs of its line, and the straight way without a line", () => {
    expect(rounded(drawn, shown)).toStrictEqual(sums(ab * 1.5, bc * 1.5));
    expect(rounded(drawn, null)).toStrictEqual(sums(ab, bc));
  });

  it("uses only the legs that the line of an earlier draft has", () => {
    expect(rounded(reverse(drawn), shown)).toStrictEqual(sums(bc * 1.5, ab * 1.5));
    expect(rounded(removeWaypoint(drawn, "w1"), shown)).toStrictEqual(sums(bc * 1.5));
    expect(rounded(removeWaypoint(drawn, "w2"), shown)).toStrictEqual(sums(haversineM(A, C)));
    expect(rounded(moveWaypoint(drawn, "w3", D), shown)).toStrictEqual(
      sums(ab * 1.5, haversineM(B, D)),
    );
  });
});

describe("a drag of the line", () => {
  const drawn = withPoints([A, B, C]);
  const shown = lineOf(drawn);

  it.each([
    ["first", along(A, B, 0.4), ["w1", "w4", "w2", "w3"]],
    ["last", along(B, C, 0.4), ["w1", "w2", "w4", "w3"]],
  ])("adds the waypoint in the %s leg when it starts there", (_name, anchor, order) => {
    const next = insertOnLine(drawn, anchor, D, shown);
    expect(ids(next)).toStrictEqual(order);
    expect(positions(next)).toContainEqual(D);
    expect(next.selectedId).toBe("w4");
  });

  it("adds one waypoint for a drag of the way back of an out-and-back route", () => {
    const [besideTheEnd, besideTheStart] = [along(B, D, 0.4), along(A, D, 0.4)];
    const out = toggleOutAndBack(drawn);
    const line = {
      draft: out.draft,
      route: lineThrough([A, B], [B, C], [C, besideTheEnd, B], [B, besideTheStart, A]),
    };
    const dragged = (anchor: GeoPoint) => ids(insertOnLine(out, anchor, D, line));
    expect(dragged(besideTheEnd)).toStrictEqual(["w1", "w2", "w4", "w3"]);
    expect(dragged(besideTheStart)).toStrictEqual(["w1", "w4", "w2", "w3"]);
  });

  it("is one step of undo and redo", () => {
    const next = insertOnLine(drawn, along(A, B, 0.4), D, shown);
    expect(next.past).toHaveLength(drawn.past.length + 1);
    expect(undo(next).draft).toStrictEqual(drawn.draft);
    expect(redo(undo(next)).draft).toStrictEqual(next.draft);
  });

  it("goes to the shortest detour when the line went away during the drag", () => {
    const next = insertOnLine(drawn, along(A, B, 0.4), D, null);
    expect(ids(next)).toStrictEqual(["w1", "w4", "w2", "w3"]);
  });
});

describe("the legs and the grade colours of the map", () => {
  const drawn = withPoints([A, B, C]);
  /** Five parts of 300 m with a grade of 8, 4, 0, -4 and -8%, and a sample at each 10 m. */
  const distanceM = Arr.makeBy(151, (index) => index * 10);
  const elevationM = Arr.scan(
    Arr.makeBy(150, (index) => 0.8 - 0.4 * Math.floor(index / 30)),
    0,
    (sum, rise) => sum + rise,
  );
  const profile = { distanceM, elevationM };
  const line = lineOf(drawn);
  const hilly: DrawnLine = {
    ...line,
    route: { ...line.route, elevation: { source: "terrain", ...profile } },
  };

  it("give each leg the places of the waypoints beside it", () => {
    const { legs = [] } = builderMapData(moveWaypoint(drawn, "w2", D), line, "km", false);
    expect(Arr.map(legs, ({ from, to }) => [from, to])).toStrictEqual([
      [A, D],
      [D, C],
    ]);
    const back = toggleOutAndBack(drawn);
    expect(builderMapData(back, lineOf(back), "km", false).legs).toHaveLength(4);
  });

  it("have five bands from the steepest climb to the steepest descent", () => {
    const bands = Arr.map(gradeRuns(profile), ({ color }) => GRADE_COLORS.indexOf(color));
    expect(bands).toStrictEqual([4, 3, 2, 1, 0]);
  });

  it("join the coloured parts of the line without a gap", () => {
    const { lines } = builderMapData(drawn, hilly, "km", true);
    expect(Arr.map(lines, ({ color }) => color)).toStrictEqual(Arr.reverse(GRADE_COLORS));
    for (const [index, { coordinates }] of lines.slice(0, -1).entries()) {
      expect(coordinates.at(-1)).toStrictEqual(lines[index + 1]?.coordinates[0]);
    }
    expect(lines[0]?.coordinates[0]?.[1]).toBeCloseTo(A.lat, 5);
    expect(lines.at(-1)?.coordinates.at(-1)?.[0]).toBeCloseTo(C.lon, 5);
  });
});

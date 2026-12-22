/** The lists of a user when the server names a row that it could not read. */
import type { SavedWorkout } from "@leveret/contract/Workouts";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Query } from "effect/ui";
import {
  ListRoutes,
  ListRuns,
  ListScheduledRuns,
  ListShoes,
  ListStretches,
  ListWorkouts,
} from "../src/app/leveret.ts";
import { LIST_ORDER, withKeptItems } from "../src/app/keptItems.ts";
import { apiRoutes, sampleRoute, sampleRun, sampleShoe, sampleStretch } from "./apiFake.ts";
import { plannedRun } from "./planFake.ts";

const user = { userId: "user-1" };
const week = { ...user, from: "2026-12-21", to: "2026-12-27" };

const saved = (id: string, updatedAt: number): SavedWorkout => ({
  id,
  workout: { version: 1, id, name: id, family: "easy", elements: [] },
  autoName: false,
  revision: 1,
  updatedAt,
  deleted: false,
  changeSeq: 1,
});

const idsOf = (items: ReadonlyArray<{ readonly id: string }>): ReadonlyArray<string> =>
  Arr.map(items, ({ id }) => id);

/** Each list with two items, the key of its document, and a read of the query. */
const LISTS = [
  {
    path: "/runs",
    key: "runs",
    items: [
      { ...sampleRun, id: "a", startedAt: 2 },
      { ...sampleRun, id: "b", startedAt: 1 },
    ],
    read: Effect.map(ListRuns.get(user), ({ runs }) => idsOf(runs)),
    refresh: ListRuns.invalidate(user),
  },
  {
    path: "/shoes",
    key: "shoes",
    items: [
      { ...sampleShoe, id: "a", changeSeq: 1 },
      { ...sampleShoe, id: "b", changeSeq: 2 },
    ],
    read: Effect.map(ListShoes.get(user), ({ shoes }) => idsOf(shoes)),
    refresh: ListShoes.invalidate(user),
  },
  {
    path: "/routes",
    key: "routes",
    items: [
      { ...sampleRoute, id: "a", changeSeq: 2 },
      { ...sampleRoute, id: "b", changeSeq: 1 },
    ],
    read: Effect.map(ListRoutes.get(user), ({ routes }) => idsOf(routes)),
    refresh: ListRoutes.invalidate(user),
  },
  {
    path: "/stretches",
    key: "stretches",
    items: [
      { ...sampleStretch, id: "a", changeSeq: 2 },
      { ...sampleStretch, id: "b", changeSeq: 1 },
    ],
    read: Effect.map(ListStretches.get(user), ({ stretches }) => idsOf(stretches)),
    refresh: ListStretches.invalidate(user),
  },
  {
    path: "/workouts",
    key: "workouts",
    items: [saved("a", 1), saved("b", 1)],
    read: Effect.map(ListWorkouts.get(user), ({ workouts }) => idsOf(workouts)),
    refresh: ListWorkouts.invalidate(user),
  },
  {
    path: "/scheduled-runs",
    key: "runs",
    items: [
      { ...plannedRun("a", "2026-12-22", "easy") },
      { ...plannedRun("b", "2026-12-23", "easy") },
    ],
    read: Effect.map(ListScheduledRuns.get(week), ({ runs }) => idsOf(runs)),
    refresh: ListScheduledRuns.invalidate(week),
  },
];

const queries = Layer.mergeAll(
  ListRuns.layer,
  ListShoes.layer,
  ListRoutes.layer,
  ListStretches.layer,
  ListWorkouts.layer,
  ListScheduledRuns.layer,
);

describe("a list with a row that the server could not read", () => {
  it("keeps the earlier items that the answer names, in the order of the list", () => {
    const run = (id: string, startedAt: number, title: string) => ({
      ...sampleRun,
      id,
      startedAt,
      title,
    });
    const earlier = [run("a", 3, "old"), run("b", 2, "old"), run("c", 1, "old")];
    const merge = (unreadableIds?: ReadonlyArray<string>) =>
      Arr.map(
        withKeptItems(
          [run("d", 4, "new"), run("c", 1, "new")],
          unreadableIds,
          earlier,
          LIST_ORDER.runs,
        ),
        ({ id, title }) => `${id} ${title}`,
      );
    expect(merge(["b", "unknown"])).toEqual(["d new", "b old", "c new"]);
    // An item that the answer does not name is deleted.
    expect(merge()).toEqual(["d new", "c new"]);
  });

  for (const { items, key, path, read, refresh } of LISTS) {
    it.effect(`keeps the item of ${path} until the server deletes it`, () => {
      const [, second] = items;
      const document = {
        version: 1,
        ...(path === "/scheduled-runs"
          ? { today: "2026-12-22", timeZone: "UTC", cpWatts: 288 }
          : {}),
      };
      const answers = [
        { [key]: items },
        { [key]: [second], unreadableIds: ["a"] },
        { [key]: [second], unreadableIds: ["a"] },
        { [key]: [second] },
      ];
      const api = apiRoutes({
        [path]: Arr.map(answers, (answer) => ({ status: 200, body: { ...document, ...answer } })),
      });
      return Effect.gen(function* () {
        expect(yield* read).toEqual(["a", "b"]);
        yield* refresh;
        expect(yield* read).toEqual(["a", "b"]);
        yield* refresh;
        expect(yield* read).toEqual(["a", "b"]);
        yield* refresh;
        expect(yield* read).toEqual(["b"]);
      }).pipe(
        Effect.provide(Layer.mergeAll(queries, Query.layer()).pipe(Layer.provide(api.layer))),
      );
    });
  }
});

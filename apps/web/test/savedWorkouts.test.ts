/** The saved workouts of the prepare page: each state of the catalogue and of the builder. */
import { describe, expect, it, layer } from "@effect/vitest";
import type { Workout } from "@leveret/contract/Workout";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import { instantiate } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import {
  builtWorkout,
  committed,
  isEdited,
  openFirst,
  openSaved,
  openTemplate,
  sourceOf,
  withName,
  type WorkoutEdit,
  withoutEmptyName,
} from "../src/app/pages/prepare/workoutEdit.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  apiRoutes,
  bodiesOf,
  pending,
  posted,
  prepareRoutes,
  sampleRoute,
  sent,
  urlsOf,
} from "./apiFake.ts";
import { planServer } from "./planFake.ts";

const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

/** The app on the workouts tab. */
const openWorkouts = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
  return play;
});

/** A saved workout with 6 repeats. */
const savedReps: SavedWorkout = {
  id: "workout-6",
  workout: {
    ...Effect.runSync(Effect.orDie(instantiate("reps-threshold", { count: 6 }))),
    id: "workout-6",
  },
  templateId: "reps-threshold",
  autoName: true,
  revision: 3,
  updatedAt: 1_797_000_000_000,
  deleted: false,
  changeSeq: 9,
};

const listOf = (...workouts: ReadonlyArray<SavedWorkout>) => ({
  status: 200,
  body: { version: 1, workouts },
});

const storedAs = (workout: SavedWorkout, ...updated: ReadonlyArray<string>) => ({
  status: 200,
  body: { version: 1, workout, updatedScheduledRunIds: updated },
});

const conflict = {
  status: 409,
  body: { _tag: "@leveret/contract/ConflictError", message: "The workout changed." },
};
const down = {
  status: 500,
  body: { _tag: "@leveret/contract/InternalError", message: "Internal error." },
};

const button = (name: string) => HtmlLocator.role("button", { name });
const name = HtmlLocator.label("Workout name");
const repeats = HtmlLocator.label("Repeats");
const savedCards = HtmlLocator.role("list", { name: "Saved" });
const savedCard = Locator.inside(savedCards, Locator.className("rr-prep-workout"));
const status = Locator.inside(Locator.className("rr-prep-status"), HtmlLocator.role("status"));

/** The path of a request without the origin. */
const pathsOf = (requests: ReturnType<typeof sent>) =>
  Arr.map(urlsOf(requests), Str.replace("http://api.test", ""));

/** The edit with another count of its first repeat. */
const withCount = (edit: WorkoutEdit, count: string): WorkoutEdit => {
  const repeat = Arr.findFirst(edit.tree.nodes, ({ type }) => type === "repeat");
  const id = repeat._tag === "Some" ? repeat.value.id : 0;
  return committed(edit, { id, field: "count" }, count, "km");
};

describe("the name of an edited workout", () => {
  it("follows the edit until the runner types a name", () => {
    const seven = withCount(openFirst(0), "7");
    expect(builtWorkout(openFirst(0)).name).toBe("5 x 4 min threshold");
    expect(builtWorkout(seven).name).toBe("7 x 4 min threshold");
    const typed = withName(seven, "Track night");
    expect(builtWorkout(typed).name).toBe("Track night");
    expect(builtWorkout(withCount(typed, "6")).name).toBe("Track night");
    const cleared = withName(typed, "");
    expect(builtWorkout(cleared).name).toBe("7 x 4 min threshold");
    expect(withoutEmptyName(cleared).name).toBeNull();
  });

  it("changes the repeats of a workout without a work step", () => {
    const strides: Workout = {
      version: 1,
      id: "strides",
      name: "Strides",
      family: "easy",
      elements: [
        {
          type: "repeat",
          count: 4,
          steps: [
            {
              type: "step",
              kind: "recovery",
              name: "Float",
              end: { type: "seconds", seconds: 60 },
              target: { type: "none" },
            },
          ],
        },
      ],
    };
    const edit = openSaved({ ...savedReps, workout: strides }, 0);
    expect(builtWorkout(withCount(edit, "6")).elements).toMatchObject([{ count: 6 }]);
  });

  it("changes the distance of a long run and keeps the document of a template without an edit", () => {
    const long = openTemplate("long", 0) ?? openFirst(0);
    expect(isEdited(long)).toBe(false);
    expect(sourceOf(long)).toStrictEqual({ type: "template", templateId: "long", values: {} });
    const longer = committed(
      long,
      { id: long.tree.nodes[1]?.id ?? 0, field: "length" },
      "16",
      "km",
    );
    expect(builtWorkout(longer).name).toBe("20 km long");
    expect(sourceOf(longer)).toBeNull();
  });
});

describe("the list of saved workouts", () => {
  layer(appTest("/prepare", apiRoutes({ ...prepareRoutes, "/workouts": pending }).layer), {
    buildPerTest: true,
  })("while it loads", (it) => {
    it.effect("shows three skeletons above the templates, and no write is possible", () =>
      Effect.gen(function* () {
        const play = yield* openWorkouts;
        yield* play.expect(savedCards).toHaveAttribute("aria-busy", "true");
        yield* play.expect(savedCard).toHaveCount(3);
        yield* play.expect(HtmlLocator.role("list", { name: "Templates" })).toExist();
        yield* play.expect(button("Save")).toHaveAttribute("disabled", "");
        yield* play.expect(button("Schedule")).toHaveAttribute("disabled", "");
      }),
    );
  });

  layer(appTest("/prepare", apiRoutes(prepareRoutes).layer), { buildPerTest: true })(
    "without a saved workout",
    (it) => {
      it.effect("shows None", () =>
        Effect.gen(function* () {
          const play = yield* openWorkouts;
          yield* play.expect(Locator.className("rr-prep-catalogue-none")).toHaveText("None");
          yield* play.expect(button("Delete")).toBeAbsent();
        }),
      );
    },
  );

  const failing = apiRoutes({ ...prepareRoutes, "/workouts": [down, listOf(savedReps)] });
  layer(appTest("/prepare", failing.layer), { buildPerTest: true })("after a failed read", (it) => {
    it.effect("shows Not loaded, and Retry reads the list again", () =>
      Effect.gen(function* () {
        const play = yield* openWorkouts;
        yield* play.expect(HtmlLocator.role("alert")).toHaveText("Not loadedRetry");
        yield* play.expect(button("Save")).toHaveAttribute("disabled", "");
        yield* play.click(button("Retry"));
        yield* play.expect(savedCard).toHaveText(/6 x 4 min threshold/u);
        yield* play.expect(HtmlLocator.role("alert")).toBeAbsent();
      }),
    );
  });
});

describe("the builder with an old list", () => {
  const lost = apiRoutes({ ...prepareRoutes, "/workouts": [listOf(savedReps), down] });
  layer(appTest("/prepare", lost.layer), { buildPerTest: true })("after a failed refresh", (it) => {
    it.effect("keeps the list and the edit, and stops each write", () =>
      Effect.gen(function* () {
        const play = yield* openWorkouts;
        yield* play.click(savedCard);
        yield* play.change(repeats, "7");
        expect(play.root.get(button("Save")).attrs?.["disabled"]).toBeUndefined();
        yield* TestClock.adjust("2 minutes");
        yield* TestHost.setVisible(false);
        yield* TestHost.setVisible(true);
        yield* play.expect(HtmlLocator.role("alert")).toHaveText(/Retry/u);
        yield* play.expect(savedCard).toHaveText(/6 x 4 min threshold/u);
        yield* play.expect(name).toHaveValue("7 x 4 min threshold");
        for (const action of ["Save", "Schedule", "Delete"]) {
          yield* play.expect(button(action)).toHaveAttribute("disabled", "");
        }
      }),
    );
  });
});

describe("a template that becomes a planned run", () => {
  const server = planServer([]);
  const api = apiRoutes({ ...prepareRoutes, ...server.routes });
  layer(appTest("/prepare", api.layer), { buildPerTest: true })("save, schedule, week", (it) => {
    it.effect("shows the workout that was saved in the numeric cells of its day", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
        const play = yield* openWorkouts;
        yield* play.change(repeats, "7");
        yield* play.type(name, "Track night");
        yield* play.click(button("Save"));
        yield* play.expect(status).toHaveText("Saved");
        yield* play.expect(savedCard).toHaveText(/Track night/u);
        const [stored] = server.workouts;
        expect(stored?.workout.name).toBe("Track night");
        yield* play.click(button("Schedule"));
        yield* play.change(HtmlLocator.label("Date"), "2026-12-24");
        yield* play.click(button("Add to week"));
        yield* play.expect(status).toHaveText("Planned");
        expect(server.runs).toMatchObject([
          { date: "2026-12-24", source: { type: "saved", workoutId: stored?.id } },
        ]);

        const router = yield* Router.Router;
        yield* router.navigate(AppRoute.Plan.href());
        const day = Locator.attr("data-date", "2026-12-24");
        yield* play.expect(Locator.inside(day, button("Track night"))).toExist();
        const cells = play.root.all(Locator.inside(day, Locator.className("rr-num")));
        expect(Arr.map(cells, Locator.textOf)).toStrictEqual(["km", "Load", "10.0", "50"]);
      }),
    );
  });
});

describe("a save of a workout", () => {
  const typedReps: SavedWorkout = {
    ...savedReps,
    workout: { ...savedReps.workout, name: "Track night" },
    autoName: false,
    revision: 1,
  };
  const saving = apiRoutes({ ...prepareRoutes, "/workouts": [listOf(), listOf(typedReps)] });
  // The identifier of a new workout is random, so the fake answers each path.
  layer(appTest("/prepare", saving.layer), { buildPerTest: true })("that has no answer", (it) => {
    it.effect("keeps the edit and sends the same identifier again", () =>
      Effect.gen(function* () {
        const play = yield* openWorkouts;
        yield* play.change(repeats, "7");
        yield* play.expect(name).toHaveValue("7 x 4 min threshold");
        yield* play.click(button("Save"));
        yield* play.expect(status).toHaveText("Not saved");
        yield* play.expect(name).toHaveValue("7 x 4 min threshold");
        yield* play.click(button("Retry"));
        const [first, second, ...others] = pathsOf(sent(saving, "PUT"));
        expect(others).toStrictEqual([]);
        expect(first).toMatch(/^\/workouts\/[0-9a-f-]{36}$/u);
        expect(second).toBe(first);
        expect((yield* bodiesOf(sent(saving, "PUT")))[0]).toMatchObject({
          autoName: true,
          templateId: "reps-threshold",
          workout: { name: "7 x 4 min threshold" },
        });
      }),
    );
  });

  const seven: SavedWorkout = {
    ...savedReps,
    workout: {
      ...Effect.runSync(Effect.orDie(instantiate("reps-threshold", { count: 7 }))),
      id: "workout-6",
    },
    revision: 4,
  };
  const updating = apiRoutes({
    ...prepareRoutes,
    "/workouts": [listOf(savedReps), listOf(seven)],
    "PUT /workouts/workout-6": storedAs(seven, "run-a", "run-b", "run-c"),
    "DELETE /workouts/workout-6": {
      status: 200,
      body: { version: 1, deletedWorkoutId: "workout-6", changeSeq: 10 },
    },
  });
  layer(appTest("/prepare", updating.layer), { buildPerTest: true })("that is stored", (it) => {
    it.effect("sends the stored revision and names the planned runs that changed", () =>
      Effect.gen(function* () {
        const play = yield* openWorkouts;
        yield* play.click(savedCard);
        yield* play.expect(button("Save")).toHaveAttribute("disabled", "");
        yield* play.change(repeats, "7");
        yield* play.click(button("Save"));
        yield* play.expect(status).toHaveText("Saved, 3 planned runs updated");
        yield* play.expect(savedCard).toHaveText(/7 x 4 min threshold/u);
        expect((yield* bodiesOf(sent(updating, "PUT")))[0]).toMatchObject({ baseRevision: 3 });

        yield* play.click(button("Delete"));
        const question = HtmlLocator.role("dialog", { name: "Delete workout" });
        yield* play.click(Locator.inside(question, button("Cancel")));
        expect(sent(updating, "DELETE")).toHaveLength(0);
        yield* play.click(button("Delete"));
        yield* play.click(Locator.inside(question, button("Delete")));
        yield* play.expect(name).toHaveValue("5 x 4 min threshold");
        expect(pathsOf(sent(updating, "DELETE"))).toStrictEqual(["/workouts/workout-6"]);
        expect(sent(updating, "DELETE")[0]?.query).toBe("baseRevision=4");
      }),
    );
  });

  const waiting = apiRoutes({
    ...prepareRoutes,
    "/workouts": listOf(savedReps),
    "PUT /workouts/workout-6": pending,
  });
  layer(appTest("/prepare", waiting.layer), { buildPerTest: true })("on its way", (it) => {
    it.effect("shows Saving and sends no second save", () =>
      Effect.gen(function* () {
        const play = yield* openWorkouts;
        yield* play.click(savedCard);
        yield* play.type(name, "Track night");
        yield* play.click(button("Save"));
        yield* play.expect(status).toHaveText("Saving");
        yield* play.expect(button("Save")).toHaveAttribute("disabled", "");
        expect((yield* bodiesOf(sent(waiting, "PUT")))[0]).toMatchObject({
          autoName: false,
          workout: { name: "Track night" },
        });
      }),
    );
  });

  const elsewhere = apiRoutes({
    ...prepareRoutes,
    "/workouts": [listOf(savedReps), listOf(typedReps)],
    "PUT /workouts/workout-6": conflict,
  });
  layer(appTest("/prepare", elsewhere.layer), { buildPerTest: true })("with a conflict", (it) => {
    it.effect("says Changed elsewhere, and Reload shows the stored workout", () =>
      Effect.gen(function* () {
        const play = yield* openWorkouts;
        yield* play.click(savedCard);
        yield* play.change(repeats, "8");
        yield* play.click(button("Save"));
        yield* play.expect(status).toHaveText("Changed elsewhere");
        yield* play.expect(button("Save")).toHaveAttribute("disabled", "");
        yield* play.click(button("Reload"));
        yield* play.expect(name).toHaveValue("Track night");
        yield* play.expect(repeats).toHaveValue("6");
        yield* play.expect(status).toHaveText("");
      }),
    );
  });
});

describe("the plan of a workout from the builder", () => {
  const planning = apiRoutes({
    ...prepareRoutes,
    "/workouts": listOf(savedReps),
    "POST /scheduled-runs/batch": [
      down,
      { status: 200, body: { version: 1, runs: [], deletedIds: [], changeSeq: 11 } },
    ],
  });
  layer(appTest("/prepare", planning.layer), { buildPerTest: true })("Schedule", (it) => {
    it.effect("adds the saved workout with a route, and a retry sends the same run", () =>
      Effect.gen(function* () {
        const play = yield* openWorkouts;
        yield* play.click(savedCard);
        yield* play.click(button("Schedule"));
        yield* play.change(HtmlLocator.label("Date"), "1970-01-05");
        yield* play.change(HtmlLocator.label("Route"), sampleRoute.id);
        yield* play.click(button("Add to week"));
        yield* play.expect(HtmlLocator.role("alert")).toHaveText("Leveret does not answer.");
        yield* play.click(button("Retry"));
        yield* play.expect(status).toHaveText("Planned");
        const [first, second] = yield* bodiesOf(posted(planning));
        expect(second).toStrictEqual(first);
        expect(first).toMatchObject({
          operations: [
            {
              type: "put",
              run: {
                date: "1970-01-05",
                source: { type: "saved", workoutId: "workout-6" },
                routeId: sampleRoute.id,
                status: "planned",
              },
            },
          ],
        });
      }),
    );
  });
});

describe("the unsaved changes of a workout", () => {
  const api = apiRoutes({ ...prepareRoutes, "/workouts": listOf(savedReps) });
  const question = HtmlLocator.role("dialog", { name: "Unsaved changes" });
  layer(appTest("/prepare", api.layer), { buildPerTest: true })("the builder", (it) => {
    it.effect("asks before another workout replaces them", () =>
      Effect.gen(function* () {
        const play = yield* openWorkouts;
        yield* play.change(repeats, "7");
        yield* play.click(savedCard);
        yield* play.click(Locator.inside(question, button("Stay")));
        yield* play.expect(name).toHaveValue("7 x 4 min threshold");
        yield* play.click(savedCard);
        yield* play.click(Locator.inside(question, button("Leave")));
        yield* play.expect(name).toHaveValue("6 x 4 min threshold");
      }),
    );

    it.effect("keeps them on another tab and stops a navigation until the runner leaves", () =>
      Effect.gen(function* () {
        const play = yield* openWorkouts;
        yield* play.change(repeats, "7");
        yield* play.click(HtmlLocator.role("tab", { name: "Routes" }));
        yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
        yield* play.expect(name).toHaveValue("7 x 4 min threshold");

        const router = yield* Router.Router;
        yield* router.navigate(AppRoute.Fitness.href());
        yield* play.click(Locator.inside(question, button("Stay")));
        yield* play.expect(name).toHaveValue("7 x 4 min threshold");
        yield* router.navigate(AppRoute.Fitness.href());
        yield* play.click(Locator.inside(question, button("Leave")));
        yield* play
          .expect(HtmlLocator.role("heading", { name: "Fitness and critical power" }))
          .toExist();
      }),
    );
  });
});

/** The writes of the workout builder while one waits or fails, and while another device changes the workout. */
import { describe, expect, it, layer } from "@effect/vitest";
import type { ScheduledRun } from "@leveret/contract/ScheduledRuns";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import {
  builtWorkout,
  committed,
  notStored,
  openSaved,
  overtaken,
  refreshed,
  saveOf,
  sending,
  stored,
  type WorkoutEdit,
  WorkoutSubmission,
} from "../src/app/pages/prepare/workoutEdit.ts";
import { AppRoute } from "../src/app/routes.ts";
import { type ApiFake, apiRoutes, posted, prepareRoutes, sampleSettings, sent } from "./apiFake.ts";
import {
  keepRuns,
  plannedRun,
  type PlanServer,
  planServer,
  removeWorkout,
  workoutOf,
} from "./planFake.ts";

const repsOf = (count: number, revision: number): SavedWorkout => ({
  id: "workout-6",
  workout: { ...workoutOf("reps-threshold", { count }), id: "workout-6" },
  templateId: "reps-threshold",
  autoName: true,
  revision,
  updatedAt: 1_797_000_000_000,
  deleted: false,
  changeSeq: 9,
});
const six = repsOf(6, 3);
const ten = repsOf(10, 4);

const button = (name: string) => HtmlLocator.role("button", { name });
const name = HtmlLocator.label("Workout name");
const repeats = HtmlLocator.label("Repeats");
const date = HtmlLocator.label("Date");
const savedCard = Locator.inside(
  HtmlLocator.role("list", { name: "Saved" }),
  Locator.className("rr-prep-workout"),
);
const status = Locator.inside(Locator.className("rr-prep-status"), HtmlLocator.role("status"));
const sheet = HtmlLocator.role("dialog", { name: "Schedule" });
const inSheet = (text: string) => Locator.inside(sheet, button(text));

/** The edit with another number of repeats. */
const withRepeats = (edit: WorkoutEdit, count: string): WorkoutEdit => {
  const [repeat] = Arr.filter(edit.tree.nodes, ({ type }) => type === "repeat");
  return committed(edit, { id: repeat?.id ?? 0, field: "count" }, count, "km");
};

const refresh = Effect.gen(function* () {
  yield* TestClock.adjust("2 minutes");
  yield* TestHost.setVisible(false);
  yield* TestHost.setVisible(true);
});

const openWorkouts = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
  return play;
});

type Play = Effect.Success<typeof openWorkouts>;

interface Given {
  readonly runs?: ReadonlyArray<ScheduledRun>;
  readonly workouts?: ReadonlyArray<SavedWorkout>;
}

/** Runs a test of the builder with its own server. */
const builderTest = <E>(
  title: string,
  { runs = [], workouts = [six] }: Given,
  test: (
    play: Play,
    server: PlanServer,
    api: ApiFake,
  ) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
): void => {
  const server = planServer(runs, workouts);
  const api = apiRoutes({ ...prepareRoutes, ...server.routes });
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: "/prepare" }),
    AtomRegistry.layer,
    api.layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));
  layer(services, { buildPerTest: true })((it) => {
    it.effect(title, () =>
      Effect.gen(function* () {
        const play = yield* openWorkouts;
        yield* test(play, server, api);
      }),
    );
  });
};

describe("a write on its way when the runner leaves the page", () => {
  /** Leaves the page through the question and comes back with the history. */
  const leaveAndBack = (play: Play) =>
    Effect.gen(function* () {
      const router = yield* Router.Router;
      yield* router.navigate(AppRoute.Fitness.href());
      yield* play.click(button("Leave"));
      yield* play.expect(repeats).toBeAbsent();
      yield* router.back;
      yield* TestClock.adjust("1 second");
      yield* play.expect(repeats).toExist();
    });

  builderTest("can save the workout again after Back", { workouts: [] }, (play, server, api) =>
    Effect.gen(function* () {
      yield* play.change(repeats, "7");
      server.next = "never arrives";
      yield* play.click(button("Save"));
      yield* play.expect(status).toHaveText("Saving");
      yield* leaveAndBack(play);
      yield* play.click(button("Retry"));
      yield* play.expect(status).toHaveText("Saved");
      const [first, second] = Arr.map(sent(api, "PUT"), ({ url, body }) => ({ url, body }));
      expect(second).toStrictEqual(first);
      expect(server.workouts).toHaveLength(1);
    }),
  );

  builderTest("can plan the workout again after Back", {}, (play, server) =>
    Effect.gen(function* () {
      yield* play.click(savedCard);
      yield* play.click(button("Schedule"));
      server.next = "never arrives";
      yield* play.click(inSheet("Add to week"));
      yield* leaveAndBack(play);
      yield* play.click(inSheet("Retry"));
      yield* play.expect(status).toHaveText("Planned");
      expect(server.runs).toHaveLength(1);
    }),
  );
});

describe("a save on its way", () => {
  builderTest("allows no Reset, so one workout is made", { workouts: [] }, (play, server) =>
    Effect.gen(function* () {
      yield* play.change(repeats, "7");
      server.next = "waits";
      yield* play.click(button("Save"));
      yield* play.expect(status).toHaveText("Saving");
      yield* play.expect(button("Reset")).toHaveAttribute("disabled", "");
      yield* TestClock.adjust("1 second");
      yield* play.expect(status).toHaveText("Saved");
      yield* play.change(repeats, "8");
      yield* play.click(button("Save"));
      yield* play.expect(status).toHaveText("Saved");
      expect(server.workouts).toHaveLength(1);
      expect(server.workouts[0]?.revision).toBe(2);
    }),
  );

  builderTest("counts as saved when only its answer was lost", { workouts: [] }, (play, server) =>
    Effect.gen(function* () {
      yield* play.change(repeats, "7");
      server.next = "loses the answer";
      yield* play.click(button("Save"));
      yield* play.expect(status).toHaveText("Saved");
      yield* play.change(repeats, "8");
      yield* play.click(button("Save"));
      yield* play.expect(savedCard).toHaveText(/8 x 4 min threshold/u);
      expect(server.workouts).toHaveLength(1);
    }),
  );

  builderTest("sends the same save again after a failure", {}, (play, server, api) =>
    Effect.gen(function* () {
      yield* play.click(savedCard);
      yield* play.change(repeats, "7");
      server.next = "fails";
      yield* play.click(button("Save"));
      yield* play.expect(status).toHaveText("Not saved");
      server.workouts = [ten];
      yield* play.click(button("Retry"));
      yield* play.expect(status).toHaveText("Changed elsewhere");
      const [first, second] = Arr.map(sent(api, "PUT"), ({ body }) => body);
      expect(second).toBe(first);
      expect(server.workouts).toStrictEqual([ten]);
    }),
  );
});

describe("an edit after a save whose answer was lost", () => {
  /** The repeats and the revision of the stored workout. */
  const storedIn = ({ workouts: [saved] }: PlanServer) => {
    const counts = Arr.flatMap(saved?.workout.elements ?? [], (element) =>
      element.type === "repeat" ? [element.count] : [],
    );
    return [...counts, saved?.revision];
  };
  /** Saves 7 repeats without an answer and without a list, and then types 8. */
  const saveAndEdit = (play: Play, server: PlanServer, next: PlanServer["next"]) =>
    Effect.gen(function* () {
      yield* play.change(repeats, "7");
      server.next = next;
      server.workoutsHang = true;
      yield* play.click(button("Save"));
      yield* TestClock.adjust("10 seconds");
      yield* play.expect(status).toHaveText("Not saved");
      yield* play.change(repeats, "8");
      yield* play.expect(status).toHaveText("");
      server.workoutsHang = false;
    });

  builderTest("goes on from that save when the list shows it", {}, (play, server) =>
    Effect.gen(function* () {
      yield* play.click(savedCard);
      yield* saveAndEdit(play, server, "loses the answer");
      yield* refresh;
      yield* play.expect(savedCard).toHaveText(/7 x 4 min threshold/u);
      yield* play.expect(repeats).toHaveValue("8");
      yield* play.expect(status).toHaveText("");
      yield* play.click(button("Save"));
      yield* play.expect(status).toHaveText("Saved");
      expect(storedIn(server)).toStrictEqual([8, 5]);
    }),
  );

  builderTest("goes on from the first save of a new workout", { workouts: [] }, (play, server) =>
    Effect.gen(function* () {
      yield* saveAndEdit(play, server, "loses the answer");
      yield* refresh;
      yield* play.expect(status).toHaveText("");
      yield* play.click(button("Save"));
      yield* play.expect(status).toHaveText("Saved");
      expect(server.workouts).toHaveLength(1);
      expect(storedIn(server)).toStrictEqual([8, 2]);
    }),
  );

  builderTest(
    "is not saved when it comes before the list, and Retry saves it",
    {},
    (play, server) =>
      Effect.gen(function* () {
        yield* play.click(savedCard);
        yield* saveAndEdit(play, server, "loses the answer");
        yield* play.click(button("Save"));
        yield* play.expect(status).toHaveText("Not saved");
        expect(storedIn(server)).toStrictEqual([7, 4]);
        yield* play.click(button("Retry"));
        yield* play.expect(status).toHaveText("Saved");
        expect(storedIn(server)).toStrictEqual([8, 5]);
      }),
  );

  builderTest("is not saved while the list does not tell who was first", {}, (play, server) =>
    Effect.gen(function* () {
      yield* play.click(savedCard);
      yield* saveAndEdit(play, server, "loses the answer");
      server.workoutsHang = true;
      yield* play.click(button("Save"));
      yield* TestClock.adjust("10 seconds");
      yield* play.expect(status).toHaveText("Not saved");
      yield* play.expect(button("Reload")).toBeAbsent();
      yield* play.expect(repeats).toHaveValue("8");
    }),
  );

  builderTest("can be saved again after a second lost answer", {}, (play, server) =>
    Effect.gen(function* () {
      yield* play.click(savedCard);
      yield* saveAndEdit(play, server, "loses the answer");
      server.next = "loses the answer";
      yield* play.click(button("Save"));
      yield* play.expect(status).toHaveText("Not saved");
      yield* play.click(button("Retry"));
      yield* play.expect(status).toHaveText("Saved");
      expect(storedIn(server)).toStrictEqual([8, 5]);
    }),
  );

  builderTest("can be a delete, with the revision of that save", {}, (play, server) =>
    Effect.gen(function* () {
      yield* play.click(savedCard);
      yield* saveAndEdit(play, server, "loses the answer");
      yield* play.click(button("Delete"));
      const question = HtmlLocator.role("dialog", { name: "Delete workout" });
      yield* play.click(Locator.inside(question, button("Delete")));
      yield* play.expect(status).toHaveText("Not deleted");
      expect(server.workouts).toHaveLength(1);
      yield* play.click(button("Retry"));
      yield* play.expect(name).toHaveValue("5 x 4 min threshold");
      expect(server.workouts).toHaveLength(0);
    }),
  );

  /** Goes back to the 6 repeats of before the save, waits for the list, and saves them. */
  const saveAfterBack =
    <E>(back: (play: Play) => Effect.Effect<void, E, TestHost.TestHost>) =>
    (play: Play, server: PlanServer) =>
      Effect.gen(function* () {
        yield* play.click(savedCard);
        yield* saveAndEdit(play, server, "loses the answer");
        yield* back(play);
        yield* refresh;
        yield* play.expect(savedCard).toHaveText(/7 x 4 min threshold/u);
        yield* play.expect(repeats).toHaveValue("6");
        yield* play.expect(status).toHaveText("");
        yield* play.click(button("Save"));
        yield* play.expect(status).toHaveText("Saved");
        expect(storedIn(server)).toStrictEqual([6, 5]);
      });

  builderTest(
    "keeps the value that the runner typed back",
    {},
    saveAfterBack((play) => play.change(repeats, "6")),
  );

  builderTest(
    "keeps the workout after a reset",
    {},
    saveAfterBack((play) => play.click(button("Reset"))),
  );

  builderTest("conflicts after a delete on another device", { workouts: [] }, (play, server) =>
    Effect.gen(function* () {
      yield* saveAndEdit(play, server, "loses the answer");
      removeWorkout(server, server.workouts[0]?.id ?? "");
      yield* play.click(button("Save"));
      yield* play.expect(status).toHaveText("Changed elsewhere");
      yield* play.expect(repeats).toHaveValue("8");
    }),
  );

  builderTest(
    "conflicts at the first retry after the list shows that delete",
    { workouts: [] },
    (play, server) =>
      Effect.gen(function* () {
        yield* saveAndEdit(play, server, "loses the answer");
        removeWorkout(server, server.workouts[0]?.id ?? "");
        server.workoutsHang = true;
        yield* play.click(button("Save"));
        yield* TestClock.adjust("10 seconds");
        yield* play.expect(status).toHaveText("Not saved");
        server.workoutsHang = false;
        yield* refresh;
        yield* play.click(button("Retry"));
        yield* play.expect(status).toHaveText("Changed elsewhere");
        yield* play.expect(repeats).toHaveValue("8");
      }),
  );

  /** Another device stores 10 repeats after the lost answer, and then the runner saves. */
  const saveAfterOther = (next: PlanServer["next"]) => (play: Play, server: PlanServer) =>
    Effect.gen(function* () {
      yield* play.click(savedCard);
      yield* saveAndEdit(play, server, next);
      const other = repsOf(10, (server.workouts[0]?.revision ?? 0) + 1);
      server.workouts = [other];
      yield* play.click(button("Save"));
      yield* play.expect(status).toHaveText("Changed elsewhere");
      yield* play.expect(button("Save")).toHaveAttribute("disabled", "");
      expect(server.workouts).toStrictEqual([other]);
    });

  builderTest("conflicts when another device was first", {}, saveAfterOther("fails"));

  builderTest(
    "conflicts when another device changed the workout after that save",
    {},
    saveAfterOther("loses the answer"),
  );
});

describe("the edit after a list of the saved workouts", () => {
  const NO_ANSWER = "No answer";
  const saved = openSaved(six, 0);
  const remove = WorkoutSubmission.Delete({ id: 2, workoutId: six.id, revision: six.revision });
  const seven = withRepeats(saved, "7");
  const lost = notStored(sending(seven, saveOf(seven, 1, six.id)), NO_ANSWER);
  /** A stored version of the workout, with the content of an edit. */
  const versionOf = (edit: WorkoutEdit, revision: number): SavedWorkout => ({
    ...six,
    workout: builtWorkout(edit),
    revision,
  });

  it("names the revision of a lost save in the retry of a later delete", () => {
    const reason = "No answer to an earlier change";
    const refused = overtaken(sending(lost, remove), null);
    expect(refused.write).toStrictEqual({ _tag: "Failed", submission: remove, reason });
    expect(refreshed(refused, [versionOf(seven, 4)]).write).toStrictEqual({
      _tag: "Failed",
      submission: { ...remove, revision: 4 },
      reason,
    });
    expect(refreshed(refused, [ten]).write._tag).toBe("Conflicted");
  });

  it("conflicts at a refusal when each write before it has its answer", () => {
    const later = stored(lost, versionOf(seven, 4), 0);
    for (const edit of [saved, later]) {
      const removing = sending(edit, { ...remove, revision: edit.revision ?? 0 });
      expect(overtaken(removing, null).write._tag).toBe("Conflicted");
    }
  });

  it("does not take a version of another device for an unconfirmed save", () => {
    const named = { ...versionOf(seven, 4), autoName: false };
    expect(refreshed(lost, [named]).write._tag).toBe("Conflicted");
    expect(refreshed(lost, [versionOf(seven, 5)]).write._tag).toBe("Conflicted");
    const eight = withRepeats(lost, "8");
    const both = notStored(sending(eight, saveOf(eight, 2, six.id)), NO_ANSWER);
    expect(refreshed(withRepeats(both, "9"), [versionOf(seven, 5)]).write._tag).toBe("Conflicted");
    const after = refreshed(eight, [repsOf(10, 5)]);
    expect(after.write._tag).toBe("Conflicted");
    expect(refreshed(after, [versionOf(seven, 6)]).write._tag).toBe("Conflicted");
  });

  it("does not take a version of another device for a save from before the stored one", () => {
    const eight = withRepeats(lost, "8");
    const later = withRepeats(stored(eight, versionOf(eight, 4), 0), "9");
    expect(refreshed(later, [versionOf(seven, 5)]).write._tag).toBe("Conflicted");
  });

  it("holds a save one time after a retry", () => {
    const again = notStored(sending(lost, saveOf(seven, 1, six.id)), NO_ANSWER);
    expect(again.unconfirmed).toStrictEqual(lost.unconfirmed);
  });

  it.each([
    ["failed", notStored(sending(saved, remove), NO_ANSWER)],
    ["conflicted", overtaken(sending(saved, remove), null)],
  ])("does not replace a workout whose delete %s", (_, edit) => {
    expect(refreshed(edit, [ten])).toMatchObject({
      revision: six.revision,
      write: { _tag: "Conflicted" },
    });
  });
});

describe("a workout that changed elsewhere", () => {
  builderTest("shows in a builder without edits, and Schedule plans it", {}, (play, server) =>
    Effect.gen(function* () {
      yield* play.click(savedCard);
      yield* play.expect(repeats).toHaveValue("6");
      server.workouts = [ten];
      yield* refresh;
      yield* play.expect(repeats).toHaveValue("10");
      yield* play.expect(name).toHaveValue("10 x 4 min threshold");
      yield* play.click(button("Schedule"));
      yield* play.click(inSheet("Add to week"));
      yield* play.expect(status).toHaveText("Planned");
      expect(server.runs[0]?.workout.name).toBe("10 x 4 min threshold");
    }),
  );

  builderTest("keeps the edit of the runner and says so", {}, (play, server) =>
    Effect.gen(function* () {
      yield* play.click(savedCard);
      yield* play.change(repeats, "8");
      server.workouts = [ten];
      yield* refresh;
      yield* play.expect(status).toHaveText("Changed elsewhere");
      yield* play.expect(repeats).toHaveValue("8");
      yield* play.expect(button("Save")).toHaveAttribute("disabled", "");
      yield* play.expect(button("Schedule")).toHaveAttribute("disabled", "");
      yield* play.click(button("Reload"));
      yield* play.expect(repeats).toHaveValue("10");
      expect(server.workouts).toStrictEqual([ten]);
    }),
  );

  builderTest("cannot be planned after it is gone", {}, (play, server) =>
    Effect.gen(function* () {
      yield* play.click(savedCard);
      yield* play.click(button("Schedule"));
      yield* play.expect(inSheet("Add to week")).toExist();
      server.workouts = [];
      yield* refresh;
      yield* play.expect(inSheet("Add to week")).toHaveAttribute("disabled", "");
      yield* play
        .expect(Locator.inside(sheet, HtmlLocator.role("alert")))
        .toHaveText("Changed elsewhere");
    }),
  );
});

describe("a plan from the builder", () => {
  const thursday = plannedRun("plan-thu", "2026-12-24", "tempo");

  builderTest("replaces the planned run of the day", { runs: [thursday] }, (play, server) =>
    Effect.gen(function* () {
      yield* play.click(savedCard);
      yield* play.click(button("Schedule"));
      yield* play.expect(inSheet("Add to week")).toExist();
      yield* play.change(date, thursday.date);
      yield* play.click(inSheet("Replace"));
      yield* play.expect(status).toHaveText("Planned");
      expect(server.runs).toMatchObject([
        { id: "plan-thu", revision: 3, source: { type: "saved", workoutId: six.id } },
      ]);
    }),
  );

  builderTest(
    "keeps its base revision, so a retry after a change elsewhere is a conflict",
    { runs: [thursday] },
    (play, server, api) =>
      Effect.gen(function* () {
        yield* play.click(savedCard);
        yield* play.click(button("Schedule"));
        yield* play.change(date, thursday.date);
        server.next = "fails";
        server.runs = [{ ...thursday, revision: 3 }];
        yield* play.click(inSheet("Replace"));
        yield* play.click(inSheet("Retry"));
        yield* play
          .expect(Locator.inside(sheet, HtmlLocator.role("alert")))
          .toHaveText("Changed elsewhere");
        const [first, second] = Arr.map(posted(api), ({ body }) => body);
        expect(second).toBe(first);
        expect(server.runs).toStrictEqual([{ ...thursday, revision: 3 }]);
      }),
  );

  builderTest(
    "says so when another tab changed the replaced run, and replaces it with a second press",
    { runs: [thursday] },
    (play, server, api) =>
      Effect.gen(function* () {
        yield* play.click(savedCard);
        yield* play.click(button("Schedule"));
        yield* play.change(date, thursday.date);
        yield* play.expect(inSheet("Replace")).toExist();
        server.runs = [{ ...thursday, revision: 3 }];
        yield* refresh;
        yield* play.click(inSheet("Replace"));
        yield* play
          .expect(Locator.inside(sheet, HtmlLocator.role("alert")))
          .toHaveText("Changed elsewhere");
        expect(posted(api)).toHaveLength(0);
        yield* play.click(inSheet("Replace"));
        yield* play.expect(status).toHaveText("Planned");
        expect(server.runs).toMatchObject([{ id: "plan-thu", revision: 4 }]);
      }),
  );

  builderTest(
    "can go in the week after a lost answer and a removal in another tab",
    {},
    (play, server) =>
      Effect.gen(function* () {
        yield* play.click(savedCard);
        yield* play.click(button("Schedule"));
        yield* play.expect(inSheet("Add to week")).toExist();
        server.next = "loses the answer";
        server.reads = false;
        yield* play.click(inSheet("Add to week"));
        yield* play.expect(Locator.inside(sheet, HtmlLocator.role("alert"))).toExist();
        keepRuns(server, []);
        server.reads = true;
        yield* refresh;
        yield* play.click(inSheet("Retry"));
        yield* play.click(inSheet("Add to week"));
        yield* play.expect(status).toHaveText("Planned");
        expect(server.runs).toHaveLength(1);
      }),
  );

  builderTest(
    "stays one run when the runner cancels during the write and plans again",
    {},
    (play, server) =>
      Effect.gen(function* () {
        yield* play.click(savedCard);
        yield* play.click(button("Schedule"));
        server.next = "waits";
        yield* play.click(inSheet("Add to week"));
        yield* play
          .expect(Locator.inside(sheet, Locator.tag("fieldset")))
          .toHaveAttribute("disabled", "");
        yield* play.click(inSheet("Cancel"));
        yield* play.expect(button("Schedule")).toHaveAttribute("disabled", "");
        yield* TestClock.adjust("1 second");
        yield* play.click(button("Schedule"));
        yield* play.expect(inSheet("Replace")).toExist();
        yield* play.click(inSheet("Replace"));
        yield* play.expect(status).toHaveText("Planned");
        expect(server.runs).toHaveLength(1);
      }),
  );
});

describe("the time zone of the runner", () => {
  const server = planServer([], [six]);
  // 22 December 02:00 in UTC is still 21 December in Los Angeles.
  let settings = sampleSettings;
  const api = apiRoutes({
    ...prepareRoutes,
    ...server.routes,
    "/settings": () => ({ status: 200, body: { version: 1, settings } }),
    "PATCH /settings": () => {
      settings = { ...settings, timeZone: "America/Los_Angeles" };
      return { status: 200, body: { version: 1, settings } };
    },
  });
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: "/prepare" }),
    AtomRegistry.layer,
    api.layer,
    Layer.succeed(DeviceTimeZone, "America/Los_Angeles"),
  ).pipe(Layer.provideMerge(TestHost.layer()));
  layer(services, { buildPerTest: true })((it) => {
    it.effect("goes to the settings one time, and gives today on the prepare page", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.UTC(2026, 11, 22, 7, 58));
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
        yield* play.click(button("Schedule"));
        yield* play.expect(date).toHaveValue("2026-12-21");
        yield* play.expect(date).toHaveAttribute("min", "2026-12-21");
        yield* TestClock.adjust("3 minutes");
        yield* play.expect(date).toHaveValue("2026-12-22");
        expect(
          Arr.map(sent(api, "PATCH"), ({ url, body }) => [Str.endsWith("/settings")(url), body]),
        ).toStrictEqual([[true, '{"timeZone":"America/Los_Angeles"}']]);
      }),
    );
  });
});

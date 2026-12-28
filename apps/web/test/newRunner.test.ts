/** The start of a new runner: the three first steps, the start CP with its power source, and the first CP test. */
import { describe, expect, it, layer } from "@effect/vitest";
import type { RunSummary } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { AppRoute } from "../src/app/routes.ts";
import { addDays } from "../src/app/plan.ts";
import { cpEfforts } from "../src/app/startCp.ts";
import {
  type Answer,
  type ApiFake,
  apiRoutes,
  bodiesOf,
  pending,
  prepareRoutes,
  sampleRun,
  sampleSessions,
  sampleSettings,
  sent,
} from "./apiFake.ts";
import { plannedRun, type PlanServer, planServer, workoutOf } from "./planFake.ts";

const TODAY = "2026-12-22";

const link = (name: string) => HtmlLocator.role("link", { name });
const button = (name: string) => HtmlLocator.role("button", { name });
const region = (name: string) => HtmlLocator.role("region", { name });
const steps = HtmlLocator.role("list", { name: "Getting started" });
const progress = Locator.attr("data-start-progress", "true");
const start = region("Start CP");
const inStart = (target: Locator.Locator) => Locator.inside(start, target);
const efforts = inStart(HtmlLocator.role("table", { name: "Efforts in 90 days" }));

const ok = (body: unknown): Answer => ({ status: 200, body });
const down: Answer = {
  status: 500,
  body: { _tag: "@leveret/contract/InternalError", message: "Internal error." },
};

const cpTest = plannedRun("test", "2026-12-30", "cp-test");
const scheduledAnswer = (scheduled: PlanServer["runs"]): Answer =>
  ok({ version: 1, today: TODAY, timeZone: "UTC", runs: scheduled });

const runWithPowers = (
  id: string,
  localDate: string,
  powers: ReadonlyArray<readonly [number, number]>,
  change: Partial<RunSummary> = {},
): RunSummary => ({
  ...sampleRun,
  id,
  localDate,
  startedAt: Date.parse(`${localDate}T08:00:00Z`),
  bestPowers: Arr.map(powers, ([durationSec, watts]) => ({ durationSec, watts })),
  ...change,
});

interface Runner {
  readonly url: string;
  readonly runs?: ReadonlyArray<RunSummary>;
  readonly settings?: Partial<UserSettings>;
  readonly watch?: boolean;
  readonly cpWatts?: number;
  readonly scheduled?: PlanServer["runs"];
  readonly answers?: Readonly<Record<string, Answer | ReadonlyArray<Answer>>>;
}

const openApp = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
  return yield* HtmlPlay.make(App, Router.props(AppRoute));
});

type Play = Effect.Success<typeof openApp>;

const pageTest = <E>(
  name: string,
  runner: Runner,
  test: (
    play: Play,
    context: { readonly server: PlanServer; readonly api: ApiFake },
  ) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
): void => {
  const server = planServer(runner.scheduled ?? []);
  const settings = { ...sampleSettings, ...runner.settings };
  const api = apiRoutes({
    ...prepareRoutes,
    ...server.routes,
    "/runs": ok({ version: 1, runs: runner.runs ?? [] }),
    "/fitness": ok({
      version: 1,
      latestCpWatts: runner.cpWatts ?? null,
      series: [],
      cpHistory: [],
    }),
    "/settings": ok({ version: 1, settings }),
    "/account/sessions": ok({
      version: 1,
      sessions: Arr.filter(
        sampleSessions,
        ({ scope }) => scope !== "watch" || runner.watch === true,
      ),
    }),
    ...runner.answers,
  });
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: runner.url }),
    AtomRegistry.layer,
    api.layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));
  layer(services, { buildPerTest: true })((scoped) => {
    scoped.effect(name, () => Effect.flatMap(openApp, (play) => test(play, { server, api })));
  });
};

describe("cpEfforts", () => {
  it("gives the best power at each duration of the fit, and none for a missing one", () => {
    const easy = runWithPowers("easy", "2026-12-10", [
      [180, 240],
      [300, 230],
      [1200, 220],
    ]);
    const reps = runWithPowers("reps", "2026-12-12", [[180, 310]]);
    const { efforts: found, refusal } = cpEfforts([easy, reps]);
    expect(Arr.map(found, ({ seconds, watts, run }) => [seconds, watts, run?.id])).toStrictEqual([
      [180, 310, "reps"],
      [300, 230, "easy"],
      [720, null, undefined],
    ]);
    expect(refusal).toBeNull();
  });

  it("leaves out a run of more than 90 days before the newest run", () => {
    const old = runWithPowers("old", "2026-09-10", [[180, 330]]);
    const edge = runWithPowers("edge", "2026-09-22", [[300, 280]]);
    const newest = runWithPowers("newest", "2026-12-21", [[720, 250]]);
    expect(Arr.map(cpEfforts([old, edge, newest]).efforts, ({ watts }) => watts)).toStrictEqual([
      null,
      280,
      250,
    ]);
  });

  it("tells why three efforts give no fit", () => {
    const flat = runWithPowers("flat", TODAY, [
      [180, 201],
      [300, 201],
      [720, 200],
    ]);
    expect(cpEfforts([flat]).refusal).toBe("Power too even");
    const uneven = runWithPowers("uneven", TODAY, [
      [180, 400],
      [300, 250],
      [720, 290],
    ]);
    expect(cpEfforts([uneven]).refusal).toMatch(/^Fit error [\d.]+%, limit 5%$/u);
  });

  it("has no refusal for efforts that fit", () => {
    const fit = runWithPowers("fit", TODAY, [
      [180, 350],
      [300, 310],
      [720, 275],
    ]);
    expect(cpEfforts([fit]).refusal).toBeNull();
  });
});

describe("the first steps on the runs page", () => {
  pageTest("starts at 0 of 3 with an action for each step", { url: "/runs" }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(HtmlLocator.role("heading", { name: "No runs yet" })).toExist();
      yield* play.expect(progress).toHaveText("0 of 3");
      const inSteps = (name: string) => Locator.inside(steps, link(name));
      yield* play.expect(inSteps("Import FIT files")).toHaveAttribute("href", "/import");
      yield* play.expect(inSteps("Pair Watch")).toHaveAttribute("href", "/watch");
      yield* play.expect(inSteps("Enter start CP")).toHaveAttribute("href", "/fitness");
      yield* play
        .expect(inSteps("Schedule CP test"))
        .toHaveAttribute("href", "/plan?workout=cp-test");
    }),
  );

  pageTest("counts a paired Watch", { url: "/runs", watch: true }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(progress).toHaveText("1 of 3");
      yield* play.expect(steps).toHaveText(/Pair your WatchDoneApple Watch/u);
      yield* play.expect(link("Pair Watch")).toBeAbsent();
    }),
  );

  pageTest(
    "counts a scheduled CP test with its day",
    { url: "/runs", scheduled: [plannedRun("test", "2026-12-30", "cp-test")] },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(progress).toHaveText("1 of 3");
        yield* play.expect(link("CP test, 30 Dec")).toHaveAttribute("href", "/plan");
        yield* play.expect(link("Schedule CP test")).toBeAbsent();
      }),
  );

  pageTest(
    "does not count a skipped CP test or another workout",
    {
      url: "/runs",
      scheduled: [
        plannedRun("test", "2026-12-30", "cp-test", { status: "skipped" }),
        plannedRun("easy", "2026-12-29", "easy"),
      ],
    },
    (play) => play.expect(progress).toHaveText("0 of 3"),
  );

  pageTest(
    "does not count a done CP test or another test",
    {
      url: "/runs",
      scheduled: [
        plannedRun("done", TODAY, "cp-test", { status: "done", runId: "run" }),
        plannedRun("5k", "2026-12-29", "easy", {
          source: { type: "saved", workoutId: "saved-5k" },
          workout: { ...workoutOf("easy"), family: "test" },
        }),
      ],
    },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(progress).toHaveText("0 of 3");
        yield* play.expect(link("Schedule CP test")).toExist();
      }),
  );

  pageTest(
    "counts a start CP with its power source",
    {
      url: "/runs",
      settings: { cpMode: "manual", manualCpWatts: 280, manualCpSource: "pod" },
    },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(progress).toHaveText("1 of 3");
        yield* play.expect(steps).toHaveText(/280 W, Pod/u);
      }),
  );

  pageTest(
    "gives no count while a read has no answer",
    { url: "/runs", answers: { "/account/sessions": pending } },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(steps).toExist();
        yield* play.expect(progress).toBeAbsent();
        yield* play.expect(link("Pair Watch")).toBeAbsent();
      }),
  );

  pageTest(
    "reads a failed step again on Retry",
    {
      url: "/runs",
      answers: { "/account/sessions": [down, ok({ version: 1, sessions: sampleSessions })] },
    },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(Locator.text("Not loaded")).toExist();
        yield* play.expect(progress).toBeAbsent();
        yield* play.click(button("Retry"));
        yield* play.expect(progress).toHaveText("1 of 3");
      }),
  );

  const easy = runWithPowers("easy", TODAY, [[60, 300]]);
  pageTest(
    "stays above the runs of a runner without a CP",
    { url: "/runs", runs: [easy] },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(progress).toHaveText("1 of 3");
        yield* play.expect(link("Import FIT files")).toBeAbsent();
        yield* play.expect(HtmlLocator.role("search", { name: "Filter runs" })).toExist();
      }),
  );

  const missing: Readonly<Record<string, Answer>> = {
    "/fitness": ok({ version: 1, latestCpWatts: null, series: [], cpHistory: [] }),
    "/settings": ok({ version: 1, settings: sampleSettings }),
  };
  for (const [path, answer] of Rec.toEntries(missing)) {
    pageTest(
      `shows Retry above the runs after a failed read of ${path}`,
      { url: "/runs", runs: [easy], answers: { [path]: [down, answer] } },
      (play) =>
        Effect.gen(function* () {
          yield* play.expect(HtmlLocator.role("search", { name: "Filter runs" })).toExist();
          yield* play.expect(Locator.text("Not loaded")).toExist();
          yield* play.click(button("Retry"));
          yield* play.expect(progress).toHaveText("1 of 3");
          yield* play.expect(Locator.text("Not loaded")).toBeAbsent();
        }),
    );
  }

  pageTest(
    "goes away when the three steps are done",
    {
      url: "/runs",
      runs: [easy],
      watch: true,
      scheduled: [plannedRun("test", "2026-12-30", "cp-test")],
    },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(HtmlLocator.role("search", { name: "Filter runs" })).toExist();
        yield* play.expect(steps).toBeAbsent();
      }),
  );

  pageTest(
    "is not there with a CP",
    { url: "/runs", runs: [easy], cpWatts: 288 },
    (play, { api }) =>
      Effect.gen(function* () {
        yield* play.expect(HtmlLocator.role("search", { name: "Filter runs" })).toExist();
        yield* play.expect(steps).toBeAbsent();
        expect(
          Arr.filter(sent(api, "GET"), ({ url }) => Str.endsWith("/account/sessions")(url)),
        ).toStrictEqual([]);
      }),
  );
});

describe("the start CP on the fitness page", () => {
  const watts = inStart(HtmlLocator.label("Critical power W"));
  const save = inStart(button("Save start CP"));
  const patched = (cpWatts: number, source: "pod" | "watch") => ({
    "PATCH /settings": ok({
      version: 1,
      settings: {
        ...sampleSettings,
        cpMode: "manual",
        manualCpWatts: cpWatts,
        manualCpSource: source,
        changeSeq: 7,
      },
    }),
  });

  pageTest("has the three ways to a CP and the missing efforts", { url: "/fitness" }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(inStart(link("Import runs"))).toHaveAttribute("href", "/import");
      yield* play
        .expect(inStart(link("Schedule CP test")))
        .toHaveAttribute("href", "/plan?workout=cp-test");
      yield* play.expect(inStart(Locator.text("0 of 3 efforts in 90 days"))).toExist();
      yield* play.expect(efforts).toHaveText(/3 minMissing5 minMissing12 minMissing$/u);
    }),
  );

  pageTest(
    "shows the efforts that the runs have",
    {
      url: "/fitness",
      runs: [
        runWithPowers("reps", "2026-12-12", [[180, 310]], { family: "reps" }),
        runWithPowers("easy", "2026-12-14", [[300, 230]], { family: "easy" }),
      ],
    },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(inStart(Locator.text("2 of 3 efforts in 90 days"))).toExist();
        yield* play
          .expect(efforts)
          .toHaveText(/3 minReps, 12 Dec3105 minEasy, 14 Dec23012 minMissing$/u);
      }),
  );

  pageTest(
    "stores the CP in manual mode with its power source",
    { url: "/fitness", answers: patched(280, "pod") },
    (play, { api }) =>
      Effect.gen(function* () {
        yield* play.type(watts, "280");
        yield* play.click(inStart(button("Pod")));
        yield* play.click(save);
        yield* play.expect(inStart(Locator.text("Saved"))).toExist();
        expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
          { cpMode: "manual", manualCpWatts: 280, manualCpSource: "pod", baseChangeSeq: 6 },
        ]);
        yield* play
          .expect(HtmlLocator.role("group", { name: "Critical power" }))
          .toHaveText(/280WPodManual/u);
      }),
  );

  pageTest(
    "reads the runs again after a save, because the server gives them the new CP",
    { url: "/fitness", answers: patched(280, "pod") },
    (play, { api }) =>
      Effect.gen(function* () {
        const reads = () =>
          Arr.filter(sent(api, "GET"), ({ url }) => Str.endsWith("/runs")(url)).length;
        yield* play.type(watts, "280");
        yield* play.click(inStart(button("Pod")));
        const before = reads();
        yield* play.click(save);
        yield* play.expect(inStart(Locator.text("Saved"))).toExist();
        expect(reads()).toBeGreaterThan(before);
      }),
  );

  pageTest(
    "offers no CP test while the planned runs load",
    { url: "/fitness", answers: { "/scheduled-runs": pending } },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(inStart(link("Import runs"))).toExist();
        yield* play.expect(inStart(link("Schedule CP test"))).toBeAbsent();
        yield* play.expect(inStart(button("Retry"))).toBeAbsent();
      }),
  );

  pageTest(
    "reads the planned runs again on Retry",
    { url: "/fitness", answers: { "/scheduled-runs": [down, scheduledAnswer([cpTest])] } },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(inStart(Locator.text("Not loaded"))).toExist();
        yield* play.expect(inStart(link("Schedule CP test"))).toBeAbsent();
        yield* play.click(inStart(button("Retry")));
        yield* play.expect(inStart(link("Open in plan"))).toHaveAttribute("href", "/plan");
        yield* play.expect(inStart(Locator.text("Wed 30 Dec"))).toExist();
        yield* play.expect(inStart(Locator.text("Not loaded"))).toBeAbsent();
      }),
  );

  pageTest(
    "reads the settings again on Retry",
    {
      url: "/fitness",
      answers: { "/settings": [down, ok({ version: 1, settings: sampleSettings })] },
    },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(save).toBeDisabled();
        yield* play.click(inStart(button("Retry")));
        yield* play.expect(save).toBeDisabled(false);
        yield* play.expect(inStart(link("Schedule CP test"))).toExist();
      }),
  );

  pageTest(
    "reads the runs again on Retry",
    { url: "/fitness", answers: { "/runs": [down, ok({ version: 1, runs: [] })] } },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(efforts).toBeAbsent();
        yield* play.click(inStart(button("Retry")));
        yield* play.expect(efforts).toExist();
      }),
  );

  const sourceError = inStart(Locator.className("rr-field-error"));

  pageTest("asks for a power source", { url: "/fitness" }, (play, { api }) =>
    Effect.gen(function* () {
      yield* play.type(watts, "280");
      yield* play.click(save);
      yield* play.expect(sourceError).toHaveText("Choose Pod or Watch");
      const source = inStart(HtmlLocator.role("group", { name: "Power source" }));
      yield* play
        .expect(source)
        .toHaveAttribute("aria-describedby", play.root.get(sourceError).attrs?.["id"]);
      expect(play.root.get(watts).attrs?.["aria-invalid"]).toBeUndefined();
      expect(sent(api, "PATCH")).toStrictEqual([]);
    }),
  );

  for (const text of ["", "49", "1001", "abc", "49.5", "1000.4", "0x100", "1e2"]) {
    pageTest(`refuses "${text}" watts`, { url: "/fitness" }, (play, { api }) =>
      Effect.gen(function* () {
        yield* play.type(watts, text);
        yield* play.click(inStart(button("Watch")));
        yield* play.click(save);
        yield* play.expect(inStart(HtmlLocator.role("alert"))).toHaveText("Use 50 to 1000 W");
        yield* play.expect(watts).toHaveAttribute("aria-invalid", "true");
        yield* play
          .expect(watts)
          .toHaveAttribute(
            "aria-describedby",
            play.root.get(Locator.className("rr-field-error")).attrs?.["id"],
          );
        expect(sent(api, "PATCH")).toStrictEqual([]);
      }),
    );
  }

  pageTest(
    "keeps the typed CP after a failed save",
    { url: "/fitness", answers: { "PATCH /settings": down } },
    (play) =>
      Effect.gen(function* () {
        yield* play.type(watts, "280");
        yield* play.click(inStart(button("Watch")));
        yield* play.click(save);
        yield* play.expect(inStart(HtmlLocator.role("alert"))).toHaveText(/^Not saved/u);
        yield* play.expect(watts).toHaveValue("280");
      }),
  );

  pageTest(
    "gives no effort count until the runs load",
    { url: "/fitness", answers: { "/runs": pending } },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(start).toExist();
        yield* play.expect(efforts).toBeAbsent();
        yield* play.expect(inStart(Locator.text("0 of 3 efforts in 90 days"))).toBeAbsent();
      }),
  );

  pageTest("is not there with a fitted CP", { url: "/fitness", cpWatts: 288 }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(region("Critical power history")).toExist();
      yield* play.expect(start).toBeAbsent();
    }),
  );
});

describe("Schedule CP test", () => {
  const dialog = HtmlLocator.role("dialog");
  const inDialog = (target: Locator.Locator) => Locator.inside(dialog, target);

  pageTest(
    "opens the sheet with the CP test on the first free day and stores it",
    { url: "/plan?workout=cp-test", scheduled: [plannedRun("a", TODAY, "easy")] },
    (play, { server }) =>
      Effect.gen(function* () {
        yield* play.expect(inDialog(HtmlLocator.label("Date"))).toHaveValue("2026-12-23");
        yield* play.click(inDialog(button("Plan run")));
        yield* play.expect(inDialog(button("Plan run"))).toBeAbsent();
        expect(
          Arr.map(
            Arr.filter(server.runs, ({ id }) => id !== "a"),
            ({ date, source }) => [date, source],
          ),
        ).toStrictEqual([["2026-12-23", { type: "template", templateId: "cp-test", values: {} }]]);
      }),
  );

  pageTest(
    "leaves the date open when each day of the next 4 weeks has a run",
    {
      url: "/plan?workout=cp-test",
      scheduled: Arr.makeBy(28, (offset) =>
        plannedRun(`run-${offset}`, addDays(TODAY, offset), "easy"),
      ),
    },
    (play) =>
      Effect.gen(function* () {
        const date = inDialog(HtmlLocator.label("Date"));
        yield* play.expect(date).toHaveValue("");
        yield* play.expect(inDialog(Locator.text("No free day in 4 weeks"))).toExist();
        yield* play.expect(date).toHaveAttribute("aria-describedby", "run-date-note");
        yield* play.expect(inDialog(button("Plan run"))).toBeDisabled();
        yield* play.expect(inDialog(button("Replace"))).toBeAbsent();
      }),
  );

  pageTest(
    "opens an easy run for a workout that does not exist",
    { url: "/plan?workout=gone" },
    (play, { server }) =>
      Effect.gen(function* () {
        yield* play.click(inDialog(button("Plan run")));
        yield* play.expect(inDialog(button("Plan run"))).toBeAbsent();
        expect(Arr.map(server.runs, ({ workout }) => workout.family)).toStrictEqual(["easy"]);
      }),
  );
});

describe("No CP", () => {
  pageTest(
    "links from the week card to the start CP",
    {
      url: "/plan",
      answers: {
        "/scheduled-runs": ok({ version: 1, today: TODAY, timeZone: "UTC", runs: [] }),
      },
    },
    (play) =>
      play
        .expect(Locator.inside(region("Weekly calendar"), link("No CP")))
        .toHaveAttribute("href", "/fitness"),
  );
});

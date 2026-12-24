import { describe, expect, layer } from "@effect/vitest";
import { UpdateSettingsRequest } from "@leveret/contract/Settings";
import { palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestFiles } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { AppRoute } from "../src/app/routes.ts";
import { numberText } from "../src/app/format.ts";
import { criticalPowerFit } from "../src/app/runStats.ts";
import {
  apiRoutes,
  bodiesOf,
  gpsDetail,
  gpsRoutes,
  gpsRun,
  pending,
  prepareRoutes,
  samplePlan,
  sampleRecords,
  sampleSettings,
  sent,
  urlsOf,
} from "./apiFake.ts";
import { chart, chartHost, chartKey, dragSlots, mouse, pointerAt } from "./chartInput.ts";
import { seasonRoutes, seasonRuns } from "./seasonFake.ts";

const decodePatch = Schema.decodeEffect(Schema.fromJsonString(UpdateSettingsRequest));

/** What the entry module provides, and a fake of the browser downloads. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    api,
    TestFiles.layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(chartHost), Layer.provideMerge(TestHost.layer()));

describe("the range inspector of a run review", () => {
  const lost = apiRoutes({ ...prepareRoutes, ...gpsRoutes, "POST /stretches": pending });

  layer(appTest(`/runs/${gpsRun.id}`, lost.layer), { buildPerTest: true })("a lost save", (it) => {
    it.effect("can be sent again after the runner left the page and came back", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const router = yield* Router.Router;
        yield* dragSlots(play, 10, 50);
        yield* play.click(HtmlLocator.role("button", { name: "Save as stretch" }));
        yield* play.type(HtmlLocator.label("Name"), "Dike climb");
        yield* play.click(HtmlLocator.role("button", { name: "Save stretch" }));
        yield* play.expect(HtmlLocator.role("button", { name: "Saving" })).toExist();
        yield* router.navigate(AppRoute.Runs.href());
        yield* play.click(HtmlLocator.role("button", { name: "Leave" }));
        yield* router.back;
        yield* TestClock.adjust("1 second");
        yield* play.expect(HtmlLocator.role("alert")).toHaveText("No answer");
        yield* play.click(HtmlLocator.role("button", { name: "Save stretch" }));
        const [first, second] = yield* bodiesOf(sent(lost, "POST"));
        expect(first).toMatchObject({ id: expect.any(String), name: "Dike climb" });
        expect(second).toStrictEqual(first);
      }),
    );
  });

  const slow = apiRoutes({ ...prepareRoutes, ...gpsRoutes, "POST /stretches": pending });

  layer(appTest(`/runs/${gpsRun.id}`, slow.layer), { buildPerTest: true })("a slow save", (it) => {
    it.effect("keeps the stretch as sent until its answer", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const name = HtmlLocator.label("Name");
        yield* dragSlots(play, 10, 50);
        yield* play.click(HtmlLocator.role("button", { name: "Save as stretch" }));
        yield* play.type(name, "Dike climb");
        yield* play.click(HtmlLocator.role("button", { name: "Save stretch" }));
        yield* play.type(name, "Dike");
        yield* play.expect(name).toHaveValue("Dike climb");
      }),
    );
  });

  const api = apiRoutes({ ...prepareRoutes, ...gpsRoutes });

  layer(appTest(`/runs/${gpsRun.id}`, api.layer), { buildPerTest: true })("/runs/:runId", (it) => {
    it.effect("lets a finger pan the chart until the toggle gives the swipe to a selection", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const toggle = HtmlLocator.role("button", { name: "Select range" });
        const body = Locator.attr("data-touch");
        yield* play.expect(toggle).toHaveAttribute("aria-pressed", "false");
        yield* play.expect(body).toHaveAttribute("data-touch", "pan");

        yield* play.click(toggle);
        yield* play.expect(toggle).toHaveAttribute("aria-pressed", "true");
        yield* play.expect(body).toHaveAttribute("data-touch", "select");

        // A tap selects nothing, so the toggle stays on. A finished drag turns it off.
        const slot = Locator.attr("data-slot", "10");
        yield* play.fire(slot, "pointerdown", pointerAt(0.1, "touch"));
        yield* play.fire(slot, "pointerup", pointerAt(0.1, "touch"));
        yield* play.expect(toggle).toHaveAttribute("aria-pressed", "true");
        yield* dragSlots(play, 10, 50);
        yield* play.expect(HtmlLocator.role("region", { name: "Selected range" })).toExist();
        yield* play.expect(toggle).toHaveAttribute("aria-pressed", "false");
        yield* play.expect(body).toHaveAttribute("data-touch", "pan");
      }),
    );

    it.effect("selects a range with a drag and shows its numbers and its part of the route", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const strip = HtmlLocator.role("region", { name: "Selected range" });
        yield* play.expect(strip).toBeAbsent();
        expect(play.root.all(Locator.attr("data-highlight"))).toHaveLength(0);

        // 300 samples give 160 slots: slot 10 reads second 19 and slot 50 second 94.
        yield* dragSlots(play, 10, 50);

        yield* play.expect(strip).toHaveAttribute("data-range", "19-94");
        const cell = (name: string) =>
          Locator.inside(strip, Locator.inside(Locator.tag("div"), Locator.text(name)));
        yield* play.expect(cell("Time")).toExist();
        yield* play.expect(cell("Efficiency")).toExist();
        yield* play.expect(Locator.inside(strip, Locator.text("1.82"))).toExist();
        yield* play.expect(Locator.inside(strip, Locator.text("0:19 to 1:34"))).toExist();
        yield* play.expect(Locator.inside(strip, Locator.text("1:15"))).toExist();
        yield* play.expect(Locator.inside(strip, Locator.text("0.25"))).toExist();
        yield* play.expect(Locator.inside(strip, Locator.text("254"))).toExist();
        yield* play.expect(Locator.inside(strip, Locator.text("140"))).toExist();
        yield* play.expect(Locator.inside(strip, Locator.text("5:00"))).toExist();
        yield* play.expect(Locator.inside(strip, Locator.text("180"))).toExist();
        yield* play.expect(Locator.attr("data-selection", "19-94")).toExist();
        yield* play.expect(Locator.attr("data-highlight")).toExist();
        const casing = play.root.all(
          Locator.inside(Locator.attr("data-highlight"), Locator.tag("path")),
        );
        expect(Arr.map(casing, (path) => path.attrs?.["stroke"])).toStrictEqual([
          palette.deepHeather,
          palette.paper,
        ]);
        expect(Arr.map(casing, (path) => path.attrs?.["stroke-opacity"])).toStrictEqual([
          undefined,
          undefined,
        ]);
        yield* play.fire(strip, "keydown", chartKey("Escape"));
        yield* play.expect(strip).toBeAbsent();
        expect(play.root.all(Locator.attr("data-highlight"))).toHaveLength(0);
      }),
    );

    it.effect("selects both ends of a range with the keys of the chart and clears it", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const strip = HtmlLocator.role("region", { name: "Selected range" });
        yield* play.fire(chart, "keydown", chartKey("Home"));
        yield* play.expect(strip).toBeAbsent();
        yield* play.fire(chart, "keydown", chartKey("End", true));
        yield* play.expect(strip).toHaveAttribute("data-range", "0-299");
        yield* play.fire(chart, "keydown", chartKey("ArrowLeft", true));
        yield* play.expect(strip).toHaveAttribute("data-range", "0-297");
        yield* play.click(Locator.inside(strip, HtmlLocator.role("button", { name: "Clear" })));
        yield* play.expect(strip).toBeAbsent();
      }),
    );

    it.effect("opens the strip below the chart, so a drag does not move the chart", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* dragSlots(play, 10, 50);
        const page = play.root.get(Locator.className("rr-review"));
        const order = Arr.map(
          Locator.all(page, Locator.attr("class")),
          (node) => node.attrs?.["class"] ?? "",
        );
        const parts = Arr.filter(
          Arr.map(order, (name) =>
            Str.includes("rr-selection")(name)
              ? "strip"
              : Str.includes("rr-chart-hit")(name)
                ? "chart"
                : null,
          ),
          (part) => part !== null,
        );
        expect(Arr.dedupe(parts)).toStrictEqual(["chart", "strip"]);
      }),
    );

    it.effect("keeps the chart and its focus in place when a keyboard range appears", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const strip = HtmlLocator.role("region", { name: "Selected range" });
        const slots = play.root.get(Locator.attr("data-slot", "10"));
        const svg = play.root.get(chart);
        yield* play.focus(chart);
        yield* play.fire(chart, "keydown", chartKey("Home"));
        yield* play.fire(chart, "keydown", chartKey("End", true));
        yield* play.expect(strip).toHaveAttribute("data-range", "0-299");
        yield* play.expect(chart).toBeFocused();
        expect(play.root.get(chart)).toBe(svg);
        expect(play.root.get(Locator.attr("data-slot", "10"))).toBe(slots);

        yield* play.press("Escape");
        yield* play.expect(strip).toBeAbsent();
        yield* play.expect(chart).toBeFocused();

        const slot = play.root.get(Locator.attr("data-slot", "20"));
        yield* play.fire(Locator.attr("data-slot", "10"), "pointerenter", mouse);
        yield* play.expect(Locator.attr("data-crosshair")).toExist();
        expect(play.root.get(Locator.attr("data-slot", "20"))).toBe(slot);
      }),
    );

    it.effect("opens the stretch sheet with the focus in its name field", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* dragSlots(play, 10, 50);
        yield* play.click(HtmlLocator.role("button", { name: "Save as stretch" }));
        yield* play.expect(HtmlLocator.role("region", { name: "Save as stretch" })).toExist();
        yield* play.expect(HtmlLocator.label("Name")).toBeFocused();
        yield* play
          .expect(HtmlLocator.role("region", { name: "Selected range" }))
          .toHaveAttribute("data-sheet", "open");
      }),
    );

    it.effect("asks before the runner leaves a stretch without a save", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const router = yield* Router.Router;
        yield* dragSlots(play, 10, 50);
        yield* play.click(HtmlLocator.role("button", { name: "Save as stretch" }));
        yield* play.type(HtmlLocator.label("Name"), "Dike climb");
        yield* router.navigate(AppRoute.Runs.href());
        const question = HtmlLocator.role("dialog", { name: "Unsaved changes" });
        yield* play.click(Locator.inside(question, HtmlLocator.role("button", { name: "Stay" })));
        yield* play.click(HtmlLocator.role("button", { name: "Save stretch" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved: Water tower climb");
        yield* router.navigate(AppRoute.Runs.href());
        yield* play.expect(question).toBeAbsent();
        yield* play.expect(HtmlLocator.role("heading", { name: "Runs", level: 1 })).toExist();
      }),
    );

    it.effect("saves a range as a stretch with its distance, climb and source", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* dragSlots(play, 10, 50);
        yield* play.click(HtmlLocator.role("button", { name: "Save as stretch" }));
        const sheet = HtmlLocator.role("region", { name: "Save as stretch" });
        yield* play.expect(sheet).toExist();
        expect(HtmlLocator.value(play.root.get(HtmlLocator.label("Distance (km)")))).toBe("0.25");
        expect(HtmlLocator.value(play.root.get(HtmlLocator.label("Gain (m)")))).toBe("6");

        yield* play.click(HtmlLocator.role("button", { name: "Save stretch" }));
        yield* play.expect(HtmlLocator.role("alert")).toHaveText("Enter a name.");
        expect(Arr.drop(sent(api, "POST"), before)).toStrictEqual([]);

        yield* play.type(HtmlLocator.label("Name"), "Dike climb");
        yield* play.click(HtmlLocator.role("button", { name: "Save stretch" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved: Water tower climb");
        const link = play.root.get(HtmlLocator.role("link", { name: "Open Stretches in Prepare" }));
        expect(link.attrs?.["href"]).toBe("/prepare?tab=stretches");
        const posts = Arr.drop(sent(api, "POST"), before);
        expect(urlsOf(posts)).toStrictEqual(["http://api.test/stretches"]);
        expect(yield* bodiesOf(posts)).toStrictEqual([
          {
            id: expect.any(String),
            name: "Dike climb",
            distanceM: 250,
            elevationGainM: 6,
            avgGradePct: 3,
            source: { runId: gpsRun.id, startSec: 19, endSec: 94 },
          },
        ]);
        yield* play.click(HtmlLocator.role("button", { name: "Close" }));
        yield* play.expect(sheet).toBeAbsent();
      }),
    );

    it.effect("downloads the GPS track of the run as a GPX file", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Export GPX" }));
        yield* TestHost.settle;
        const files = yield* TestFiles.downloads;
        expect(Arr.map(files, (file) => file.name)).toStrictEqual(["2026-10-15-dike-tower.gpx"]);
        const [file] = files;
        const text = file === undefined ? "" : yield* Effect.promise(() => file.text());
        expect(text).toContain("<name>Dike &amp; tower</name>");
        expect(Str.split("<trkpt ")(text).length - 1).toBe(300);
      }),
    );
  });
});

describe("the GPX file of an edited run", () => {
  const edited = { ...gpsRun, title: "Evening run", changeSeq: gpsRun.changeSeq + 1 };
  const api = apiRoutes({
    ...prepareRoutes,
    ...gpsRoutes,
    [`GET /runs/${gpsRun.id}`]: [{ status: 200, body: gpsDetail }, pending],
    [`PATCH /runs/${gpsRun.id}`]: { status: 200, body: { version: 1, run: edited } },
  });

  layer(appTest(`/runs/${gpsRun.id}`, api.layer), { buildPerTest: true })("/runs/:runId", (it) => {
    it.effect("has the saved title before the page has read the run again", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Edit run" }));
        yield* play.type(HtmlLocator.label("Title"), "Evening run");
        yield* play.click(HtmlLocator.role("button", { name: "Save changes" }));
        yield* play.click(HtmlLocator.role("button", { name: "Export GPX" }));
        yield* TestHost.settle;
        const files = yield* TestFiles.downloads;
        expect(Arr.map(files, (file) => file.name)).toStrictEqual(["2026-10-15-evening-run.gpx"]);
      }),
    );
  });
});

describe("the GPX file of a trimmed run", () => {
  const detail = { ...gpsDetail, trim: { startSec: 723, endSec: 1023 }, canRestore: true };
  const api = apiRoutes({
    ...prepareRoutes,
    ...gpsRoutes,
    [`/runs/${gpsRun.id}`]: { status: 200, body: detail },
  });

  layer(appTest(`/runs/${gpsRun.id}`, api.layer), { buildPerTest: true })("/runs/:runId", (it) => {
    it.effect("gives each point the clock time at which the runner was there", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Export GPX" }));
        yield* TestHost.settle;
        const [file] = yield* TestFiles.downloads;
        const text = file === undefined ? "" : yield* Effect.promise(() => file.text());
        const times = Arr.map(
          Arr.fromIterable(Str.matchAll(/<time>([^<]+)<\/time>/gu)(text)),
          (match) => Date.parse(match[1] ?? ""),
        );
        const start = gpsRun.startedAt + 723_000;
        // The time of the file, then the time of the first and of the last point.
        expect([times[0], times[1], times.at(-1)]).toStrictEqual([start, start, start + 299_000]);
      }),
    );
  });
});

describe("the review of a run with a zero track and a late distance", () => {
  const zeros = Arr.makeBy(300, () => 0);
  const detail = {
    ...gpsDetail,
    columns: {
      ...gpsDetail.columns,
      lat: zeros,
      lon: zeros,
      distanceM: Arr.map(gpsDetail.columns.distanceM, (value, index) =>
        index < 30 ? null : value,
      ),
    },
  };
  const api = apiRoutes({
    ...prepareRoutes,
    ...gpsRoutes,
    [`/runs/${gpsRun.id}`]: { status: 200, body: detail },
  });

  layer(appTest(`/runs/${gpsRun.id}`, api.layer), { buildPerTest: true })("/runs/:runId", (it) => {
    it.effect("offers no GPX export and no stretch without a distance at the range start", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const strip = HtmlLocator.role("region", { name: "Selected range" });
        yield* play.expect(HtmlLocator.role("button", { name: "Export GPX" })).toBeAbsent();
        yield* dragSlots(play, 0, 32);
        yield* play.expect(strip).toHaveAttribute("data-range", "0-60");
        yield* play
          .expect(HtmlLocator.role("button", { name: "Save as stretch" }))
          .toHaveAttribute("disabled", "");
        yield* play.expect(Locator.inside(strip, Locator.attr("data-no-distance"))).toExist();

        yield* dragSlots(play, 16, 32);
        yield* play.click(HtmlLocator.role("button", { name: "Save as stretch" }));
        const sheet = HtmlLocator.role("region", { name: "Save as stretch" });
        yield* play.expect(sheet).toExist();
        // A new range closes the sheet.
        yield* dragSlots(play, 5, 32);
        yield* play.expect(sheet).toBeAbsent();
        yield* dragSlots(play, 16, 32);
        yield* play.expect(sheet).toBeAbsent();
        yield* play.expect(strip).toHaveAttribute("data-range", "30-60");
        yield* play
          .expect(HtmlLocator.role("button", { name: "Save as stretch" }))
          .toBeDisabled(false);
        yield* play.expect(Locator.attr("data-no-distance")).toBeAbsent();
      }),
    );
  });
});

describe("the fitness page with records and a manual CP", () => {
  const manual = { ...sampleSettings, cpMode: "manual" as const, manualCpWatts: 281 };
  const api = apiRoutes({
    ...prepareRoutes,
    "/records": { status: 200, body: sampleRecords },
    "/settings": { status: 200, body: { version: 1, settings: manual } },
    "PATCH /settings": {
      status: 200,
      body: { version: 1, settings: { ...manual, manualCpWatts: 288, changeSeq: 7 } },
    },
  });

  layer(appTest("/fitness", api.layer), { buildPerTest: true })("/fitness", (it) => {
    it.effect("shows the Best Efforts of all time and of this year with their runs", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const strip = HtmlLocator.role("region", { name: "Best efforts" });
        const km = Locator.inside(strip, HtmlLocator.role("group", { name: "Best 1 km" }));
        yield* play.expect(Locator.inside(km, Locator.text("3:21"))).toExist();
        yield* play.expect(Locator.inside(km, Locator.text("1K"))).toExist();
        const run = play.root.get(
          Locator.inside(km, HtmlLocator.role("link", { name: "Sun 1 Jun" })),
        );
        expect(run.attrs?.["href"]).toBe("/runs/run_fast_km");
        const five = Locator.inside(strip, HtmlLocator.role("group", { name: "Best 5 km" }));
        yield* play.expect(Locator.inside(five, Locator.text("19:30"))).toExist();
        yield* play
          .expect(Locator.inside(strip, HtmlLocator.role("group", { name: "Best Half marathon" })))
          .toExist();

        const year = HtmlLocator.role("button", { name: "2026" });
        yield* play.click(year);
        yield* play.expect(year).toHaveAttribute("aria-pressed", "true");
        yield* play.expect(Locator.inside(km, Locator.text("3:34"))).toExist();
        yield* play.expect(Locator.inside(five, Locator.text("No effort"))).toExist();
      }),
    );

    it.effect("shows the candidate in the CP history and no CP update card", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const history = HtmlLocator.role("table", { name: "Critical power" });
        yield* play.expect(history).toExist();
        yield* play.expect(HtmlLocator.role("region", { name: "CP update" })).toBeAbsent();
        const newest = play.root.get(Locator.inside(history, Locator.attr("data-newest", "true")));
        expect(Locator.textOf(newest)).toMatch(/^Thu 15 Oct 2026Auto288/u);
      }),
    );

    it.effect("credits no efforts to a CP that the loaded runs do not give", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const history = HtmlLocator.role("table", { name: "Critical power" });
        yield* play.expect(history).toExist();
        expect(
          Locator.all(
            play.root.get(history),
            HtmlLocator.role("table", { name: /^Contributing efforts/u }),
          ),
        ).toStrictEqual([]);
        yield* play
          .expect(
            Locator.inside(
              history,
              HtmlLocator.role("table", { name: "Contributing efforts for CP 288 W" }),
            ),
          )
          .toBeAbsent();
        yield* play
          .expect(Locator.inside(history, Locator.text("Race predictions use this CP.")))
          .toBeAbsent();
      }),
    );
  });

  layer(appTest("/plan", api.layer), { buildPerTest: true })("/plan", (it) => {
    it.effect("offers the fitted CP and keeps the manual CP for the visit", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const card = HtmlLocator.role("region", { name: "CP update" });
        yield* play.expect(Locator.inside(card, Locator.text("New"))).toExist();
        yield* play.expect(Locator.inside(card, Locator.text("+7 W"))).toExist();
        yield* play.expect(Locator.inside(card, Locator.text("281 W"))).toExist();
        // The loaded runs give no fit of 288 W, so the card names no efforts and no fit error.
        yield* play.expect(Locator.inside(card, Locator.text("Fitness report, 90 days"))).toExist();
        const before = sent(api, "PATCH").length;
        yield* play.click(HtmlLocator.role("button", { name: "Keep 281 W" }));
        yield* play.expect(card).toBeAbsent();
        yield* play
          .expect(Locator.className("rr-cp-update-status"))
          .toHaveText("Keeping 281 W for this visit.");
        expect(Arr.drop(sent(api, "PATCH"), before)).toStrictEqual([]);
      }),
    );

    it.effect("accepts the fitted CP as the manual CP with a PATCH", () =>
      Effect.gen(function* () {
        const before = sent(api, "PATCH").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Accept 288 W" }));
        yield* play
          .expect(Locator.className("rr-cp-update-status"))
          .toHaveText("Manual CP set to 288 W.");
        yield* play.expect(HtmlLocator.role("region", { name: "CP update" })).toBeAbsent();
        const patches = Arr.drop(sent(api, "PATCH"), before);
        expect(urlsOf(patches)).toStrictEqual(["http://api.test/settings"]);
        expect(yield* bodiesOf(patches)).toStrictEqual([{ manualCpWatts: 288, baseChangeSeq: 6 }]);
      }),
    );
  });
});

describe("the CP consent of the season runs with a manual CP of 275 W", () => {
  const manual = { ...sampleSettings, cpMode: "manual" as const, manualCpWatts: 275 };
  const api = apiRoutes({
    ...prepareRoutes,
    ...seasonRoutes,
    "/records": { status: 200, body: sampleRecords },
    "/settings": { status: 200, body: { version: 1, settings: manual } },
    "/plan": { status: 200, body: { version: 1, plan: samplePlan } },
  });

  layer(appTest("/fitness", api.layer), { buildPerTest: true })("/fitness", (it) => {
    it.effect("keeps the history and the power duration in one row beside each other", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(HtmlLocator.role("region", { name: "Power duration" })).toExist();
        yield* play.expect(HtmlLocator.role("region", { name: "CP update" })).toBeAbsent();
        const row = play.root.get(Locator.className("rr-fit-row"));
        expect(
          Arr.map(
            Locator.all(row, Locator.tag("section")),
            (section) => section.attrs?.["aria-label"],
          ),
        ).toStrictEqual(["Critical power history", "Power duration"]);
      }),
    );

    it.effect("credits the efforts to the fitted CP and shows the race prediction", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const history = HtmlLocator.role("region", { name: "Critical power history" });
        yield* play
          .expect(HtmlLocator.role("table", { name: "Contributing efforts for CP 301 W" }))
          .toExist();
        yield* play
          .expect(Locator.inside(history, HtmlLocator.role("table", { name: "Prediction" })))
          .toExist();
      }),
    );
  });

  layer(appTest("/plan", api.layer), { buildPerTest: true })("/plan", (it) => {
    it.effect("names the efforts and the error of the fit that gives the CP", () =>
      Effect.gen(function* () {
        const fit = criticalPowerFit(seasonRuns);
        expect(fit).toMatchObject({ cpWatts: 300, effortCount: 8 });
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const card = HtmlLocator.role("region", { name: "CP update" });
        yield* play.expect(Locator.inside(card, Locator.text("301 W"))).toExist();
        yield* play.expect(Locator.inside(card, Locator.text("+26 W"))).toExist();
        yield* play
          .expect(
            Locator.inside(
              card,
              Locator.text("Contributing efforts: 8 in 90 days, fit error 0.0%"),
            ),
          )
          .toExist();
      }),
    );

    it.effect("previews the shift of the threshold zone at the new CP", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play
          .expect(HtmlLocator.role("group", { name: "Zone shift preview" }))
          .toHaveText(
            "Zone shift previewRange WNow fromNow toNew fromNew toZ4256275280301Future workouts only",
          );
      }),
    );

    it.effect("sits beside the Adapt plan card in the bottom row", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(HtmlLocator.role("region", { name: "CP update" })).toExist();
        const row = play.root.get(Locator.className("rr-plan-bottom"));
        expect(
          Arr.map(
            Locator.all(row, Locator.tag("section")),
            (section) => section.attrs?.["aria-label"],
          ),
        ).toStrictEqual(["Adapt plan", "CP update"]);
      }),
    );
  });

  const shifted = apiRoutes({
    ...prepareRoutes,
    ...seasonRoutes,
    "/settings": {
      status: 200,
      body: { version: 1, settings: { ...manual, zoneBoundariesPct: [75, 85, 95, 100] } },
    },
  });

  layer(appTest("/plan", shifted.layer), { buildPerTest: true })("/plan with own zones", (it) => {
    it.effect("previews the zone shift with the boundaries of the settings", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play
          .expect(HtmlLocator.role("group", { name: "Zone shift preview" }))
          .toHaveText(/Z4261275286301/u);
      }),
    );
  });
});

describe("the settings header with the season runs", () => {
  const api = apiRoutes({ ...prepareRoutes, ...seasonRoutes });

  layer(appTest("/settings", api.layer), { buildPerTest: true })("/settings", (it) => {
    it.effect("shows the W′ of the Fitness fit next to the CP", () =>
      Effect.gen(function* () {
        const fit = criticalPowerFit(seasonRuns);
        expect(fit).not.toBeNull();
        const wPrime = fit === null ? "" : numberText(fit.wPrimeKj, 1);
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play
          .expect(Locator.className("rr-set-status"))
          .toHaveText(`CP 301 W, W′ ${wPrime} kJ`);
      }),
    );
  });
});

describe("the settings depth", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "PATCH /settings": [
      { status: 200, body: { version: 1, settings: { ...sampleSettings, distanceUnit: "mi" } } },
    ],
    "POST /shoes": {
      status: 200,
      body: {
        version: 1,
        shoe: {
          id: "shoe_new",
          brand: "Hoka",
          model: "Mach 6",
          customName: null,
          startingKm: 120,
          limitKm: 800,
          loggedKm: 0,
          defaultFamilies: ["easy", "long"],
          retiredAt: null,
          changeSeq: 9,
        },
      },
    },
  });

  layer(appTest("/settings", api.layer), { buildPerTest: true })("/settings", (it) => {
    it.effect("updates the units sample at once when a unit changes", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const sample = Locator.attr("data-units-sample");
        yield* play.expect(sample).toHaveText("5:12 /km, 18 °C, 242 W, 84% CP");
        const distance = HtmlLocator.role("group", { name: "Distance" });
        yield* play.click(Locator.inside(distance, HtmlLocator.role("button", { name: "mi" })));
        yield* play.expect(sample).toHaveText("8:22 /mi, 18 °C, 242 W, 84% CP");
      }),
    );

    it.effect("adds a shoe with a starting km, a retirement limit and default families", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Add shoe" }));
        expect(HtmlLocator.value(play.root.get(HtmlLocator.label("Starting km")))).toBe("0");
        const limit = HtmlLocator.label("Retirement limit");
        expect(HtmlLocator.value(play.root.get(limit))).toBe("650");

        yield* play.type(HtmlLocator.label("Brand"), "Hoka");
        yield* play.type(HtmlLocator.label("Model"), "Mach 6");
        yield* play.type(HtmlLocator.label("Starting km"), "120");
        yield* play.type(limit, "800");
        const families = HtmlLocator.role("group", { name: "Default for run family" });
        yield* play.click(Locator.inside(families, HtmlLocator.role("button", { name: "Long" })));
        yield* play.click(Locator.inside(families, HtmlLocator.role("button", { name: "Easy" })));
        yield* play.click(Locator.inside(families, HtmlLocator.role("button", { name: "Test" })));
        yield* play.click(Locator.inside(families, HtmlLocator.role("button", { name: "Test" })));
        yield* play
          .expect(Locator.inside(families, HtmlLocator.role("button", { name: "Easy" })))
          .toHaveAttribute("aria-pressed", "true");
        const form = HtmlLocator.role("form", { name: "Add shoe" });
        yield* play.click(Locator.inside(form, HtmlLocator.role("button", { name: "Add shoe" })));
        yield* play.expect(form).toBeAbsent();
        expect(yield* bodiesOf(Arr.drop(sent(api, "POST"), before))).toStrictEqual([
          {
            id: expect.any(String),
            brand: "Hoka",
            model: "Mach 6",
            customName: null,
            startingKm: 120,
            limitKm: 800,
            defaultFamilies: ["easy", "long"],
          },
        ]);
      }),
    );
  });
});

describe("the boundaries of the power zones", () => {
  const withZones = (zoneBoundariesPct: ReadonlyArray<number>) => ({
    status: 200,
    body: { version: 1, settings: { ...sampleSettings, zoneBoundariesPct } },
  });
  const own = withZones([75, 88, 93, 100]);
  const zones = HtmlLocator.role("table", { name: "Power zones" });
  const save = HtmlLocator.role("button", { name: "Save zones" });
  const second = HtmlLocator.label("Z2 to Z3");

  const saving = apiRoutes({
    ...prepareRoutes,
    "/settings": [withZones([75, 85, 93, 100]), own],
    "PATCH /settings": own,
  });

  layer(appTest("/settings", saving.layer), { buildPerTest: true })("a save", (it) => {
    it.effect("goes to the settings, and a reload shows the saved boundaries", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        // The card and the scroll region inside it have different names.
        yield* play.expect(HtmlLocator.role("region", { name: "Power zones" })).toHaveCount(1);
        yield* play.expect(HtmlLocator.role("region", { name: "Zone limits" })).toHaveCount(1);
        yield* play.expect(save).toHaveAttribute("disabled", "");
        yield* play.expect(zones).toHaveText(/Z2Steady75toZ2 to Z3216245/u);

        yield* play.type(second, "74");
        yield* play.expect(second).toHaveAttribute("aria-invalid", "true");
        yield* play.expect(Locator.text("Must be above Z1 to Z2 (75% CP).")).toExist();
        yield* play.expect(save).toHaveAttribute("disabled", "");

        yield* play.type(second, "88");
        yield* play.expect(second).toHaveAttribute("aria-invalid", "false");
        yield* play.click(save);
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        expect(yield* bodiesOf(sent(saving, "PATCH"))).toStrictEqual([
          { zoneBoundariesPct: [75, 88, 93, 100], baseChangeSeq: 6 },
        ]);
        yield* play.expect(zones).toHaveText(/Z2Steady75toZ2 to Z3216253/u);
        yield* play.expect(zones).toHaveText(/Z3Tempo88toZ3 to Z4253268/u);

        yield* play.click(HtmlLocator.role("button", { name: "W" }));
        expect(HtmlLocator.value(play.root.get(second))).toBe("253");
        // The field rounds 88% of 288 W to 253 W, and the boundary stays at 88% CP.
        yield* play.expect(zones).toHaveText(/Z2Steady\d*toZ2 to Z37588Z3Tempo/u);
        yield* play.expect(save).toHaveAttribute("disabled", "");

        yield* play.click(HtmlLocator.role("button", { name: "Reset to defaults" }));
        expect(HtmlLocator.value(play.root.get(second))).toBe("245");
        yield* play.click(HtmlLocator.role("button", { name: "Discard" }));
        expect(HtmlLocator.value(play.root.get(second))).toBe("253");
        expect(sent(saving, "PATCH")).toHaveLength(1);
      }),
    );
  });

  /** An API that keeps the boundaries of each save. */
  const keeping = () => {
    const state = { boundaries: [75, 85, 93, 100], isDown: false };
    const answer = () => withZones(state.boundaries);
    const fake = apiRoutes({
      ...prepareRoutes,
      "/settings": answer,
      "PATCH /settings": ({ body }) => {
        const patch = Effect.runSync(Effect.orDie(decodePatch(body)));
        state.boundaries = [...(patch.zoneBoundariesPct ?? state.boundaries)];
        return answer();
      },
    });
    return { state, fake };
  };

  const kept = keeping();
  layer(appTest("/settings", kept.fake.layer), { buildPerTest: true })("a saved boundary", (it) => {
    it.effect("is there in a new visit", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const router = yield* Router.Router;
        yield* play.type(second, "88");
        yield* play.click(save);
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        yield* router.navigate(AppRoute.Fitness.href());
        yield* play.expect(zones).toBeAbsent();
        const reads = sent(kept.fake, "GET").length;
        yield* router.navigate(AppRoute.Settings.href());
        yield* TestClock.adjust("6 minutes");
        yield* TestHost.setVisible(false);
        yield* TestHost.setVisible(true);
        yield* play.expect(zones).toHaveText(/Z2Steady75toZ2 to Z3216253/u);
        yield* play.expect(second).toHaveValue("88");
        yield* play.expect(save).toHaveAttribute("disabled", "");
        expect(
          Arr.some(Arr.drop(sent(kept.fake, "GET"), reads), ({ url }) =>
            Str.endsWith("/settings")(url),
          ),
        ).toBe(true);
      }),
    );
  });

  const shared = keeping();
  layer(appTest("/settings", shared.fake.layer), { buildPerTest: true })("another tab", (it) => {
    it.effect("keeps its boundary when this tab saves another one", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.type(second, "88");
        shared.state.boundaries = [70, 85, 93, 104];
        yield* play.click(save);
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        expect(shared.state.boundaries).toStrictEqual([70, 88, 93, 104]);
        yield* play.expect(HtmlLocator.label("Z4 to Z5")).toHaveValue("104");
      }),
    );
  });

  const crossed = keeping();
  layer(appTest("/settings", crossed.fake.layer), { buildPerTest: true })("a new order", (it) => {
    it.effect("stops a save whose boundary no longer ascends", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.type(second, "88");
        crossed.state.boundaries = [75, 80, 87, 100];
        yield* play.click(save);
        yield* play.expect(second).toHaveAttribute("aria-invalid", "true");
        yield* play.expect(second).toHaveValue("88");
        yield* play.expect(save).toHaveAttribute("disabled", "");
        expect(sent(crossed.fake, "PATCH")).toHaveLength(0);
        yield* play.type(second, "86");
        yield* play.click(save);
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        expect(crossed.state.boundaries).toStrictEqual([75, 86, 87, 100]);
      }),
    );
  });

  const failing = apiRoutes({
    ...prepareRoutes,
    "/settings": [withZones([75, 85, 93, 100]), own],
    "PATCH /settings": [{ status: 503, body: {} }, own],
  });

  layer(appTest("/settings", failing.layer), { buildPerTest: true })("a failed save", (it) => {
    it.effect("keeps the edit and goes out again with Retry", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.type(second, "88");
        yield* play.click(save);
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Not saved. Leveret does not answer.");
        expect(HtmlLocator.value(play.root.get(second))).toBe("88");
        yield* play.click(HtmlLocator.role("button", { name: "Retry" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        yield* play.expect(HtmlLocator.role("alert")).toBeAbsent();
      }),
    );
  });

  const slow = apiRoutes({ ...prepareRoutes, "PATCH /settings": pending });

  layer(appTest("/settings", slow.layer), { buildPerTest: true })("a save on its way", (it) => {
    it.effect("starts no second save", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.type(second, "88");
        yield* play.click(save);
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saving");
        yield* play.type(second, "87");
        yield* play.submit(HtmlLocator.role("form", { name: "Zone boundaries" }));
        expect(sent(slow, "PATCH")).toHaveLength(1);
      }),
    );
  });

  const unanswered = apiRoutes({ ...prepareRoutes, "PATCH /settings": pending });

  layer(appTest("/settings", unanswered.layer), { buildPerTest: true })("a lost save", (it) => {
    it.effect("can be sent again after the runner left the page and came back", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const router = yield* Router.Router;
        const save = HtmlLocator.role("button", { name: "Save zones" });
        yield* play.type(HtmlLocator.label("Z2 to Z3"), "80");
        yield* play.click(save);
        yield* play.expect(save).toHaveAttribute("disabled", "");
        yield* router.navigate(AppRoute.Fitness.href());
        yield* play.click(HtmlLocator.role("button", { name: "Leave" }));
        yield* router.back;
        yield* TestClock.adjust("1 second");
        yield* play.expect(HtmlLocator.label("Z2 to Z3")).toHaveValue("80");
        yield* play.click(save);
        expect(sent(unanswered, "PATCH")).toHaveLength(2);
      }),
    );
  });
});

describe("the zones editor at a CP of 281 W", () => {
  const manual = { ...sampleSettings, cpMode: "manual" as const, manualCpWatts: 281 };
  const api = apiRoutes({
    ...prepareRoutes,
    "/settings": { status: 200, body: { version: 1, settings: manual } },
  });

  layer(appTest("/settings", api.layer), { buildPerTest: true })("/settings", (it) => {
    it.effect("keeps the boundaries in % CP when the unit changes to W and back", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const save = HtmlLocator.role("button", { name: "Save zones" });
        const fields = Arr.map(["Z1 to Z2", "Z2 to Z3", "Z3 to Z4", "Z4 to Z5"], (name) =>
          HtmlLocator.label(name),
        );
        const texts = () => Arr.map(fields, (field) => HtmlLocator.value(play.root.get(field)));
        const unit = (name: string) =>
          Locator.inside(
            HtmlLocator.role("group", { name: "Boundary unit" }),
            HtmlLocator.role("button", { name }),
          );
        expect(texts()).toStrictEqual(["75", "85", "93", "100"]);

        yield* play.click(unit("W"));
        expect(texts()).toStrictEqual(["211", "239", "261", "281"]);
        yield* play.expect(save).toHaveAttribute("disabled", "");

        yield* play.click(unit("% CP"));
        expect(texts()).toStrictEqual(["75", "85", "93", "100"]);
        yield* play.expect(save).toHaveAttribute("disabled", "");
        yield* play
          .expect(HtmlLocator.role("button", { name: "Discard" }))
          .toHaveAttribute("disabled", "");
      }),
    );
  });
});

describe("the zones editor when the CP changes", () => {
  const at = (watts: number) => ({
    ...sampleSettings,
    cpMode: "manual" as const,
    manualCpWatts: watts,
  });
  const api = apiRoutes({
    ...prepareRoutes,
    "/settings": [
      { status: 200, body: { version: 1, settings: at(298) } },
      { status: 200, body: { version: 1, settings: at(320) } },
    ],
    "PATCH /settings": { status: 200, body: { version: 1, settings: at(320) } },
  });

  layer(appTest("/settings", api.layer), { buildPerTest: true })("/settings", (it) => {
    it.effect("shows a boundary typed in watts at the new CP before the runner saves it", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const second = HtmlLocator.label("Z2 to Z3");
        yield* play.click(
          Locator.inside(
            HtmlLocator.role("group", { name: "Boundary unit" }),
            HtmlLocator.role("button", { name: "W" }),
          ),
        );
        yield* play.type(second, "255");
        yield* play.type(HtmlLocator.label("Manual CP (W)"), "320");
        yield* play.click(HtmlLocator.role("button", { name: "Save CP" }));
        yield* play.expect(Locator.text("CP (manual)")).toExist();
        yield* play.expect(Locator.text("320")).toExist();
        // 255 W at 298 W is 85.6% CP, which is 274 W at 320 W.
        expect(HtmlLocator.value(play.root.get(second))).toBe("274");
        const save = play.root.get(HtmlLocator.role("button", { name: "Save zones" }));
        expect(save.attrs?.["disabled"]).toBeUndefined();
      }),
    );
  });
});

describe("the import page", () => {
  const api = apiRoutes(prepareRoutes);

  layer(appTest("/import", api.layer), { buildPerTest: true })("/import", (it) => {
    it.effect("names the FIT input by its visible title, without an aria-label", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const input = play.root.get(HtmlLocator.label("FIT files"));
        expect(input.tag).toBe("input");
        expect(input.attrs?.["aria-label"]).toBeUndefined();
        expect(input.attrs?.["aria-labelledby"]).toBe("fit-files-name");
      }),
    );
  });
});

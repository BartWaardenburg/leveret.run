import { describe, expect, it, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { runPatch } from "../src/app/pages/RunControls.ts";
import { zonesCp } from "../src/app/pages/SettingsPage.ts";
import { stretchRequest } from "../src/app/pages/prepare/StretchesLibrary.ts";
import { shoeRequest } from "../src/app/pages/settings/ShoesCard.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  apiRoutes,
  bodiesOf,
  prepareRoutes,
  sampleRoute,
  sampleRun,
  sampleSettings,
  sampleShoe,
  sampleStretch,
  sent,
  urlsOf,
  workoutRoutes,
} from "./apiFake.ts";

/** What the entry module provides: the Router at `url` and the API client. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

/** A GPX track of three points around a block, back at the start, with 12 m of climb. */
const LOOP_GPX = `<?xml version="1.0"?>
<gpx version="1.1"><trk><name>Park &amp; lane</name><trkseg>
<trkpt lat="52.0000" lon="5.0000"><ele>10</ele></trkpt>
<trkpt lat="52.0100" lon="5.0000"><ele>22</ele></trkpt>
<trkpt lat="52.0100" lon="5.0100"><ele>16</ele></trkpt>
<trkpt lat="52.0000" lon="5.0000"><ele>10</ele></trkpt>
</trkseg></trk></gpx>`;

describe("the prepare page", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "POST /routes": { status: 200, body: { version: 1, route: sampleRoute } },
    "DELETE /routes/route_river": {
      status: 200,
      body: { version: 1, deletedRouteId: "route_river", changeSeq: 9 },
    },
    "POST /stretches": { status: 200, body: { version: 1, stretch: sampleStretch } },
  });

  layer(appTest("/prepare", api.layer), { buildPerTest: true })("/prepare", (it) => {
    it.effect("shows a saved route with its shape, breakdowns and Prepare marked", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const nav = play.root.get(HtmlLocator.role("link", { name: "Prepare" }));
        expect(nav.attrs?.["aria-current"]).toBe("page");
        const tab = play.root.get(HtmlLocator.role("tab", { name: "Routes" }));
        expect(tab.attrs?.["aria-selected"]).toBe("true");
        const card = HtmlLocator.role("article", { name: "River loop" });
        yield* play.expect(card).toExist();
        yield* play.expect(Locator.inside(card, Locator.text("Loop"))).toExist();
        yield* play
          .expect(Locator.inside(card, Locator.text("Asphalt", { exact: false })))
          .toExist();
        yield* play.expect(Locator.inside(card, Locator.text("Path", { exact: false }))).toExist();
      }),
    );

    it.effect("imports a GPX file with a POST of its distance, gain, shape and outline", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.change(HtmlLocator.label("GPX file"), {
          files: [new File([LOOP_GPX], "park.gpx", { type: "application/gpx+xml" })],
        });
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved: River loop");
        const posts = Arr.drop(sent(api, "POST"), before);
        expect(urlsOf(posts)).toStrictEqual(["http://api.test/routes"]);
        const [body] = yield* bodiesOf(posts);
        expect(body).toMatchObject({ name: "Park & lane", shape: "loop", elevationGainM: 12 });
        expect(body).toHaveProperty("polyline");
        expect(body).toHaveProperty("distanceM");
      }),
    );

    it.effect("deletes a route only after the confirmation", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Delete River loop" }));
        expect(sent(api, "DELETE")).toStrictEqual([]);
        yield* play.click(HtmlLocator.role("button", { name: "Delete route" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Route deleted.");
        expect(urlsOf(sent(api, "DELETE"))).toStrictEqual(["http://api.test/routes/route_river"]);
      }),
    );

    it.effect("shows the attempts of a stretch and posts a new stretch", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Stretches" }));
        const attempts = HtmlLocator.role("table", { name: "Water tower climb attempts" });
        yield* play.expect(attempts).toExist();
        yield* play.expect(Locator.inside(attempts, Locator.text("4:10"))).toExist();
        yield* play.expect(Locator.inside(attempts, Locator.text("4:22"))).toExist();

        yield* play.click(HtmlLocator.role("button", { name: "New stretch" }));
        yield* play.click(HtmlLocator.role("button", { name: "Save stretch" }));
        yield* play.expect(HtmlLocator.role("alert")).toHaveText("Enter a name.");
        expect(Arr.drop(sent(api, "POST"), before)).toStrictEqual([]);

        yield* play.type(HtmlLocator.label("Name"), "Dike sprint");
        yield* play.type(HtmlLocator.label("Distance (m)"), "800");
        yield* play.type(HtmlLocator.label("Gain (m)"), "6");
        yield* play.click(HtmlLocator.role("button", { name: "Save stretch" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved: Water tower climb");
        const posts = Arr.drop(sent(api, "POST"), before);
        expect(urlsOf(posts)).toStrictEqual(["http://api.test/stretches"]);
        expect(yield* bodiesOf(posts)).toStrictEqual([
          { name: "Dike sprint", distanceM: 800, elevationGainM: 6, avgGradePct: 0 },
        ]);
      }),
    );

    it.effect("validates the W' balance of a workout while the runner edits it", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
        const verdict = HtmlLocator.role("status");
        yield* play.expect(verdict).toHaveText("Feasible");
        yield* play.change(HtmlLocator.label("Work (% CP)"), "140");
        yield* play.expect(verdict).toHaveText("Not feasible at Threshold");
        yield* play.expect(HtmlLocator.role("alert")).toExist();
        yield* play.click(HtmlLocator.role("button", { name: "Reset" }));
        yield* play.expect(verdict).toHaveText("Feasible");
        yield* play
          .expect(HtmlLocator.role("img", { name: "W' balance over the workout" }))
          .toExist();
      }),
    );
  });
});

describe("the plan page", () => {
  const api = apiRoutes(workoutRoutes);

  layer(appTest("/plan", api.layer), { buildPerTest: true })("/plan", (it) => {
    it.effect("shows the predicted range, the season and the fuel marks of the race plan", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(Locator.attr("aria-label", /^Predicted \d/u)).toExist();
        const season = HtmlLocator.role("list", { name: "12-week season" });
        yield* play
          .expect(Locator.inside(season, Locator.attr("aria-label", /^Week 12, Taper, load \d/u)))
          .toExist();
        yield* play
          .expect(Locator.inside(season, Locator.attr("aria-label", /^Week 13,/u)))
          .toBeAbsent();
        const plan = HtmlLocator.role("table", { name: "Race power plan" });
        yield* play.expect(Locator.inside(plan, Locator.text("Fuel 7 km"))).toExist();
        yield* play.expect(Locator.inside(plan, Locator.text("Fuel 14 km"))).toExist();
      }),
    );

    it.effect("changes the plan only after the preview and undoes the change", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const diff = HtmlLocator.role("table", { name: "Plan change" });
        yield* play.expect(diff).toBeAbsent();
        yield* play.click(HtmlLocator.role("button", { name: "Preview change" }));
        yield* play.expect(diff).toExist();
        yield* play.click(HtmlLocator.role("button", { name: "Keep plan" }));
        yield* play.expect(diff).toBeAbsent();
        yield* play.expect(HtmlLocator.role("button", { name: "Undo 1 change" })).toBeAbsent();

        yield* play.click(HtmlLocator.role("button", { name: "Preview change" }));
        yield* play.click(HtmlLocator.role("button", { name: "Apply change" }));
        yield* play.expect(diff).toBeAbsent();
        yield* play.click(HtmlLocator.role("button", { name: "Undo 1 change" }));
        yield* play.expect(HtmlLocator.role("button", { name: "Undo 1 change" })).toBeAbsent();
      }),
    );
  });
});

describe("the settings page", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "PATCH /settings": {
      status: 200,
      body: { version: 1, settings: { ...sampleSettings, distanceUnit: "mi", changeSeq: 7 } },
    },
    "POST /shoes": { status: 200, body: { version: 1, shoe: sampleShoe } },
    "PATCH /shoes/shoe_endorphin": {
      status: 200,
      body: { version: 1, shoe: { ...sampleShoe, retiredAt: 1_792_000_000_000 } },
    },
  });

  layer(appTest("/settings", api.layer), { buildPerTest: true })("/settings", (it) => {
    it.effect("saves a unit with a PATCH and marks the chosen option", () =>
      Effect.gen(function* () {
        const before = sent(api, "PATCH").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const distance = HtmlLocator.role("group", { name: "Distance" });
        const miles = Locator.inside(distance, HtmlLocator.role("button", { name: "mi" }));
        yield* play.expect(miles).toExist();
        expect(play.root.get(miles).attrs?.["aria-pressed"]).toBe("false");
        yield* play.click(miles);
        yield* play.expect(miles).toHaveAttribute("aria-pressed", "true");
        const patches = Arr.drop(sent(api, "PATCH"), before);
        expect(urlsOf(patches)).toStrictEqual(["http://api.test/settings"]);
        expect(yield* bodiesOf(patches)).toStrictEqual([{ distanceUnit: "mi" }]);
        yield* play.expect(HtmlLocator.role("table", { name: "Power zones" })).toExist();
        const pair = play.root.get(HtmlLocator.role("link", { name: "Pair Apple Watch" }));
        expect(pair.attrs?.["href"]).toBe("/watch");
        const fit = play.root.get(HtmlLocator.role("link", { name: "Import FIT files" }));
        expect(fit.attrs?.["href"]).toBe("/import");
      }),
    );

    it.effect("shows the mileage of each shoe, adds a shoe and retires a shoe", () =>
      Effect.gen(function* () {
        const posts = sent(api, "POST").length;
        const patches = sent(api, "PATCH").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const meter = HtmlLocator.role("meter", { name: "Tempo pair mileage" });
        yield* play.expect(meter).toExist();
        expect(play.root.get(meter).attrs?.["aria-valuenow"]).toBe("512");

        yield* play.click(HtmlLocator.role("button", { name: "Add shoe" }));
        yield* play.type(HtmlLocator.label("Brand"), "Hoka");
        yield* play.type(HtmlLocator.label("Model"), "Clifton 9");
        yield* play.click(HtmlLocator.role("button", { name: "Save shoe" }));
        yield* play.expect(HtmlLocator.role("form", { name: "Add shoe" })).toBeAbsent();
        expect(yield* bodiesOf(Arr.drop(sent(api, "POST"), posts))).toStrictEqual([
          { brand: "Hoka", model: "Clifton 9", customName: null, startingKm: 0, limitKm: 700 },
        ]);

        yield* play.click(HtmlLocator.role("button", { name: "Retire Tempo pair" }));
        yield* play.expect(HtmlLocator.role("alert")).toBeAbsent();
        const retire = Arr.drop(sent(api, "PATCH"), patches);
        expect(urlsOf(retire)).toStrictEqual(["http://api.test/shoes/shoe_endorphin"]);
        const [body] = yield* bodiesOf(retire);
        expect(body).toStrictEqual({ retiredAt: expect.any(Number) });
      }),
    );
  });
});

describe("the run controls of a run review", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    [`PATCH /runs/${sampleRun.id}`]: {
      status: 200,
      body: { version: 1, run: { ...sampleRun, title: "Hill reps" } },
    },
    [`DELETE /runs/${sampleRun.id}`]: {
      status: 200,
      body: { version: 1, deletedRunId: sampleRun.id, changeSeq: 8 },
    },
  });

  layer(appTest(`/runs/${sampleRun.id}`, api.layer), { buildPerTest: true })(
    "/runs/:runId",
    (it) => {
      it.effect("saves the edited fields of a run with a PATCH", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.click(HtmlLocator.role("button", { name: "Edit run" }));
          yield* play.type(HtmlLocator.label("Title"), "Hill reps");
          yield* play.change(HtmlLocator.label("Effort"), "4");
          yield* play.change(HtmlLocator.label("Shoe"), sampleShoe.id);
          yield* play.change(HtmlLocator.label("Surface"), "trail");
          yield* play.click(HtmlLocator.role("button", { name: "Save run" }));
          yield* play.expect(HtmlLocator.role("status")).toHaveText("Run saved.");
          const patches = sent(api, "PATCH");
          expect(urlsOf(patches)).toStrictEqual([`http://api.test/runs/${sampleRun.id}`]);
          expect(yield* bodiesOf(patches)).toStrictEqual([
            {
              title: "Hill reps",
              family: null,
              shoeId: sampleShoe.id,
              effort: 4,
              surface: "trail",
              note: null,
            },
          ]);
        }),
      );

      it.effect("deletes a run after the confirmation and goes back to the runs list", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.click(HtmlLocator.role("button", { name: "Delete run" }));
          const confirm = HtmlLocator.role("group", { name: "Delete run" });
          yield* play.click(
            Locator.inside(confirm, HtmlLocator.role("button", { name: "Keep run" })),
          );
          yield* play.expect(confirm).toBeAbsent();
          expect(sent(api, "DELETE")).toStrictEqual([]);

          yield* play.click(HtmlLocator.role("button", { name: "Delete run" }));
          yield* play.click(
            Locator.inside(confirm, HtmlLocator.role("button", { name: "Delete run" })),
          );
          yield* play.expect(HtmlLocator.role("heading", { name: "Runs", level: 1 })).toExist();
          expect(urlsOf(sent(api, "DELETE"))).toStrictEqual([
            `http://api.test/runs/${sampleRun.id}`,
          ]);
        }),
      );
    },
  );
});

describe("the form requests", () => {
  it("turns empty run fields into null and drops values outside the contract", () => {
    expect(
      runPatch({
        title: "  ",
        family: "sprint-ish",
        shoeId: "",
        effort: "9",
        surface: "sand",
        note: " Windy. ",
      }),
    ).toStrictEqual({
      title: null,
      family: null,
      shoeId: null,
      effort: null,
      surface: null,
      note: "Windy.",
    });
    expect(
      runPatch({
        title: "Tempo",
        family: "steady_hard",
        shoeId: "s1",
        effort: "3",
        surface: "road",
        note: "",
      }),
    ).toStrictEqual({
      title: "Tempo",
      family: "steady_hard",
      shoeId: "s1",
      effort: 3,
      surface: "road",
      note: null,
    });
  });

  it("checks a new shoe: brand and model, a starting km of 0 or more, and a positive limit", () => {
    const form = { brand: "Hoka", model: "Mach 6", customName: "", startingKm: "", limitKm: "" };
    expect(shoeRequest(form)).toStrictEqual({
      ok: true,
      request: { brand: "Hoka", model: "Mach 6", customName: null, startingKm: 0, limitKm: null },
    });
    expect(shoeRequest({ ...form, brand: " " })).toStrictEqual({
      ok: false,
      reason: "Enter a brand and a model.",
    });
    expect(shoeRequest({ ...form, startingKm: "-1" })).toStrictEqual({
      ok: false,
      reason: "Starting km cannot be negative.",
    });
    expect(shoeRequest({ ...form, limitKm: "0" })).toStrictEqual({
      ok: false,
      reason: "Limit must be a positive number of km.",
    });
  });

  it("checks a new stretch: a name, a positive distance and a gain of 0 or more", () => {
    const form = { name: "Bridge", distanceM: "400", elevationGainM: "", avgGradePct: "2.5" };
    expect(stretchRequest(form)).toStrictEqual({
      ok: true,
      request: { name: "Bridge", distanceM: 400, elevationGainM: 0, avgGradePct: 2.5 },
    });
    expect(stretchRequest({ ...form, distanceM: "0" })).toStrictEqual({
      ok: false,
      reason: "Distance must be a positive number of metres.",
    });
    expect(stretchRequest({ ...form, elevationGainM: "-3" })).toStrictEqual({
      ok: false,
      reason: "Gain cannot be negative.",
    });
  });

  it("uses the manual CP for the zones in manual mode and the fitted CP otherwise", () => {
    expect(zonesCp({ ...sampleSettings, cpMode: "manual", manualCpWatts: 300 }, 288)).toBe(300);
    expect(zonesCp(sampleSettings, 288)).toBe(288);
    expect(zonesCp({ ...sampleSettings, cpMode: "manual", manualCpWatts: null }, null)).toBeNull();
  });
});

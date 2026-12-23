import { describe, expect, it, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { routeFromGpx } from "../src/app/gpx.ts";
import { runPatch } from "../src/app/pages/RunControls.ts";
import { effectiveCp } from "../src/app/criticalPower.ts";
import { stretchRequest } from "../src/app/pages/prepare/StretchesLibrary.ts";
import { shoeRequest } from "../src/app/pages/settings/ShoesCard.ts";
import { AppRoute } from "../src/app/routes.ts";
import { planServer } from "./planFake.ts";
import {
  apiRoutes,
  bodiesOf,
  prepareRoutes,
  sampleRoute,
  sampleRun,
  samplePrediction,
  sampleSettings,
  sampleShoe,
  sampleStretch,
  sent,
  urlsOf,
  workoutRoutes,
} from "./apiFake.ts";

/** What the entry module provides: the Router at `url` and the API client. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api).pipe(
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

/** A GPX track without elevations whose points are on one place. */
const STILL_GPX = `<?xml version="1.0"?>
<gpx version="1.1"><trk><name>Still</name><trkseg>
<trkpt lat="52.0000" lon="5.0000"></trkpt>
<trkpt lat="52.0000" lon="5.0000"></trkpt>
</trkseg></trk></gpx>`;

describe("the prepare page with two routes", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "/routes": {
      status: 200,
      body: {
        version: 1,
        routes: [sampleRoute, { ...sampleRoute, id: "route_dike", name: "Dike loop" }],
      },
    },
    "DELETE /routes/route_river": {
      status: 200,
      body: { version: 1, deletedRouteId: "route_river", changeSeq: 9 },
    },
  });

  layer(appTest("/prepare", api.layer), { buildPerTest: true })("/prepare", (it) => {
    it.effect("moves the focus from a deleted route to the next one", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Delete River loop" }));
        yield* play.click(HtmlLocator.role("button", { name: "Delete route" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Route deleted.");
        yield* play.expect(HtmlLocator.role("button", { name: "Delete Dike loop" })).toBeFocused();
      }),
    );
  });
});

describe("the climb of a route card", () => {
  const profile = (source: "terrain" | "synthetic") => ({
    source,
    distanceM: [0, 30],
    elevationM: [2, 2],
  });
  const api = apiRoutes({
    ...prepareRoutes,
    "/routes": {
      status: 200,
      body: {
        version: 1,
        routes: [
          { ...sampleRoute, elevationGainM: null, elevation: profile("synthetic") },
          {
            ...sampleRoute,
            id: "route_flat",
            name: "Flat loop",
            elevationGainM: 0,
            elevation: profile("terrain"),
          },
        ],
      },
    },
  });

  layer(appTest("/prepare", api.layer))("/prepare", (it) => {
    it.effect("is a dash without terrain data, and +0 m on flat terrain", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const facts = (name: string) =>
          Locator.textOf(
            play.root.get(
              Locator.inside(
                HtmlLocator.role("article", { name }),
                Locator.className("rr-prep-facts"),
              ),
            ),
          );
        expect(facts("River loop")).toMatch(/Climb-$/u);
        expect(facts("Flat loop")).toMatch(/Climb\+0 m$/u);
      }),
    );
  });
});

describe("a link to a tab of the prepare page", () => {
  layer(appTest("/prepare?tab=stretches", apiRoutes(prepareRoutes).layer))("a known tab", (it) => {
    it.effect("opens the tab of the link", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play
          .expect(HtmlLocator.role("tab", { name: "Stretches" }))
          .toHaveAttribute("aria-selected", "true");
        yield* play.expect(HtmlLocator.role("tabpanel", { name: "Stretches" })).toExist();
      }),
    );
  });

  layer(appTest("/prepare?tab=shoes", apiRoutes(prepareRoutes).layer))("an unknown tab", (it) => {
    it.effect("opens the routes", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(HtmlLocator.role("tabpanel", { name: "Routes" })).toExist();
      }),
    );
  });
});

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
    it.effect("shows a saved route with its shape, surface breakdown and Prepare marked", () =>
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
        yield* play
          .expect(Locator.inside(card, Locator.text("Path", { exact: false })))
          .toBeAbsent();
      }),
    );

    it.effect("moves between the tabs with the arrow keys and links only the current tab", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const tab = (name: string) => HtmlLocator.role("tab", { name });
        yield* play.expect(tab("Routes")).toHaveAttribute("aria-controls", "prepare-panel-routes");
        yield* play.expect(tab("Routes")).toHaveAttribute("tabindex", "0");
        expect(play.root.get(tab("Stretches")).attrs?.["aria-controls"]).toBeUndefined();
        expect(play.root.get(tab("Stretches")).attrs?.["tabindex"]).toBe("-1");

        yield* play.focus(tab("Routes"));
        yield* play.keydown(tab("Routes"), "ArrowRight");
        yield* play.expect(tab("Stretches")).toHaveAttribute("aria-selected", "true");
        yield* play.expect(tab("Stretches")).toBeFocused();
        yield* play.expect(HtmlLocator.role("tabpanel", { name: "Stretches" })).toExist();

        yield* play.keydown(tab("Stretches"), "ArrowLeft");
        yield* play.keydown(tab("Routes"), "ArrowLeft");
        yield* play.expect(tab("Workouts")).toHaveAttribute("aria-selected", "true");
        yield* play.expect(tab("Workouts")).toBeFocused();
        expect(play.root.get(tab("Routes")).attrs?.["aria-controls"]).toBeUndefined();
      }),
    );

    it.effect("names the GPX input as its visible label", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const input = HtmlLocator.label("Drop .gpx file or browse");
        yield* play.expect(input).toExist();
        expect(play.root.get(input).attrs?.["aria-label"]).toBeUndefined();
        yield* play.expect(HtmlLocator.label("GPX file")).toBeAbsent();
      }),
    );

    it.effect("imports a GPX file with a POST of its distance, gain, shape and outline", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.change(HtmlLocator.label("Drop .gpx file or browse"), {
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

    it.effect("says that the route of a GPX file exists, and sends nothing", () =>
      Effect.gen(function* () {
        const parsed = routeFromGpx(LOOP_GPX, "park.gpx");
        const polyline = parsed.ok ? parsed.route.polyline : "";
        const known = apiRoutes({
          ...prepareRoutes,
          "/routes": {
            status: 200,
            body: {
              version: 1,
              routes: [
                sampleRoute,
                { ...sampleRoute, id: "route_park", name: "Sunday park", polyline },
              ],
            },
          },
        });
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.change(HtmlLocator.label("Drop .gpx file or browse"), {
            files: [new File([LOOP_GPX], "copy.gpx", { type: "application/gpx+xml" })],
          });
          yield* play.expect(HtmlLocator.role("status")).toHaveText("Duplicate: Sunday park");
          expect(sent(known, "POST")).toStrictEqual([]);
        }).pipe(Effect.provide(appTest("/prepare", known.layer)));
      }),
    );

    it.effect("refuses a GPX file whose points are on one place, and sends nothing", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.change(HtmlLocator.label("Drop .gpx file or browse"), {
          files: [new File([STILL_GPX], "still.gpx", { type: "application/gpx+xml" })],
        });
        yield* play.expect(HtmlLocator.role("alert")).toHaveText("Route has no distance");
        expect(Arr.drop(sent(api, "POST"), before)).toStrictEqual([]);
      }),
    );

    it.effect("deletes a route only after the confirmation", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Delete River loop" }));
        expect(sent(api, "DELETE")).toStrictEqual([]);
        yield* play.click(HtmlLocator.role("button", { name: "Delete route" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Route deleted.");
        yield* play.expect(HtmlLocator.role("link", { name: "New route" })).toBeFocused();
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
        yield* play.type(HtmlLocator.label("Distance (km)"), "0.8");
        yield* play.type(HtmlLocator.label("Gain (m)"), "6");
        yield* play.click(HtmlLocator.role("button", { name: "Save stretch" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved: Water tower climb");
        const posts = Arr.drop(sent(api, "POST"), before);
        expect(urlsOf(posts)).toStrictEqual(["http://api.test/stretches"]);
        expect(yield* bodiesOf(posts)).toStrictEqual([
          {
            id: expect.any(String),
            name: "Dike sprint",
            distanceM: 800,
            elevationGainM: 6,
            avgGradePct: 0.8,
          },
        ]);
      }),
    );

    it.effect("validates the W' balance of a workout while the runner edits it", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
        const verdict = Locator.inside(
          HtmlLocator.role("region", { name: "W' balance" }),
          HtmlLocator.role("status"),
        );
        yield* play.expect(verdict).toHaveText("Feasible");
        yield* play.change(HtmlLocator.label("Work (% CP)"), "140");
        yield* play.expect(verdict).toHaveText("Not feasible at Threshold");
        yield* play.expect(HtmlLocator.role("button", { name: "Save" })).toExist();
        yield* play
          .expect(
            Locator.and(HtmlLocator.role("button", { name: "Save" }), Locator.attr("disabled")),
          )
          .toBeAbsent();
        yield* play.click(HtmlLocator.role("button", { name: "Reset" }));
        yield* play.expect(verdict).toHaveText("Feasible");
        yield* play
          .expect(HtmlLocator.role("img", { name: /^W' balance over the workout: floor / }))
          .toExist();
      }),
    );
  });
});

describe("the plan page", () => {
  const api = apiRoutes({ ...workoutRoutes, ...planServer([]).routes });

  layer(appTest("/plan", api.layer), { buildPerTest: true })("/plan", (it) => {
    it.effect("shows the predicted range, the season and the fuel marks of the race plan", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(Locator.attr("aria-label", /^Predicted \d/u)).toExist();
        const season = HtmlLocator.role("list", { name: "12-week season" });
        yield* play
          .expect(Locator.inside(season, Locator.attr("aria-label", /^Week 12, Peak, budget \d/u)))
          .toExist();
        yield* play
          .expect(Locator.inside(season, Locator.attr("aria-label", /^Week 13,/u)))
          .toBeAbsent();
        const plan = HtmlLocator.role("table", { name: "Race power plan" });
        yield* play.expect(Locator.inside(plan, Locator.text("Gel 1 at 7 km"))).toExist();
        yield* play.expect(Locator.inside(plan, Locator.text("Gel 2 at 14 km"))).toExist();
      }),
    );

    it.effect("changes the plan only after the preview and undoes the change", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const diff = HtmlLocator.role("table", { name: "Plan change" });
        yield* play.expect(diff).toBeAbsent();
        yield* play.click(HtmlLocator.role("button", { name: "Preview change" }));
        yield* play.expect(diff).toExist();
        yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));
        yield* play.expect(diff).toBeAbsent();
        yield* play.expect(HtmlLocator.role("button", { name: "Undo 1 change" })).toBeAbsent();

        yield* play.click(HtmlLocator.role("button", { name: "Preview change" }));
        yield* play.click(HtmlLocator.role("button", { name: "Apply plan change" }));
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
        expect(yield* bodiesOf(patches)).toStrictEqual([{ distanceUnit: "mi", baseChangeSeq: 6 }]);
        yield* play.expect(HtmlLocator.role("table", { name: "Power zones" })).toExist();
        yield* play
          .expect(HtmlLocator.role("switch", { name: "Auto-pause on easy runs" }))
          .toExist();
        yield* play.click(HtmlLocator.role("tab", { name: "Sync" }));
        const pair = play.root.get(HtmlLocator.role("link", { name: "Pair Apple Watch" }));
        expect(pair.attrs?.["href"]).toBe("/watch");
        const fit = play.root.get(HtmlLocator.role("link", { name: "Import FIT files" }));
        expect(fit.attrs?.["href"]).toBe("/import");
      }),
    );

    it.effect("moves the focus into the shoe form when it opens and back when it closes", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const open = HtmlLocator.role("button", { name: "Add shoe" });
        yield* play.click(open);
        yield* play.expect(HtmlLocator.label("Brand")).toBeFocused();
        const form = HtmlLocator.role("form", { name: "Add shoe" });
        yield* play.click(Locator.inside(form, HtmlLocator.role("button", { name: "Cancel" })));
        yield* play.expect(form).toBeAbsent();
        yield* play.expect(open).toBeFocused();

        yield* play.click(open);
        yield* play.click(Locator.inside(form, HtmlLocator.role("button", { name: "Close" })));
        yield* play.expect(open).toBeFocused();
      }),
    );

    it.effect("shows the mileage of each shoe, adds a shoe and retires a shoe", () =>
      Effect.gen(function* () {
        const posts = sent(api, "POST").length;
        const patches = sent(api, "PATCH").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const card = HtmlLocator.role("region", { name: "Shoes" });
        yield* play
          .expect(Locator.inside(card, HtmlLocator.role("heading", { name: "Shoe catalog" })))
          .toExist();
        const meter = HtmlLocator.role("meter", { name: "Tempo pair mileage" });
        yield* play.expect(meter).toExist();
        expect(play.root.get(meter).attrs?.["aria-valuenow"]).toBe("512");
        const over = play.root.get(HtmlLocator.role("meter", { name: "Brooks Ghost 15 mileage" }));
        expect(over.attrs?.["aria-valuenow"]).toBe("700");
        expect(over.attrs?.["aria-valuemax"]).toBe("700");
        expect(over.attrs?.["aria-valuetext"]).toBe("812 of 700 km");

        const limits = HtmlLocator.role("table", { name: "Shoe limits" });
        yield* play
          .expect(limits)
          .toHaveText(
            /^ShoeKmLimit kmLeft kmTempo pair512700188Brooks Ghost 15 Retired812700\u2212112$/u,
          );

        yield* play.click(HtmlLocator.role("button", { name: "Add shoe" }));
        yield* play.type(HtmlLocator.label("Brand"), "Hoka");
        yield* play.type(HtmlLocator.label("Model"), "Clifton 9");
        const form = HtmlLocator.role("form", { name: "Add shoe" });
        yield* play.click(Locator.inside(form, HtmlLocator.role("button", { name: "Add shoe" })));
        yield* play.expect(form).toBeAbsent();
        expect(yield* bodiesOf(Arr.drop(sent(api, "POST"), posts))).toStrictEqual([
          {
            id: expect.any(String),
            brand: "Hoka",
            model: "Clifton 9",
            customName: null,
            startingKm: 0,
            limitKm: 650,
            defaultFamilies: [],
          },
        ]);

        const retire = HtmlLocator.role("button", { name: "Retire Tempo pair" });
        yield* play.click(retire);
        const confirm = HtmlLocator.role("group", { name: "Retire Tempo pair" });
        yield* play.expect(Locator.inside(confirm, Locator.text("512 km, 0 runs"))).toExist();
        yield* play.click(
          Locator.inside(confirm, HtmlLocator.role("button", { name: "Keep shoe" })),
        );
        yield* play.expect(confirm).toBeAbsent();
        expect(Arr.drop(sent(api, "PATCH"), patches)).toStrictEqual([]);

        yield* play.click(retire);
        yield* play.click(Locator.inside(confirm, HtmlLocator.role("button", { name: "Retire" })));
        yield* play.expect(HtmlLocator.role("alert")).toBeAbsent();
        const retired = Arr.drop(sent(api, "PATCH"), patches);
        expect(urlsOf(retired)).toStrictEqual(["http://api.test/shoes/shoe_endorphin"]);
        const [body] = yield* bodiesOf(retired);
        expect(body).toStrictEqual({ retiredAt: expect.any(Number) });
      }),
    );
  });
});

/** The settings of a runner who set a manual CP of 220 W, below the fitted 288 W. */
const manualCpSettings = { ...sampleSettings, cpMode: "manual" as const, manualCpWatts: 220 };

describe("the pages with a manual CP", () => {
  const settingsAnswer = { status: 200, body: { version: 1, settings: manualCpSettings } };
  const api = apiRoutes({
    ...prepareRoutes,
    ...workoutRoutes,
    ...planServer([]).routes,
    "/prediction": { status: 200, body: { ...samplePrediction, cpWatts: 220, cpSource: "manual" } },
    "/settings": settingsAnswer,
    "PATCH /settings": {
      status: 200,
      body: { version: 1, settings: { ...manualCpSettings, distanceUnit: "mi", changeSeq: 7 } },
    },
  });

  layer(appTest("/prepare", api.layer), { buildPerTest: true })("/prepare", (it) => {
    it.effect("checks a workout against the manual CP", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Workouts" }));
        const builder = HtmlLocator.role("region", { name: "Workouts" });
        const inBuilder = (text: string) =>
          Locator.inside(builder, Locator.text(text, { exact: true }));
        yield* play.expect(inBuilder("CP (manual)")).toExist();
        yield* play.expect(inBuilder("220 W")).toExist();
        yield* play.expect(inBuilder("288 W")).toBeAbsent();
      }),
    );
  });

  layer(appTest("/plan", api.layer), { buildPerTest: true })("/plan", (it) => {
    it.effect("shows the CP of the prediction and the split powers as a share of it", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play
          .expect(HtmlLocator.role("table", { name: "Goal needs" }))
          .toHaveText(/CP W220/u);
        const plan = HtmlLocator.role("table", { name: "Race power plan" });
        yield* play.expect(Locator.inside(plan, Locator.text("Total and average"))).toExist();
        const last = (className: string): number =>
          Number.parseInt(
            Arr.match(play.root.all(Locator.inside(plan, Locator.className(className))), {
              onEmpty: () => "",
              onNonEmpty: (cells) => Locator.textOf(Arr.lastNonEmpty(cells)),
            }),
            10,
          );
        const watts = last("rr-plan-power");
        expect(watts).toBeGreaterThan(0);
        expect(Math.abs(last("rr-plan-share") - (watts / 220) * 100)).toBeLessThanOrEqual(1);
      }),
    );
  });

  layer(appTest("/settings", api.layer), { buildPerTest: true })("/settings", (it) => {
    it.effect("keeps a typed CP when the runner changes another setting", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const field = HtmlLocator.label("Manual CP (W)");
        yield* play.expect(field).toExist();
        expect(HtmlLocator.value(play.root.get(field))).toBe("220");
        yield* play.type(field, "250");
        const distance = HtmlLocator.role("group", { name: "Distance" });
        const miles = Locator.inside(distance, HtmlLocator.role("button", { name: "mi" }));
        yield* play.click(miles);
        yield* play.expect(miles).toHaveAttribute("aria-pressed", "true");
        expect(HtmlLocator.value(play.root.get(field))).toBe("250");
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
          yield* play.click(HtmlLocator.role("button", { name: "Save changes" }));
          yield* play.expect(HtmlLocator.role("status")).toHaveText("Run saved.");
          const patches = sent(api, "PATCH");
          expect(urlsOf(patches)).toStrictEqual([`http://api.test/runs/${sampleRun.id}`]);
          expect(yield* bodiesOf(patches)).toStrictEqual([
            {
              title: "Hill reps",
              shoeId: sampleShoe.id,
              effort: 4,
              surface: "trail",
              baseChangeSeq: sampleRun.changeSeq,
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
          yield* play
            .expect(Locator.and(HtmlLocator.role("status"), Locator.className("rr-status")))
            .toHaveText("Run deleted.");
          expect(urlsOf(sent(api, "DELETE"))).toStrictEqual([
            `http://api.test/runs/${sampleRun.id}`,
          ]);
        }),
      );

      it.effect("tells once that a run is deleted: not after a reload, and not after Back", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const router = yield* Router.Router;
          const message = Locator.text("Run deleted.");
          yield* play.click(HtmlLocator.role("button", { name: "Delete run" }));
          yield* play.click(
            Locator.inside(
              HtmlLocator.role("group", { name: "Delete run" }),
              HtmlLocator.role("button", { name: "Delete run" }),
            ),
          );
          yield* play.expect(message).toExist();
          // A reload opens this URL again.
          expect(router.location().url).toBe("/runs");
          yield* router.navigate(AppRoute.Fitness.href());
          yield* play.expect(message).toBeAbsent();
          yield* router.back;
          yield* play.expect(HtmlLocator.role("heading", { name: "Runs", level: 1 })).toExist();
          yield* play.expect(message).toBeAbsent();
        }),
      );
    },
  );
});

describe("the form requests", () => {
  /** The edit form of a run without metadata. */
  const emptyRunForm = {
    title: "",
    family: "",
    shoeId: "",
    effort: "",
    surface: "",
    powerSource: "unknown",
    note: "",
    race: "no" as const,
  };
  const fullRunForm = {
    title: "Tempo",
    family: "steady_hard",
    shoeId: "s1",
    effort: "3",
    surface: "road",
    powerSource: "pod",
    note: "Calm.",
    race: "yes" as const,
  };

  it("turns empty run fields into null and drops values outside the contract", () => {
    const form = {
      title: "  ",
      family: "sprint-ish",
      shoeId: "",
      effort: "9",
      surface: "sand",
      powerSource: "bike",
      note: " Windy. ",
      race: "no" as const,
    };
    expect(runPatch(form, fullRunForm)).toStrictEqual({
      title: null,
      family: null,
      shoeId: null,
      effort: null,
      surface: null,
      powerSource: "unknown",
      note: "Windy.",
      isRace: false,
    });
    expect(runPatch(fullRunForm, emptyRunForm)).toStrictEqual({
      title: "Tempo",
      family: "steady_hard",
      shoeId: "s1",
      effort: 3,
      surface: "road",
      powerSource: "pod",
      note: "Calm.",
      isRace: true,
    });
  });

  it("sends only the run fields that the runner changed", () => {
    expect(runPatch({ ...fullRunForm, title: "Hills" }, fullRunForm)).toStrictEqual({
      title: "Hills",
    });
    expect(runPatch({ ...fullRunForm, note: "" }, fullRunForm)).toStrictEqual({ note: null });
    expect(runPatch({ ...emptyRunForm, title: "  " }, emptyRunForm)).toStrictEqual({});
  });

  it("checks a new shoe: brand and model, a starting km of 0 or more, and a positive limit", () => {
    const form = {
      brand: "Hoka",
      model: "Mach 6",
      customName: "",
      starting: "",
      limit: "",
      unit: "km" as const,
      families: [],
    };
    expect(shoeRequest(form)).toStrictEqual({
      ok: true,
      request: {
        brand: "Hoka",
        model: "Mach 6",
        customName: null,
        startingKm: 0,
        limitKm: null,
        defaultFamilies: [],
      },
    });
    expect(shoeRequest({ ...form, families: ["test", "easy"] })).toMatchObject({
      ok: true,
      request: { defaultFamilies: ["easy", "test"] },
    });
    expect(shoeRequest({ ...form, brand: " " })).toStrictEqual({
      ok: false,
      reason: "Enter a brand and a model.",
    });
    expect(shoeRequest({ ...form, starting: "-1" })).toStrictEqual({
      ok: false,
      reason: "Starting km cannot be negative.",
    });
    expect(shoeRequest({ ...form, limit: "0" })).toStrictEqual({
      ok: false,
      reason: "Limit must be a positive number of km.",
    });
  });

  it("checks a new stretch: a name, a positive distance and a gain of 0 or more", () => {
    const form = {
      unit: "km" as const,
      name: "Bridge",
      distance: "0.4",
      elevationGainM: "0",
      avgGradePct: "2.5",
    };
    expect(stretchRequest(form)).toStrictEqual({
      ok: true,
      request: { name: "Bridge", distanceM: 400, elevationGainM: 0, avgGradePct: 2.5 },
    });
    expect(stretchRequest({ ...form, distance: "0" })).toStrictEqual({
      ok: false,
      reason: "Distance must be a positive number of km.",
    });
    expect(stretchRequest({ ...form, elevationGainM: "-3" })).toStrictEqual({
      ok: false,
      reason: "Gain cannot be negative.",
    });
  });

  it("gives an empty grade the grade of the gain and the distance, and never a grade of 0 %", () => {
    const form = {
      unit: "km" as const,
      name: "Bridge",
      distance: "0,65",
      elevationGainM: "18",
      avgGradePct: "",
    };
    expect(stretchRequest(form)).toStrictEqual({
      ok: true,
      request: { name: "Bridge", distanceM: 650, elevationGainM: 18, avgGradePct: 2.8 },
    });
    expect(stretchRequest({ ...form, elevationGainM: "" })).toStrictEqual({
      ok: false,
      reason: "Enter the gain in m.",
    });
    expect(stretchRequest({ ...form, avgGradePct: "-1,5" })).toMatchObject({
      request: { avgGradePct: -1.5 },
    });
  });

  it("uses the manual CP in manual mode and the fitted CP otherwise", () => {
    expect(
      effectiveCp({ ...sampleSettings, cpMode: "manual", manualCpWatts: 220 }, 288),
    ).toStrictEqual({ watts: 220, source: "manual" });
    expect(effectiveCp({ ...sampleSettings, manualCpWatts: 220 }, 288)).toStrictEqual({
      watts: 288,
      source: "fitted",
    });
    expect(effectiveCp(null, 288)).toStrictEqual({ watts: 288, source: "fitted" });
    expect(
      effectiveCp({ ...sampleSettings, cpMode: "manual", manualCpWatts: null }, 288),
    ).toStrictEqual({ watts: 288, source: "fitted" });
    expect(
      effectiveCp({ ...sampleSettings, cpMode: "manual", manualCpWatts: null }, null),
    ).toBeNull();
  });
});

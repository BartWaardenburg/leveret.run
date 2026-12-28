import { describe, expect, it, layer } from "@effect/vitest";
import { palette } from "@leveret/tokens/tokens";
import { reedRhythmStyle } from "@leveret/ui/styles";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { FocusProbe } from "../src/app/focus.ts";
import { fitnessStyle } from "../src/app/pages/fitness/styles.ts";
import { raceStyle } from "../src/app/pages/plan/raceStyle.ts";
import { builderStyle } from "../src/app/pages/prepare/builderStyle.ts";
import { reviewStyle } from "../src/app/pages/review/reviewStyle.ts";
import { AppRoute } from "../src/app/routes.ts";
import { setupStyle } from "../src/app/setupStyle.ts";
import {
  apiRoutes,
  prepareRoutes,
  sampleRoute,
  sampleRun,
  sampleSettings,
  sampleStretch,
  signedInRoutes,
} from "./apiFake.ts";

/** Reads the focus of the test host, which has no document. */
const testProbe = Layer.effect(
  FocusProbe,
  Effect.map(TestHtmlHost.TestHtmlHost, (host) =>
    Effect.sync(() => host.activeElement() === undefined),
  ),
);

const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api, testProbe).pipe(
    Layer.provideMerge(TestHtmlHost.layer()),
    Layer.provideMerge(TestHost.layer()),
  );

const drawn = {
  ...sampleRoute,
  id: "route_drawn",
  name: "Drawn loop",
  controlPoints: [
    { lat: 52.09, lon: 5.12 },
    { lat: 52.1, lon: 5.13 },
  ],
};

const api = apiRoutes({
  ...signedInRoutes,
  ...prepareRoutes,
  "/routes": { status: 200, body: { version: 1, routes: [drawn] } },
  "/settings": { status: 200, body: { version: 1, settings: sampleSettings } },
  "POST /stretches": { status: 200, body: { version: 1, stretch: sampleStretch } },
});

const button = (name: string) => HtmlLocator.role("button", { name });
const tab = (name: string) => HtmlLocator.role("tab", { name });
const open = HtmlPlay.make(App, Router.props(AppRoute));

/** Expects that each body row of the table with `name` starts with a row head. */
const expectRowHeads = (play: Effect.Success<typeof open>, name: string | RegExp) =>
  Effect.gen(function* () {
    const table = HtmlLocator.role("table", { name });
    yield* play.expect(table).toExist();
    const rows = play.root.all(
      Locator.inside(table, Locator.inside(Locator.tag("tbody"), Locator.tag("tr"))),
    );
    // A row of one cell spans the table, so it names a group and not a record.
    const records = Arr.filter(rows, (row) => (row.children ?? []).length > 1);
    expect(records.length).toBeGreaterThan(0);
    for (const row of records) {
      expect(row.children?.[0]?.attrs?.["scope"]).toBe("row");
    }
  });

for (const [url, name] of [
  ["/prepare/routes/new", "New route"],
  ["/prepare/routes/route_drawn/edit", "Edit route"],
] as const) {
  layer(appTest(url, api.layer), { buildPerTest: true })(url, (it) => {
    it.effect("has a main heading and a title of its own", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(HtmlLocator.role("application", { name: "Route map" })).toExist();
        yield* play.expect(HtmlLocator.role("heading", { name, level: 1 })).toExist();
        expect(play.root.all(Locator.tag("h1"))).toHaveLength(1);
        expect(play.root.head().title).toBe(`Leveret: ${name}`);
      }),
    );
  });
}

layer(appTest("/prepare", api.layer), { buildPerTest: true })("the prepare page", (it) => {
  it.effect("moves the focus into the new stretch form and back to its button", () =>
    Effect.gen(function* () {
      const play = yield* open;
      yield* play.click(tab("Stretches"));
      yield* play.click(button("New stretch"));
      yield* play.expect(HtmlLocator.label("Name")).toBeFocused();
      yield* play.click(button("Cancel"));
      yield* play.expect(button("New stretch")).toBeFocused();

      yield* play.click(button("New stretch"));
      yield* play.type(HtmlLocator.label("Name"), "Dike sprint");
      yield* play.type(HtmlLocator.label("Distance (km)"), "0.8");
      yield* play.type(HtmlLocator.label("Gain (m)"), "6");
      yield* play.click(button("Save stretch"));
      yield* play.expect(button("New stretch")).toBeFocused();
    }),
  );

  it.effect("has row heads in the tables of the attempts and of the workout steps", () =>
    Effect.gen(function* () {
      const play = yield* open;
      yield* play.click(tab("Stretches"));
      yield* expectRowHeads(play, "Water tower climb attempts");
      yield* play.click(tab("Workouts"));
      yield* expectRowHeads(play, "Workout steps");
    }),
  );

  it.effect("names the W' chart by its lowest and its last value", () =>
    Effect.gen(function* () {
      const play = yield* open;
      yield* play.click(tab("Workouts"));
      yield* play
        .expect(
          HtmlLocator.role("img", {
            name: /^W' balance over the workout: floor \d+%.*, finish \d+%$/u,
          }),
        )
        .toExist();
    }),
  );

  it.effect("puts the routes one heading level under the page", () =>
    Effect.gen(function* () {
      const play = yield* open;
      yield* play.expect(HtmlLocator.role("heading", { name: "Drawn loop", level: 2 })).toExist();
    }),
  );
});

layer(appTest("/fitness", api.layer), { buildPerTest: true })("the fitness page", (it) => {
  it.effect("has row heads in the tables of the days and of the critical power", () =>
    Effect.gen(function* () {
      const play = yield* open;
      yield* expectRowHeads(play, "Fitness, fatigue and form");
      yield* expectRowHeads(play, /critical power|CP history/iu);
    }),
  );

  it.effect("draws an edge around each load bar", () =>
    Effect.gen(function* () {
      const play = yield* open;
      const bars = play.root.all(
        Locator.inside(Locator.attr("data-series", "load"), Locator.tag("rect")),
      );
      expect(bars.length).toBeGreaterThan(0);
      for (const bar of bars) {
        expect([bar.attrs?.["stroke"], bar.attrs?.["fill"]]).toStrictEqual([
          bar.attrs?.["data-test"] === "true" ? palette.ink : "#8E8578",
          bar.attrs?.["data-test"] === "true" ? palette.ink : palette.line,
        ]);
      }
    }),
  );
});

const yearApi = apiRoutes({
  ...signedInRoutes,
  "/fitness": {
    status: 200,
    body: {
      version: 1,
      latestCpWatts: 288,
      series: Arr.makeBy(365, (index) => ({
        date: DateTime.formatIsoDateUtc(
          DateTime.makeUnsafe(1_760_000_000_000 + index * 86_400_000),
        ),
        load: 40 + (index % 60),
        fitness: 40,
        fatigue: 50,
        form: -10,
      })),
      cpHistory: [],
    },
  },
});

layer(appTest("/fitness", yearApi.layer), { buildPerTest: true })("a year of load", (it) => {
  it.effect("keeps an edge of one screen pixel on each bar at each width", () =>
    Effect.gen(function* () {
      const play = yield* open;
      yield* play.click(button("1 year"));
      const bars = play.root.all(
        Locator.inside(Locator.attr("data-series", "load"), Locator.tag("rect")),
      );
      expect(bars).toHaveLength(365);
      for (const { attrs } of bars) {
        expect([attrs?.["stroke-width"], attrs?.["vector-effect"]]).toStrictEqual([
          "1",
          "non-scaling-stroke",
        ]);
        expect(Number(attrs?.["width"])).toBeGreaterThan(0);
      }
    }),
  );
});

layer(appTest("/settings", api.layer), { buildPerTest: true })("the settings", (it) => {
  it.effect("has row heads in the table of the zones", () =>
    Effect.gen(function* () {
      const play = yield* open;
      yield* play.click(tab("Zones"));
      yield* expectRowHeads(play, "Power zones");
    }),
  );

  it.effect("draws the button that saves the zones as a solid button", () =>
    Effect.gen(function* () {
      const play = yield* open;
      yield* play.click(tab("Zones"));
      expect(play.root.get(button("Save zones")).attrs?.["class"]).toContain("rr-set-btn-solid");
    }),
  );

  it.effect("names the export link by its visible text", () =>
    Effect.gen(function* () {
      const play = yield* open;
      yield* play.click(tab("Account"));
      const [link] = play.root.all(Locator.className("rr-set-export"));
      expect(link).toBeDefined();
      expect(link?.attrs?.["aria-label"]).toBeUndefined();
    }),
  );
});

layer(appTest("/runs", api.layer), { buildPerTest: true })("the runs list", (it) => {
  it.effect("names each signature by the pace and the heart rate of its run", () =>
    Effect.gen(function* () {
      const play = yield* open;
      yield* play
        .expect(
          HtmlLocator.role("img", {
            name: "Signature: pace 5:00 to 5:35 per km, heart rate 140 to 149 bpm",
          }),
        )
        .toExist();
    }),
  );
});

layer(appTest(`/runs/${sampleRun.id}`, api.layer), { buildPerTest: true })("a run", (it) => {
  it.effect("tells the values of the samples at a chosen time", () =>
    Effect.gen(function* () {
      const play = yield* open;
      const chart = HtmlLocator.role("slider", { name: "Samples: Power, Heart rate, Pace" });
      yield* play.focus(chart);
      yield* play.keydown(chart, "Home");
      yield* play
        .expect(chart)
        .toHaveAttribute("aria-valuetext", /^0:00.*, Power 250 W, Heart rate 130 bpm, Pace /u);
    }),
  );
});

layer(appTest(`/runs/${sampleRun.id}`, api.layer), { buildPerTest: true })(
  "the delete confirmation of a run",
  (it) => {
    const opener = Locator.inside(Locator.className("rr-rv-actions"), button("Delete run"));
    const confirmation = HtmlLocator.role("dialog", { name: "Delete run" });

    it.effect("opens as a dialog, and gives the focus back to its button", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.expect(opener).toHaveAttribute("aria-haspopup", "dialog");
        yield* play.expect(confirmation).toBeAbsent();
        yield* play.click(opener);
        yield* play.expect(confirmation).toExist();
        yield* play.click(button("Keep run"));
        yield* play.expect(confirmation).toBeAbsent();
        yield* play.expect(opener).toBeFocused();
      }),
    );

    it.effect("closes on Escape, and gives the focus back to its button", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(opener);
        yield* play.expect(confirmation).toExist();
        yield* play.fire(confirmation, "cancel", { cancelable: true });
        yield* play.expect(confirmation).toBeAbsent();
        yield* play.expect(opener).toBeFocused();
      }),
    );
  },
);

const formApi = apiRoutes({
  ...signedInRoutes,
  "/fitness": {
    status: 200,
    body: {
      version: 1,
      latestCpWatts: 288,
      series: Arr.map([-17, 28], (form, index) => ({
        date: `2026-10-1${index + 4}`,
        load: 40,
        fitness: 40,
        fatigue: 40 - form,
        form,
      })),
      cpHistory: [],
    },
  },
});

layer(appTest("/fitness", formApi.layer), { buildPerTest: true })("a small form scale", (it) => {
  it.effect("has no two form labels on top of each other", () =>
    Effect.gen(function* () {
      const play = yield* open;
      const axis = Locator.className("rr-fit-chart-axis");
      const labels = Arr.filter(play.root.all(Locator.inside(axis, Locator.tag("text"))), (node) =>
        Str.startsWith("\u2212")(Locator.textOf(node)),
      );
      const heights = Arr.map(labels, ({ attrs }) => Number(attrs?.["y"]));
      expect(heights.length).toBeGreaterThan(0);
      for (const [index, height] of heights.entries()) {
        expect(height - (heights[index - 1] ?? 0)).toBeGreaterThan(11);
      }
    }),
  );
});

describe("the focus inside a card that cuts off its outside (WCAG 2.2 AA, 2.4.7)", () => {
  it("is an outline inside the edge", () => {
    for (const [sheet, selector] of [
      [reviewStyle, ".rr-rv-steps > .rr-table-wrap"],
      [fitnessStyle, ".rr-fit-history > .rr-table-wrap"],
      [reedRhythmStyle, ".rr-prep-stretch-row"],
    ] as const) {
      expect(sheet).toContain(`${selector}:focus-visible { outline-offset: -2px !important;`);
    }
  });

  it("follows the round corners of the card where it touches them", () => {
    expect(reviewStyle).toMatch(
      /\.rr-rv-steps > \.rr-table-wrap:focus-visible \{[^}]*border-radius: var\(--radius-lg\);/u,
    );
    expect(fitnessStyle).toContain(
      ".rr-fit-history > .rr-table-wrap:last-child:focus-visible { border-radius: 0 0 var(--radius-lg) var(--radius-lg); }",
    );
    expect(reedRhythmStyle).toContain(
      ".rr-prep-stretch-list > :last-child li:last-child > .rr-prep-stretch-row:focus-visible { border-radius: 0 0 var(--radius-lg) var(--radius-lg); }",
    );
  });

  it("is around the card of the split table, whose sticky column covers a ring inside it", () => {
    expect(raceStyle).toContain(
      ".rr-plan-splits:has(> .rr-table-wrap:focus-visible) { outline: 2px solid var(--color-olive); outline-offset: 2px; }",
    );
  });
});

describe("the buttons of the setup pages", () => {
  it("are deep olive with paper text, as each solid button", () => {
    for (const selector of [".rr-set-btn-solid", ".rr-onb-primary"]) {
      const [, rule = ""] = Str.split(`\n${selector} {`)(setupStyle);
      expect(Str.split("}")(rule)[0]).toMatch(
        /background: var\(--color-deep-olive\);.*color: var\(--color-paper\);/u,
      );
    }
  });

  it("are 24 px high or more without a box (WCAG 2.2 AA, 2.5.8)", () => {
    for (const selector of [".rr-set-textbtn", "button.rr-set-session-end"]) {
      const [, rule = ""] = Str.split(`\n${selector} {`)(setupStyle);
      expect(Str.split("}")(rule)[0]).toContain("min-height: 24px;");
    }
  });
});

it("shows the example of a pairing code in the label colour (WCAG 2.2 AA, 1.4.3)", () => {
  expect(setupStyle).toContain(
    ".rr-onb-code-input::placeholder { color: var(--color-label); opacity: 1; }",
  );
});

describe("the edge of a field of the setup pages (WCAG 2.2 AA, 1.4.11)", () => {
  it("is the edge of the shared fields", () => {
    expect(setupStyle).toMatch(/\.rr-set-well \{[^}]*box-shadow: 0 0 0 1px #8E8578;/u);
    expect(setupStyle).toMatch(/\.rr-set-zone-input \{[^}]*box-shadow: 0 0 0 1px #8E8578;/u);
    expect(setupStyle).toMatch(/\.rr-onb-code-panel \{[^}]*box-shadow: 0 0 0 1px #8E8578;/u);
    expect(builderStyle).toMatch(
      /\.rr-builder-name input \{[^}]*border-bottom: 1px solid #8E8578;/u,
    );
  });
});

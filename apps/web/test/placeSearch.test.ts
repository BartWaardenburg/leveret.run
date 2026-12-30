import { afterEach, beforeEach, describe, expect, layer, vi } from "@effect/vitest";
import type { MapPlace } from "@leveret/contract/Maps";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestGlobalEvents } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { LeveretMapMount, MapJump } from "../src/app/map/MapCanvas.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  type Answer,
  type ApiFake,
  apiRoutes,
  prepareRoutes,
  type Received,
  session,
  tilesAnswer,
  unauthorized,
} from "./apiFake.ts";
import { drawnRoute } from "./routeFake.ts";

const FIELD = HtmlLocator.role("combobox", { name: "Search places" });
const LIST = HtmlLocator.role("listbox", { name: "Places" });
const PLACE_ROW = Locator.attr("class", "rr-place-option");
const NOTE = Locator.attr("class", "rr-place-note");
const ACTIVE = Locator.inside(LIST, Locator.attr("aria-selected", "true"));

const place = (name: string, kind: MapPlace["kind"], region: string): MapPlace => ({
  name,
  kind,
  region,
  lon: 5.88,
  lat: 52.12,
  rank: 1,
});

/** The three rows of the Paper board. */
const HOENDER = [
  place("Hoenderloo", "village", "Apeldoorn"),
  place("Hoenderloo, Deelense Veld", "heath", ""),
  place("Hoenderloose Bos", "forest", "Apeldoorn"),
];

const found = (places: ReadonlyArray<MapPlace>, delay = 0): Answer => ({
  status: 200,
  body: { places },
  delay,
});

const appTest = (api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: "/prepare/routes/new" }),
    AtomRegistry.layer,
    api,
  ).pipe(Layer.provideMerge(TestHost.layer()));

type PlacesAnswer = Answer | ((request: Received) => Answer);

/** The answers of an API with map tiles, one saved route and a place search. */
const mapRoutes = (places: PlacesAnswer) => ({
  ...prepareRoutes,
  "/routes": { status: 200, body: { version: 1, routes: [drawnRoute] } },
  "/map/manifest": tilesAnswer,
  "/map/places": places,
});

const fakeApi = (places: PlacesAnswer): ApiFake => apiRoutes(mapRoutes(places));

/** The search parameters of a request. */
const paramsOf = ({ query, url }: Received): URLSearchParams =>
  new URLSearchParams(query === "" ? new URL(url).search : query);

/** The parameters of the place searches that the API received. */
const searches = (api: ApiFake): ReadonlyArray<Readonly<Record<string, string>>> =>
  Arr.map(
    Arr.filter(api.requests, ({ url }) => Str.includes("/map/places")(url)),
    (request) => Rec.fromEntries(paramsOf(request)),
  );

/** The new route page with a live map at 52.37, 4.9. */
const openLive = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* play.mounted(LeveretMapMount, { type: "ready" });
  yield* play.mounted(LeveretMapMount, {
    type: "moved",
    metresPerPixel: 2,
    center: { lon: 4.9, lat: 52.37 },
  });
  return play;
});

/** Lets the wait of the search pass, and the answer arrive. */
const passSearch = Effect.andThen(TestClock.adjust("200 millis"), TestHost.settle);

const JumpArgs = Schema.Struct({
  jump: Schema.NullOr(MapJump),
  data: Schema.Struct({ waypoints: Schema.Array(Schema.Unknown) }),
});

/** The camera move and the waypoints that the live map got last. */
const mapArgs = Effect.gen(function* () {
  const test = yield* TestHost.TestHost;
  const mounts = Arr.filter(test.host.mounts(), ({ mount }) => mount.name === "LeveretMap");
  return yield* Effect.forEach(mounts, ({ mount }) =>
    Schema.decodeUnknownEffect(JumpArgs)(mount.args),
  );
});

/** The map after camera move `seq`, without a waypoint. */
const jumped = (seq: number, zoom: number, lat = 52.12, lon = 5.88) => [
  { jump: { seq, lon, lat, zoom }, data: { waypoints: [] } },
];

describe("the place search of the route builder", () => {
  const api = fakeApi(found(HOENDER));

  layer(appTest(api.layer), { buildPerTest: true })("keys", (it) => {
    it.effect("asks once, 200 ms after the last key, for places near the camera", () =>
      Effect.gen(function* () {
        const before = searches(api).length;
        const play = yield* openLive;
        yield* play.type(FIELD, "H");
        yield* play.type(FIELD, "Hoe");
        yield* TestClock.adjust("199 millis");
        yield* play.type(FIELD, " Hoender ");
        yield* TestClock.adjust("199 millis");
        expect(searches(api).slice(before)).toStrictEqual([]);
        yield* passSearch;
        expect(searches(api).slice(before)).toStrictEqual([
          { q: "Hoender", near: "4.9000,52.3700", limit: "6" },
        ]);
        yield* play.expect(PLACE_ROW).toHaveCount(3);
        yield* play.expect(ACTIVE).toHaveText("HoenderlooVillage, Apeldoorn");
      }),
    );

    it.effect("moves through the rows with the arrow keys, and chooses with Enter", () =>
      Effect.gen(function* () {
        const play = yield* openLive;
        yield* play.expect(FIELD).toHaveAttribute("aria-expanded", "false");
        yield* play.focus(FIELD);
        yield* play.type(FIELD, "Hoender");
        yield* passSearch;
        yield* play.expect(FIELD).toHaveAttribute("aria-expanded", "true");
        yield* play.expect(FIELD).toHaveAttribute("aria-activedescendant", /option.*0$/u);
        yield* play.keydown(FIELD, "ArrowUp");
        yield* play.expect(FIELD).toHaveAttribute("aria-activedescendant", /option.*2$/u);
        yield* play.keydown(FIELD, "ArrowDown");
        yield* play.keydown(FIELD, "ArrowDown");
        yield* play.expect(FIELD).toHaveAttribute("aria-activedescendant", /option.*1$/u);
        yield* play.expect(ACTIVE).toHaveText("Hoenderloo, Deelense VeldHeath");
        yield* play.keydown(FIELD, "Enter");
        expect(yield* mapArgs).toStrictEqual(jumped(1, 14));
        yield* play.expect(FIELD).toHaveAttribute("aria-expanded", "false");
        yield* play.expect(FIELD).toHaveValue("Hoenderloo, Deelense Veld");
        yield* play.expect(PLACE_ROW).toBeAbsent();
      }),
    );

    it.effect("closes with Escape, opens with an arrow key, and clears with a second Escape", () =>
      Effect.gen(function* () {
        const play = yield* openLive;
        yield* play.type(FIELD, "Hoender");
        yield* passSearch;
        yield* play.keydown(FIELD, "Escape");
        yield* play.expect(PLACE_ROW).toBeAbsent();
        yield* play.expect(FIELD).toHaveValue("Hoender");
        yield* play.keydown(FIELD, "ArrowDown");
        yield* play.expect(PLACE_ROW).toHaveCount(3);
        yield* play.keydown(FIELD, "Escape");
        yield* play.keydown(FIELD, "Escape");
        yield* play.expect(FIELD).toHaveValue("");
        expect(yield* mapArgs).toMatchObject([{ jump: null }]);
      }),
    );

    it.effect("moves the map to a pressed row and adds no waypoint", () =>
      Effect.gen(function* () {
        const play = yield* openLive;
        yield* play.focus(FIELD);
        yield* play.type(FIELD, "Hoender");
        yield* passSearch;
        yield* play.click(Locator.text("Hoenderloose Bos"));
        expect(yield* mapArgs).toStrictEqual(jumped(1, 14));
        yield* play.expect(PLACE_ROW).toBeAbsent();
      }),
    );

    it.effect("moves to coordinates on Enter without a request, also key by key", () =>
      Effect.gen(function* () {
        const before = searches(api).length;
        const play = yield* openLive;
        const text = "52.12, 5.87";
        for (const end of Arr.range(1, text.length)) {
          yield* play.type(FIELD, Str.slice(0, end)(text));
          yield* passSearch;
        }
        yield* play.expect(PLACE_ROW).toHaveText("52.12, 5.87Coordinates");
        yield* play.keydown(FIELD, "Enter");
        expect(yield* mapArgs).toStrictEqual(jumped(1, 14, 52.12, 5.87));
        yield* play.expect(PLACE_ROW).toBeAbsent();
        // The same text moves the map back after a pan.
        yield* play.keydown(FIELD, "Enter");
        expect(yield* mapArgs).toStrictEqual(jumped(2, 14, 52.12, 5.87));
        expect(searches(api)).toHaveLength(before);
      }),
    );
  });
});

describe("the answers of the place search", () => {
  const api = fakeApi((request) => {
    switch (paramsOf(request).get("q")) {
      case "Ede":
        return found([place("Ede", "town", "Arnhem")], 1000);
      case "Eindhoven":
        return found([place("Eindhoven", "city", "")]);
      case "Broken":
        return { status: 500, body: {} };
      default:
        return found([]);
    }
  });

  layer(appTest(api.layer), { buildPerTest: true })("answers", (it) => {
    it.effect("drops the late answer of an earlier text", () =>
      Effect.gen(function* () {
        const play = yield* openLive;
        yield* play.type(FIELD, "Ede");
        yield* passSearch;
        yield* play.type(FIELD, "Eindhoven");
        yield* passSearch;
        yield* play.expect(PLACE_ROW).toHaveText("EindhovenCity");
        yield* TestClock.adjust("2 seconds");
        yield* TestHost.settle;
        yield* play.expect(PLACE_ROW).toHaveText("EindhovenCity");
        yield* play.keydown(FIELD, "Enter");
        expect(yield* mapArgs).toStrictEqual(jumped(1, 11));
      }),
    );

    it.effect("offers no row of the earlier text while an answer is due", () =>
      Effect.gen(function* () {
        const play = yield* openLive;
        yield* play.type(FIELD, "Eindhoven");
        yield* passSearch;
        yield* play.type(FIELD, "Ede");
        yield* play.expect(PLACE_ROW).toBeAbsent();
        yield* play.expect(FIELD).toHaveAttribute("aria-expanded", "false");
        yield* play.keydown(FIELD, "ArrowDown");
        yield* play.keydown(FIELD, "Enter");
        yield* play.expectIgnored();
        expect(yield* mapArgs).toMatchObject([{ jump: null }]);
        yield* TestClock.adjust("2 seconds");
        yield* TestHost.settle;
        yield* play.expect(PLACE_ROW).toHaveText("EdeTown, Arnhem");
        yield* play.keydown(FIELD, "Enter");
        expect(yield* mapArgs).toStrictEqual(jumped(1, 12));
        yield* play.keydown(FIELD, "ArrowDown");
        yield* play.expect(PLACE_ROW).toBeAbsent();
      }),
    );

    it.effect("keeps the list closed when the answer comes after the runner left the field", () =>
      Effect.gen(function* () {
        const play = yield* openLive;
        yield* play.focus(FIELD);
        yield* play.type(FIELD, "Ede");
        yield* play.blur(FIELD);
        yield* TestClock.adjust("2 seconds");
        yield* TestHost.settle;
        yield* play.expect(PLACE_ROW).toBeAbsent();
      }),
    );

    it.effect("says that no place matches, and that the search has no answer", () =>
      Effect.gen(function* () {
        const play = yield* openLive;
        yield* play.type(FIELD, "Nowhere");
        yield* play.expect(NOTE).toHaveText("");
        yield* passSearch;
        yield* play.expect(NOTE).toHaveText("No place found");
        yield* play.expect(FIELD).toHaveAttribute("aria-expanded", "false");
        yield* play.type(FIELD, "Broken");
        yield* passSearch;
        yield* play.expect(NOTE).toHaveText("Search unavailable");
        yield* play.type(FIELD, "B");
        yield* play.expect(NOTE).toHaveText("");
      }),
    );
  });
});

describe("the place search on two pages", () => {
  const browser = { signedIn: true };
  const api = apiRoutes({
    ...mapRoutes(found(HOENDER)),
    "/auth/session": () => (browser.signedIn ? session : unauthorized),
  });

  /** The session starts or ends in another tab, and this page hears it. */
  const inOtherTab = (signedIn: boolean) =>
    Effect.gen(function* () {
      browser.signedIn = signedIn;
      yield* TestGlobalEvents.fireCustomEvent("leveret:session-marker");
      yield* TestHost.settle;
    });

  beforeEach(() => {
    vi.stubGlobal("localStorage", undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  layer(Layer.provideMerge(appTest(api.layer), TestGlobalEvents.layer))("ids", (it) => {
    it.effect("has its own ids beside a page that stays mounted for its unsaved changes", () =>
      Effect.gen(function* () {
        const play = yield* openLive;
        yield* inOtherTab(false);
        const router = yield* Router.Router;
        yield* router.navigate(AppRoute.RouteEditor.href({ params: { routeId: drawnRoute.id } }));
        yield* inOtherTab(true);
        const editor = HtmlLocator.role("region", { name: "Edit route" });
        const map = Locator.inside(editor, Locator.attr("class", "rr-map-canvas"));
        yield* play.mounted(map, LeveretMapMount, { type: "ready" });
        const lists = Locator.all(play.root.container, Locator.attr("class", "rr-place-list"));
        const ids = Arr.map(lists, ({ attrs }) => attrs["id"]);
        expect(ids).toHaveLength(2);
        expect(Arr.dedupe(ids)).toHaveLength(2);
      }),
    );
  });
});

describe("the place search without a live map", () => {
  layer(appTest(fakeApi(found([])).layer))("slow tiles", (it) => {
    it.effect("waits until the map is ready, also after the camera moved", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.mounted(LeveretMapMount, {
          type: "moved",
          metresPerPixel: 2,
          center: { lon: 4.9, lat: 52.37 },
        });
        yield* play.expect(FIELD).toBeAbsent();
        yield* play.mounted(LeveretMapMount, { type: "ready" });
        yield* play.expect(FIELD).toExist();
      }),
    );
  });

  const noTiles = apiRoutes(prepareRoutes);

  layer(appTest(noTiles.layer))("no tiles", (it) => {
    it.effect("does not show", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* TestHost.settle;
        yield* play.expect(Locator.text("Map unavailable")).toExist();
        yield* play.expect(FIELD).toBeAbsent();
      }),
    );
  });

  layer(appTest(fakeApi(found([])).layer))("failed map", (it) => {
    it.effect("goes away when the map fails", () =>
      Effect.gen(function* () {
        const play = yield* openLive;
        yield* play.expect(FIELD).toExist();
        yield* play.mounted(LeveretMapMount, { type: "failed", reason: "No map tile loaded." });
        yield* play.expect(FIELD).toBeAbsent();
      }),
    );
  });
});

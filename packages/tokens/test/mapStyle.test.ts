import { describe, expect, it } from "@effect/vitest";
import {
  createExpression,
  featureFilter,
  validateStyleMin,
} from "@maplibre/maplibre-gl-style-spec";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  MAP_CHEVRON_IMAGE,
  MAP_CHEVRON_PATH,
  MAP_CHEVRON_SIZE,
  mapChevronAlpha,
} from "../src/mapChevron.ts";
import {
  leveretMapStyle,
  MAP_ATTRIBUTION,
  MAP_FONTS,
  MAP_HEATH_KINDS,
  MAP_PARK_KINDS,
  MAP_SAND_KINDS,
  MAP_WOODS_KINDS,
  type MapStyleOptions,
} from "../src/mapStyle.ts";
import {
  mapRouteThemes,
  type MapTheme,
  type MapThemeName,
  mapThemes,
  routeLensRamps,
  routeToneColors,
} from "../src/mapTheme.ts";
import { MAP_STYLE_FILES, mapStyleText } from "../src/render.ts";

const TILES = "https://tiles.example.org/{z}/{x}/{y}.mvt";
const GLYPHS = "https://tiles.example.org/fonts/{fontstack}/{range}.pbf";

const themes: ReadonlyArray<MapThemeName> = ["light", "dark"];

const levels: ReadonlyArray<Omit<MapStyleOptions, "theme">> = [
  { tiles: null, glyphs: null },
  { tiles: TILES, glyphs: null },
  { tiles: TILES, glyphs: GLYPHS },
];

const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

/** Each string value in a JSON value, at any depth. */
const strings = (value: unknown): ReadonlyArray<string> => {
  if (typeof value === "string") {
    return [value];
  }
  if (Arr.isArray(value)) {
    return Arr.flatMap(value, strings);
  }
  if (typeof value === "object" && value !== null) {
    return Arr.flatMap(Rec.values(value), strings);
  }
  return [];
};

/** The layers that draw text and so need the glyph files. */
const textLayers = (style: ReturnType<typeof leveretMapStyle>) =>
  Arr.filter(
    style.layers,
    (layer) => layer.type === "symbol" && layer.layout?.["text-field"] !== undefined,
  );

/** The ids of the layers, without the road names, that take one feature of a source layer. */
const layersOf = (
  sourceLayer: string,
  properties: Readonly<Record<string, string | boolean>>,
): ReadonlyArray<string> => {
  const { layers } = leveretMapStyle({ theme: "light", tiles: TILES, glyphs: GLYPHS });
  return Arr.map(
    Arr.filter(
      layers,
      (layer) =>
        layer.type !== "background" &&
        layer["source-layer"] === sourceLayer &&
        (sourceLayer === "places" || layer.type !== "symbol") &&
        featureFilter(layer.filter, `${layer.id}.filter`).filter(
          { zoom: 15 },
          { type: 2, properties },
        ),
    ),
    (layer) => layer.id,
  );
};

/** The WCAG relative luminance of a `#RRGGBB` colour. */
const luminance = (hex: string): number => {
  const [red = 0, green = 0, blue = 0] = Arr.map([1, 3, 5], (start) => {
    const channel = Number.parseInt(Str.slice(start, start + 2)(hex), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

const contrast = (one: string, other: string): number => {
  const [first, second] = [luminance(one), luminance(other)];
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
};

/** MapLibre draws a pixel of a distance field at this alpha or more. */
const SDF_EDGE_ALPHA = 192;

describe("the Leveret Heath map style", () => {
  it("validates at each level for both themes", () => {
    for (const theme of themes) {
      for (const level of levels) {
        expect(validateStyleMin(leveretMapStyle({ theme, ...level }))).toStrictEqual([]);
      }
    }
  });

  it("makes no tile, glyph or label request without tiles", () => {
    const style = leveretMapStyle({ theme: "light", tiles: null, glyphs: GLYPHS });
    expect(style.glyphs).toBeUndefined();
    expect(Rec.keys(style.sources)).toStrictEqual(["leveret-route"]);
    expect(textLayers(style)).toStrictEqual([]);
    expect(Arr.filter(style.layers, (layer) => layer.type === "background")).toStrictEqual([]);
  });

  it("draws the base map without labels when the glyphs are absent", () => {
    const style = leveretMapStyle({ theme: "dark", tiles: TILES, glyphs: null });
    expect(style.glyphs).toBeUndefined();
    expect(style.sources["leveret"]).toMatchObject({ type: "vector", tiles: [TILES] });
    expect(textLayers(style)).toStrictEqual([]);
  });

  it("labels the base map with the three font stacks when the glyphs exist", () => {
    const style = leveretMapStyle({ theme: "light", tiles: TILES, glyphs: GLYPHS });
    expect(style.glyphs).toBe(GLYPHS);
    expect(style.sources["leveret"]).toMatchObject({ attribution: MAP_ATTRIBUTION });
    const fonts = Arr.dedupe(
      Arr.flatMap(style.layers, (layer) =>
        layer.type === "symbol" ? strings(layer.layout?.["text-font"]) : [],
      ),
    );
    expect(Arr.sort(fonts, Order.String)).toStrictEqual(
      Arr.sort(Rec.values(MAP_FONTS), Order.String),
    );
  });

  it("holds no dot separator and no em-dash in any string", () => {
    for (const theme of themes) {
      const text = Arr.join(
        strings(leveretMapStyle({ theme, tiles: TILES, glyphs: GLYPHS })),
        "\n",
      );
      expect(text).not.toMatch(/[\u00B7\u2022\u2014]/u);
    }
  });

  it("draws each route tone in the colour of the shared tone table", () => {
    const style = leveretMapStyle({ theme: "light", tiles: null, glyphs: null });
    const line = Option.getOrNull(
      Arr.findFirst(style.layers, (layer) => layer.id === "route_line"),
    );
    const under = Option.getOrNull(
      Arr.findFirst(style.layers, (layer) => layer.id === "route_line_under"),
    );
    const tones = routeToneColors.light;
    expect(line?.type === "line" ? line.paint?.["line-color"] : null).toStrictEqual([
      "coalesce",
      ["get", "color"],
      [
        "match",
        ["get", "tone"],
        "easy",
        tones.easy,
        ["in", "run"],
        tones.in,
        "over",
        tones.over,
        tones.route,
      ],
    ]);
    expect(tones.run).toBe(tones.in);
    expect(under?.type === "line" ? under.paint?.["line-color"] : null).toStrictEqual([
      "coalesce",
      ["get", "color"],
      tones.under,
    ]);
  });

  it.effect("writes one phone file per theme, as the full style with two placeholders", () =>
    Effect.gen(function* () {
      expect(Arr.map(MAP_STYLE_FILES, ({ theme }) => theme)).toStrictEqual(themes);
      for (const theme of themes) {
        const expected = yield* encodeJson(
          leveretMapStyle({ theme, tiles: "__TILES__", glyphs: "__GLYPHS__" }),
        );
        const text = yield* mapStyleText(theme);
        expect(Str.replaceAll(/\s/gu, "")(text)).toBe(Str.replaceAll(/\s/gu, "")(expected));
        expect(text).toContain('"glyphs": "__GLYPHS__"');
      }
    }),
  );

  it("names each layer once and gives each land use kind one fill", () => {
    for (const theme of themes) {
      const ids = Arr.map(
        leveretMapStyle({ theme, tiles: TILES, glyphs: GLYPHS }).layers,
        (layer) => layer.id,
      );
      expect(Arr.dedupe(ids)).toStrictEqual(ids);
    }
    const kinds = [...MAP_WOODS_KINDS, ...MAP_PARK_KINDS, ...MAP_HEATH_KINDS, ...MAP_SAND_KINDS];
    expect(Arr.dedupe(kinds)).toStrictEqual(kinds);
    for (const kind of [...kinds, "industrial", "school", "pedestrian"]) {
      expect(layersOf("landuse", { kind })).toHaveLength(1);
    }
    for (const kind of ["national_park", "protected_area", "nature_reserve"]) {
      expect(layersOf("landuse", { kind })).toStrictEqual([]);
    }
  });

  it("draws each kind of path and road in its own layers", () => {
    const drawn = (properties: Readonly<Record<string, string | boolean>>) =>
      layersOf("roads", properties);
    const paved = ["path_paved_casing", "path_paved"];
    expect(drawn({ kind: "path", kind_detail: "cycleway" })).toStrictEqual(paved);
    expect(drawn({ kind: "path", kind_detail: "footway" })).toStrictEqual(paved);
    expect(drawn({ kind: "other", kind_detail: "living_street" })).toStrictEqual(paved);
    expect(drawn({ kind: "path", kind_detail: "track" })).toStrictEqual(["trail_halo", "trail"]);
    expect(drawn({ kind: "path" })).toStrictEqual(["trail_halo", "trail"]);
    expect(drawn({ kind: "path", kind_detail: "steps" })).toStrictEqual(["trail_halo", "steps"]);
    expect(drawn({ kind: "path", kind_detail: "pier" })).toStrictEqual([]);
    expect(drawn({ kind: "path", kind_detail: "pier", is_bridge: true })).toStrictEqual([]);
    expect(drawn({ kind: "major_road" })).toStrictEqual(["roads_major_casing", "roads_major"]);
    expect(drawn({ kind: "major_road", is_tunnel: true })).toStrictEqual([
      "roads_tunnel_casing",
      "roads_tunnel",
    ]);
    expect(drawn({ kind: "minor_road", is_bridge: true })).toStrictEqual([
      "roads_minor_casing",
      "roads_minor",
      "bridge_casing",
      "bridge_fill",
    ]);
  });

  it("keeps the dashes of a trail and of steps on a bridge", () => {
    const { layers } = leveretMapStyle({ theme: "light", tiles: TILES, glyphs: null });
    const dashOf = (id: string) =>
      Option.getOrNull(
        Option.map(
          Arr.findFirst(layers, (layer) => layer.id === id),
          (layer) => (layer.type === "line" ? layer.paint?.["line-dasharray"] : undefined),
        ),
      );
    for (const [detail, own, bridge] of [
      ["track", "trail", "bridge_trail"],
      ["steps", "steps", "bridge_steps"],
    ] as const) {
      expect(
        layersOf("roads", { kind: "path", kind_detail: detail, is_bridge: true }),
      ).toStrictEqual(["trail_halo", own, "bridge_casing", "bridge_fill", bridge]);
      expect(dashOf(bridge)).toBeDefined();
      expect(dashOf(bridge)).toStrictEqual(dashOf(own));
    }
    expect(layersOf("roads", { kind: "path", kind_detail: "track" })).toStrictEqual([
      "trail_halo",
      "trail",
    ]);
  });

  it("labels each place in the layer of its size", () => {
    const labelled = (kind: string, detail: string) =>
      layersOf("places", { kind, kind_detail: detail });
    expect(labelled("locality", "city")).toStrictEqual(["places_city"]);
    expect(labelled("locality", "town")).toStrictEqual(["places_town"]);
    expect(labelled("locality", "village")).toStrictEqual(["places_village"]);
    expect(labelled("locality", "hamlet")).toStrictEqual(["places_village"]);
    expect(labelled("locality", "locality")).toStrictEqual(["places_village"]);
    expect(labelled("macrohood", "quarter")).toStrictEqual(["places_neighbourhood"]);
    expect(labelled("neighbourhood", "suburb")).toStrictEqual(["places_neighbourhood"]);
  });

  it("gives a bridge the width of its road and an edge around it", () => {
    const { layers } = leveretMapStyle({ theme: "light", tiles: TILES, glyphs: null });
    const widthOf = (
      id: string,
      properties: Readonly<Record<string, string>>,
      zoom: number,
    ): number => {
      const layer = Arr.findFirst(layers, (candidate) => candidate.id === id);
      const parsed = createExpression(
        Option.isSome(layer) && layer.value.type === "line"
          ? layer.value.paint?.["line-width"]
          : null,
        `${id}.paint.line-width`,
      );
      return parsed.result === "success"
        ? Number(parsed.value.evaluate({ zoom }, { type: "LineString", properties }))
        : Number.NaN;
    };
    for (const zoom of [14, 16, 18]) {
      for (const [id, properties] of [
        ["roads_highway", { kind: "highway" }],
        ["path_paved", { kind: "path", kind_detail: "footway" }],
      ] as const) {
        const own = widthOf(id, properties, zoom);
        expect(widthOf("bridge_fill", properties, zoom)).toBeCloseTo(own, 1);
        expect(widthOf("bridge_casing", properties, zoom)).toBeCloseTo(own + 3.5, 1);
      }
      const trail = { kind: "path", kind_detail: "track" };
      const own = widthOf("trail", trail, zoom);
      expect(widthOf("bridge_trail", trail, zoom)).toBeCloseTo(own, 1);
      expect(widthOf("bridge_fill", trail, zoom)).toBeCloseTo(own + 1.5, 1);
      expect(widthOf("bridge_casing", trail, zoom)).toBeCloseTo(own + 3.5, 1);
    }
  });

  it("keeps each route colour at 3:1 or more on the casing of its theme", () => {
    for (const theme of themes) {
      const { casing } = mapRouteThemes[theme];
      for (const color of [
        ...Arr.flatten(Rec.values(routeLensRamps[theme])),
        ...Rec.values(routeToneColors[theme]),
      ]) {
        expect([color, contrast(color, casing) >= 3]).toStrictEqual([color, true]);
      }
      const { easy, in: inTarget, over, under } = routeToneColors[theme];
      expect(routeLensRamps[theme].target).toStrictEqual([easy, inTarget, over, under]);
    }
  });

  it("keeps each light label at 4.5:1 or more on each fill that it crosses", () => {
    const theme = mapThemes.light;
    const surfaces: ReadonlyArray<readonly [keyof MapTheme, ReadonlyArray<keyof MapTheme>]> = [
      ["labelCity", ["ground", "built", "woods"]],
      ["labelSuburb", ["ground", "built"]],
      ["labelRoad", ["ground", "built", "woods", "park", "heath", "sand"]],
      ["labelGreen", ["ground", "woods", "park", "heath"]],
      ["labelWater", ["ground", "woods", "water"]],
    ];
    for (const [label, fills] of surfaces) {
      for (const fill of fills) {
        const readable = contrast(theme[label], theme[fill]) >= 4.5;
        expect([label, fill, readable]).toStrictEqual([label, fill, true]);
      }
    }
  });

  it("draws the chevron inside its image, with the tip along the line", () => {
    expect(MAP_CHEVRON_PATH).toBe("M4.5 3.6 L7.5 6 L4.5 8.4");
    expect(mapChevronAlpha).toHaveLength(MAP_CHEVRON_SIZE ** 2);
    const inked = Arr.filterMap(mapChevronAlpha, (alpha, index) =>
      alpha >= SDF_EDGE_ALPHA
        ? Result.succeed(`${index % MAP_CHEVRON_SIZE},${Math.floor(index / MAP_CHEVRON_SIZE)}`)
        : Result.failVoid,
    );
    expect(inked).toStrictEqual([
      "4,3",
      "5,4",
      "6,4",
      "6,5",
      "7,5",
      "6,6",
      "7,6",
      "5,7",
      "6,7",
      "4,8",
    ]);
    for (const theme of themes) {
      const style = leveretMapStyle({ theme, tiles: null, glyphs: null });
      expect(style.layers.at(-1)).toMatchObject({
        id: "route_chevrons",
        layout: { "icon-image": MAP_CHEVRON_IMAGE },
        paint: { "icon-color": mapRouteThemes[theme].chevron },
      });
    }
  });
});

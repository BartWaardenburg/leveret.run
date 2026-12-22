import { describe, expect, it } from "@effect/vitest";
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  leveretMapStyle,
  MAP_ATTRIBUTION,
  MAP_FONTS,
  type MapStyleOptions,
  type MapThemeName,
  routeToneColors,
} from "../src/mapStyle.ts";
import { mapStyleText } from "../src/render.ts";

const TILES = "https://tiles.example.org/{z}/{x}/{y}.mvt";
const GLYPHS = "https://tiles.example.org/fonts/{fontstack}/{range}.pbf";

const themes: ReadonlyArray<MapThemeName> = ["web", "phone"];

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

describe("the Leveret Heath map style", () => {
  it("validates at each level for both themes", () => {
    for (const theme of themes) {
      for (const level of levels) {
        expect(validateStyleMin(leveretMapStyle({ theme, ...level }))).toStrictEqual([]);
      }
    }
  });

  it("makes no tile, glyph or label request without tiles", () => {
    const style = leveretMapStyle({ theme: "web", tiles: null, glyphs: GLYPHS });
    expect(style.glyphs).toBeUndefined();
    expect(Arr.map(Rec.values(style.sources), (source) => source.type)).toStrictEqual([
      "geojson",
      "geojson",
    ]);
    expect(Arr.filter(style.layers, (layer) => layer.type === "symbol")).toStrictEqual([]);
    expect(Arr.filter(style.layers, (layer) => layer.type === "background")).toStrictEqual([]);
  });

  it("draws the base map without labels when the glyphs are absent", () => {
    const style = leveretMapStyle({ theme: "phone", tiles: TILES, glyphs: null });
    expect(style.glyphs).toBeUndefined();
    expect(style.sources["leveret"]).toMatchObject({ type: "vector", tiles: [TILES] });
    expect(Arr.filter(style.layers, (layer) => layer.type === "symbol")).toStrictEqual([]);
  });

  it("labels the base map with the three font stacks when the glyphs exist", () => {
    const style = leveretMapStyle({ theme: "web", tiles: TILES, glyphs: GLYPHS });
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
    const style = leveretMapStyle({ theme: "web", tiles: null, glyphs: null });
    const line = Option.getOrNull(
      Arr.findFirst(style.layers, (layer) => layer.id === "route_line"),
    );
    const under = Option.getOrNull(
      Arr.findFirst(style.layers, (layer) => layer.id === "route_line_under"),
    );
    expect(line?.type === "line" ? line.paint?.["line-color"] : null).toStrictEqual([
      "match",
      ["get", "tone"],
      "easy",
      routeToneColors.easy,
      ["in", "run"],
      routeToneColors.in,
      "over",
      routeToneColors.over,
      routeToneColors.route,
    ]);
    expect(routeToneColors.run).toBe(routeToneColors.in);
    expect(under?.type === "line" ? under.paint?.["line-color"] : null).toBe(routeToneColors.under);
  });

  it.effect("writes the phone copy as the full phone style with two placeholders", () =>
    Effect.gen(function* () {
      const expected = yield* encodeJson(
        leveretMapStyle({ theme: "phone", tiles: "__TILES__", glyphs: "__GLYPHS__" }),
      );
      const text = yield* mapStyleText;
      expect(Str.replaceAll(/\s/gu, "")(text)).toBe(Str.replaceAll(/\s/gu, "")(expected));
      expect(text).toContain('"glyphs": "__GLYPHS__"');
    }),
  );
});

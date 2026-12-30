/**
 * Renders the tokens as the text of the written files: CSS custom
 * properties for the web and Swift constants for the phone and the watch.
 * The Swift file imports nothing, so `swift test` of `LeveretCore` runs on Linux.
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  type ColorName,
  colorVariable,
  elevations,
  fontFamilies,
  fontStack,
  kebab,
  numericFeature,
  palette,
  radii,
  runFamilyColors,
  seriesColors,
  spacing,
  stepKindColors,
  stepKindTextColors,
  tracking,
  typeScale,
  type WatchColorName,
  watchPalette,
  watchPartColors,
  watchStepColors,
} from "./tokens.ts";
import { MAP_CHEVRON_IMAGE, MAP_CHEVRON_SIZE, mapChevronAlpha } from "./mapChevron.ts";
import { leveretMapStyle } from "./mapStyle.ts";
import {
  MAP_ROUTE_WIDTHS,
  mapRouteThemes,
  mapThemes,
  type MapThemeName,
  type MapTint,
  routeLensRamps,
  routeToneColors,
} from "./mapTheme.ts";

/** The CSS file, relative to the repository root. */
export const CSS_FILE = "packages/tokens/generated/tokens.css";

/** The Swift file, relative to the repository root. */
export const SWIFT_FILE = "swift/LeveretCore/Sources/LeveretCore/DesignTokens.swift";

/** The two map styles of the phone, relative to the repository root. */
export const MAP_STYLE_FILES: ReadonlyArray<{
  readonly theme: MapThemeName;
  readonly file: string;
}> = [
  { theme: "light", file: "apps/ios/Leveret/Resources/leveret-map-style-light.json" },
  { theme: "dark", file: "apps/ios/Leveret/Resources/leveret-map-style-dark.json" },
];

/** The placeholder of the tile URL template in the phone map style. */
export const MAP_STYLE_TILES = "__TILES__";

/** The placeholder of the glyph URL template in the phone map style. */
export const MAP_STYLE_GLYPHS = "__GLYPHS__";

const lines = (parts: ReadonlyArray<string>): string => Arr.join(parts, "\n");

const colorReference = (name: ColorName): string => `var(${colorVariable(name)})`;

/** One custom property per entry of a record, as `--<prefix>-<key>: <value>;`. */
const cssEntries = <K extends string, V>(
  prefix: string,
  record: Readonly<Record<K, V>>,
  value: (entry: V) => string,
): ReadonlyArray<string> =>
  Arr.map(Rec.toEntries(record), ([key, entry]) => `  --${prefix}-${kebab(key)}: ${value(entry)};`);

const pixels = (px: number): string => `${px}px`;

/** The text of the CSS file. */
export const cssText = (): string =>
  lines([
    "/* Written by `pnpm tokens:write` from packages/tokens/src/tokens.ts. Do not edit. */",
    ":root {",
    ...cssEntries("color", palette, (hex) => hex),
    ...Arr.flatMap(Rec.toEntries(runFamilyColors), ([family, colors]) => [
      `  --family-${kebab(family)}-field: ${colorReference(colors.field)};`,
      `  --family-${kebab(family)}-text: ${colorReference(colors.text)};`,
    ]),
    ...cssEntries("step", stepKindColors, colorReference),
    ...cssEntries("step-text", stepKindTextColors, colorReference),
    ...cssEntries("watch", watchPalette, (hex) => hex),
    ...cssEntries("watch-part", watchPartColors, (hex) => hex),
    ...cssEntries("series", seriesColors, colorReference),
    `  --font-serif: ${fontStack("serif")};`,
    `  --font-sans: ${fontStack("sans")};`,
    `  --font-numeric: ${numericFeature};`,
    ...cssEntries("text", typeScale, pixels),
    ...cssEntries("tracking", tracking, (value) => value),
    ...cssEntries("spacing", spacing, pixels),
    ...cssEntries("radius", radii, pixels),
    ...cssEntries("shadow", elevations, (shadow) => shadow),
    "}",
    "",
  ]);

/** `#F7EFE2` becomes `0xF7EFE2`. */
const swiftHex = (hex: string): string => `0x${Str.toUpperCase(Str.slice(1)(hex))}`;

const swiftColor = (name: ColorName): string => swiftHex(palette[name]);

const swiftWatchColor = (name: WatchColorName): string => swiftHex(watchPalette[name]);

const swiftDouble = (value: number): string =>
  Number.isInteger(value) ? `${value}.0` : String(value);

/** A Swift enum with one `public static let` per entry of a record. */
const swiftEnum = <K extends string, V>(
  name: string,
  doc: string,
  type: string,
  record: Readonly<Record<K, V>>,
  value: (entry: V) => string,
): ReadonlyArray<string> => [
  `    /// ${doc}`,
  `    public enum ${name} {`,
  ...Arr.map(
    Rec.toEntries(record),
    ([key, entry]) =>
      `        public static let ${Str.snakeToCamel(key)}: ${type} = ${value(entry)}`,
  ),
  "    }",
];

interface SwiftField {
  readonly name: string;
  readonly type: "UInt32" | "Double" | "[UInt32]";
  readonly value: string;
}

/** A colour field, or two fields for a colour with an opacity. */
const swiftMapField = (name: string, value: string | MapTint): ReadonlyArray<SwiftField> =>
  typeof value === "string"
    ? [{ name, type: "UInt32", value: swiftHex(value) }]
    : [
        { name, type: "UInt32", value: swiftHex(value.color) },
        { name: `${name}Opacity`, type: "Double", value: swiftDouble(value.opacity) },
      ];

/** The fields of one map theme: the ground, the tones, the route, the marks and the lenses. */
const swiftMapFields = (theme: MapThemeName): ReadonlyArray<SwiftField> => [
  ...swiftMapField("ground", mapThemes[theme].ground),
  ...Arr.flatMap(Rec.toEntries(routeToneColors[theme]), ([tone, color]) =>
    swiftMapField(tone === "in" ? "inTarget" : tone, color),
  ),
  ...Arr.flatMap(Rec.toEntries(mapRouteThemes[theme]), ([name, value]) =>
    swiftMapField(name, value),
  ),
  { name: "outlineWidth", type: "Double", value: swiftDouble(MAP_ROUTE_WIDTHS.outline[theme]) },
  ...Arr.map(Rec.toEntries(routeLensRamps[theme]), ([lens, ramp]): SwiftField => ({
    name: `${lens}Ramp`,
    type: "[UInt32]",
    value: `[${Arr.join(Arr.map(ramp, swiftHex), ", ")}]`,
  })),
];

const swiftMapTheme = (theme: MapThemeName): ReadonlyArray<string> => [
  `        public static let ${theme} = Theme(`,
  Arr.join(
    Arr.map(swiftMapFields(theme), ({ name, value }) => `            ${name}: ${value}`),
    ",\n",
  ),
  "        )",
];

/** The route, mark and lens colours of the map, and the image of the direction chevron. */
const swiftMap = (): ReadonlyArray<string> => [
  "    /// The route on the map, from packages/tokens/src/mapTheme.ts.",
  "    public enum Map {",
  "        /// The colours of the route, the marks and the lenses in one colour scheme.",
  "        public struct Theme: Hashable, Sendable {",
  ...Arr.map(
    swiftMapFields("light"),
    ({ name, type }) => `            public let ${name}: ${type}`,
  ),
  "        }",
  "",
  ...swiftMapTheme("light"),
  "",
  ...swiftMapTheme("dark"),
  "",
  `        public static let lineWidth: Double = ${swiftDouble(MAP_ROUTE_WIDTHS.line)}`,
  `        public static let easyWidth: Double = ${swiftDouble(MAP_ROUTE_WIDTHS.easy)}`,
  `        public static let casingWidth: Double = ${swiftDouble(MAP_ROUTE_WIDTHS.casing)}`,
  `        public static let plannedWidth: Double = ${swiftDouble(MAP_ROUTE_WIDTHS.planned)}`,
  "",
  "        /// The image id of the direction chevron in the map style.",
  `        public static let chevronImage: String = "${MAP_CHEVRON_IMAGE}"`,
  "        /// The width and the height of the chevron image, in pixels.",
  `        public static let chevronSize: Int = ${MAP_CHEVRON_SIZE}`,
  "        /// The alpha of each pixel of the chevron image, row by row. The image is a signed distance field.",
  "        public static let chevronAlpha: [UInt8] = [",
  ...Arr.map(
    Arr.chunksOf(mapChevronAlpha, MAP_CHEVRON_SIZE),
    (row) => `            ${Arr.join(Arr.map(row, String), ", ")},`,
  ),
  "        ]",
  "    }",
];

/** The text of the Swift file. */
export const swiftText = (): string =>
  lines([
    "// Written by `pnpm tokens:write` from packages/tokens/src/tokens.ts. Do not edit.",
    "",
    "/// The Reed Rhythm design tokens. Colours are `0xRRGGBB` values, sizes are points.",
    "public enum DesignTokens {",
    ...swiftEnum("Palette", "The palette colours.", "UInt32", palette, swiftHex),
    "",
    ...swiftEnum(
      "FamilyField",
      "The header field colour of each run family.",
      "UInt32",
      runFamilyColors,
      (colors) => swiftColor(colors.field),
    ),
    "",
    ...swiftEnum(
      "FamilyText",
      "The text colour on the header field of each run family.",
      "UInt32",
      runFamilyColors,
      (colors) => swiftColor(colors.text),
    ),
    "",
    ...swiftEnum(
      "StepKind",
      "The block colour of each step kind in the workout strip.",
      "UInt32",
      stepKindColors,
      swiftColor,
    ),
    "",
    ...swiftEnum(
      "StepKindText",
      "The text colour on the block of each step kind.",
      "UInt32",
      stepKindTextColors,
      swiftColor,
    ),
    "",
    ...swiftEnum(
      "Watch",
      "The luminous watch colours on the black ground.",
      "UInt32",
      watchPalette,
      swiftHex,
    ),
    "",
    ...swiftEnum(
      "WatchStepKind",
      "The block colour of each step kind in the workout strip on the watch.",
      "UInt32",
      watchStepColors,
      swiftWatchColor,
    ),
    "",
    ...swiftEnum(
      "Series",
      "The line colour of each measured series in the charts.",
      "UInt32",
      seriesColors,
      swiftColor,
    ),
    "",
    ...swiftMap(),
    "",
    ...swiftEnum(
      "Font",
      "The font families: serif for names and large numbers, sans for the interface.",
      "String",
      fontFamilies,
      (family) => `"${family.name}"`,
    ),
    "",
    ...swiftEnum("TypeScale", "The type scale, in points.", "Double", typeScale, swiftDouble),
    "",
    ...swiftEnum("Spacing", "The spacing scale, in points.", "Double", spacing, swiftDouble),
    "",
    ...swiftEnum("Radius", "The corner radii, in points.", "Double", radii, swiftDouble),
    "}",
    "",
  ]);

const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

/**
 * The text of the phone map style of one theme: the full style with the two
 * URL placeholders that the phone replaces at run time.
 */
export const mapStyleText = (theme: MapThemeName): Effect.Effect<string, Schema.SchemaError> =>
  Effect.map(
    encodeJson(leveretMapStyle({ theme, tiles: MAP_STYLE_TILES, glyphs: MAP_STYLE_GLYPHS })),
    (text) => `${text}\n`,
  );

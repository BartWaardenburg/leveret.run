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
import { leveretMapStyle } from "./mapStyle.ts";

/** The CSS file, relative to the repository root. */
export const CSS_FILE = "packages/tokens/generated/tokens.css";

/** The Swift file, relative to the repository root. */
export const SWIFT_FILE = "swift/LeveretCore/Sources/LeveretCore/DesignTokens.swift";

/** The map style of the phone, relative to the repository root. */
export const MAP_STYLE_FILE = "apps/ios/Leveret/Resources/leveret-map-style.json";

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
 * The text of the phone map style: the full phone style with the two URL
 * placeholders that the phone replaces at run time.
 */
export const mapStyleText: Effect.Effect<string, Schema.SchemaError> = Effect.map(
  encodeJson(leveretMapStyle({ theme: "phone", tiles: MAP_STYLE_TILES, glyphs: MAP_STYLE_GLYPHS })),
  (text) => `${text}\n`,
);

/**
 * The Reed Rhythm design tokens (DESIGN.md, docs/architecture/decisions/0013-design-system.md).
 *
 * This file is the one source of the tokens. `pnpm tokens:write` writes the
 * CSS custom properties for the web and the Swift constants for the phone
 * and the watch from it.
 */
import * as Arr from "effect/Array";
import * as Str from "effect/String";

/** The names of the palette colours. */
export type ColorName =
  | "canvas"
  | "surface"
  | "sand"
  | "paper"
  | "ink"
  | "muted"
  | "line"
  | "olive"
  | "deepOlive"
  | "heather"
  | "deepHeather"
  | "ochre"
  | "wheat";

/**
 * The Reed Rhythm palette, as `#RRGGBB` hex values. `canvas` is the warm
 * alabaster ground of the web pages and `surface` is the white of the
 * elevated cards on it.
 */
export const palette: Readonly<Record<ColorName, string>> = {
  canvas: "#F5F2EB",
  surface: "#FFFFFF",
  sand: "#F7EFE2",
  paper: "#FCF7EE",
  ink: "#2E2A24",
  muted: "#6A6155",
  line: "#E3D6C1",
  olive: "#56633F",
  deepOlive: "#37422A",
  heather: "#C9A9C0",
  deepHeather: "#7D4470",
  ochre: "#B08A3E",
  wheat: "#D4A857",
};

/** The run families. Each family has its own view and its own main comparison. */
export type RunFamily = "easy" | "reps" | "long" | "steady_hard" | "test";

/** The colours of the header field of a run: the field and the text on it. */
export interface FamilyColors {
  readonly field: ColorName;
  readonly text: ColorName;
}

/**
 * The header field colour of each run family, from the palette. Each text
 * colour reads at WCAG AA contrast (4.5:1) on its field. Ink on ochre
 * measures 4.45:1, so ochre is not a field colour.
 */
export const runFamilyColors: Readonly<Record<RunFamily, FamilyColors>> = {
  easy: { field: "olive", text: "paper" },
  reps: { field: "deepHeather", text: "paper" },
  long: { field: "deepOlive", text: "paper" },
  steady_hard: { field: "muted", text: "paper" },
  test: { field: "ink", text: "paper" },
};

/** The kinds of a workout step, as in `StepKind` of the contract. */
export type StepKind = "warmUp" | "work" | "recovery" | "coolDown";

/** The block colour of each step kind in the workout strip. */
export const stepKindColors: Readonly<Record<StepKind, ColorName>> = {
  warmUp: "wheat",
  work: "deepOlive",
  recovery: "line",
  coolDown: "heather",
};

/**
 * The text colour on the block of each step kind. Each pair reads at WCAG AA
 * contrast (4.5:1).
 */
export const stepKindTextColors: Readonly<Record<StepKind, ColorName>> = {
  warmUp: "ink",
  work: "paper",
  recovery: "ink",
  coolDown: "ink",
};

/** The names of the luminous watch colours. */
export type WatchColorName = "ground" | "inTarget" | "over" | "under" | "label";

/**
 * The luminous palette of the watch. Each colour reads on the black ground
 * at a glance during a run: sage in the target, pink heather over it, amber
 * under it, and warm off-white for labels.
 */
export const watchPalette: Readonly<Record<WatchColorName, string>> = {
  ground: "#000000",
  inTarget: "#B6D47A",
  over: "#E3A6CF",
  under: "#E9B45C",
  label: "#E3D6C1",
};

/** The block colour of each step kind in the workout strip on the watch. */
export const watchStepColors: Readonly<Record<StepKind, WatchColorName>> = {
  warmUp: "under",
  work: "inTarget",
  recovery: "label",
  coolDown: "over",
};

/** The measured series of a run. */
export type SeriesName = "pace" | "heartRate" | "power";

/**
 * The line colour of each measured series in the charts. Power is olive, so
 * it matches the olive target band behind it. Over the target is deep
 * heather and under it is a dashed ochre line, in the power lane only.
 */
export const seriesColors: Readonly<Record<SeriesName, ColorName>> = {
  pace: "ochre",
  heartRate: "deepHeather",
  power: "olive",
};

/** The roles of the two font families. */
export type FontRole = "serif" | "sans";

/** A font family with its fallback stack. */
export interface FontFamily {
  readonly name: string;
  readonly fallback: ReadonlyArray<string>;
}

/**
 * Source Serif 4 for the titles of pages and runs, and for the main number
 * on the watch. Figtree for the interface, the readouts and the tables.
 */
export const fontFamilies: Readonly<Record<FontRole, FontFamily>> = {
  serif: { name: "Source Serif 4", fallback: ["Georgia", "serif"] },
  sans: { name: "Figtree", fallback: ["system-ui", "sans-serif"] },
};

/** Numbers use tabular figures, so digits line up in columns and do not jump. */
export const numericFeature = "tabular-nums";

/** The steps of the type scale. */
export type TypeStep = "xs" | "sm" | "md" | "lg" | "xl" | "xxl" | "display";

/** The type scale, in pixels. */
export const typeScale: Readonly<Record<TypeStep, number>> = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 20,
  xl: 28,
  xxl: 40,
  display: 56,
};

/** The steps of the spacing scale. */
export type SpaceStep = "none" | "xxs" | "xs" | "sm" | "md" | "lg" | "xl" | "xxl";

/** The spacing scale, in pixels. */
export const spacing: Readonly<Record<SpaceStep, number>> = {
  none: 0,
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
};

/** The steps of the corner radii. */
export type RadiusStep = "none" | "sm" | "md" | "lg" | "xl" | "full";

/** The corner radii, in pixels. `xl` rounds a card. `full` makes a pill of any box. */
export const radii: Readonly<Record<RadiusStep, number>> = {
  none: 0,
  sm: 4,
  md: 8,
  lg: 12,
  xl: 14,
  full: 9999,
};

/** The levels of elevation on the web. */
export type ElevationStep = "card" | "raised" | "control" | "well";

/**
 * The layered shadows of the web, as CSS `box-shadow` values in a warm
 * brown. A card lifts off the canvas with a 1 px edge, a short contact
 * shadow and a long soft shadow, and a white highlight on its top edge.
 * `raised` is a hovered card, `control` a button or an input, and `well`
 * a recessed area such as a drop zone. The phone and the watch draw no
 * shadows, so only the CSS file holds these values.
 */
export const elevations: Readonly<Record<ElevationStep, string>> = {
  card: "0 0 0 1px rgba(60, 45, 20, 0.06), 0 1px 2px rgba(60, 45, 20, 0.05), 0 4px 10px -3px rgba(60, 45, 20, 0.06), 0 14px 30px -12px rgba(60, 45, 20, 0.12), inset 0 1px 0 #FFFFFF",
  raised:
    "0 0 0 1px rgba(60, 45, 20, 0.08), 0 1px 2px rgba(60, 45, 20, 0.06), 0 8px 18px -6px rgba(60, 45, 20, 0.12), 0 22px 40px -16px rgba(60, 45, 20, 0.2), inset 0 1px 0 #FFFFFF",
  control:
    "0 0 0 1px rgba(60, 45, 20, 0.1), 0 1px 2px rgba(60, 45, 20, 0.07), inset 0 -1px 0 rgba(60, 45, 20, 0.04)",
  well: "inset 0 1px 2px rgba(60, 45, 20, 0.08), inset 0 0 0 1px rgba(60, 45, 20, 0.06)",
};

/** The CSS custom property of a palette colour, such as `--color-deep-olive`. */
export const colorVariable = (name: ColorName): string => `--color-${kebab(name)}`;

/**
 * A CSS value that reads a palette colour from its custom property and
 * falls back to the hex value when the stylesheet is not loaded.
 */
export const colorValue = (name: ColorName): string =>
  `var(${colorVariable(name)}, ${palette[name]})`;

/** The CSS font stack of a font role. */
export const fontStack = (role: FontRole): string => {
  const family = fontFamilies[role];
  return Arr.join([`"${family.name}"`, ...family.fallback], ", ");
};

/** `deepOlive` and `deep_olive` become `deep-olive`. */
export const kebab = (name: string): string => Str.snakeToKebab(Str.camelToSnake(name));

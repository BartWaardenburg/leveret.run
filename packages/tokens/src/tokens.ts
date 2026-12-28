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
  | "ground"
  | "surface"
  | "well"
  | "railActive"
  | "border"
  | "hairline"
  | "sand"
  | "paper"
  | "ink"
  | "muted"
  | "label"
  | "tick"
  | "line"
  | "olive"
  | "deepOlive"
  | "heather"
  | "deepHeather"
  | "ochre"
  | "wheat";

/**
 * The Reed Rhythm palette, as `#RRGGBB` hex values. The values follow the
 * tokens of the Paper design file, which is the source of the web look.
 *
 * - `ground` is the page ground and `surface` the white of the rail, the
 *   ribbon, the cards and the controls.
 * - `well` is the track of a segmented control, a switch and an empty pip.
 *   `railActive` is the well of the current rail item.
 * - `border` is the edge of the rail and the ribbon. `hairline` is the line
 *   between the rows of a card and between the ribbon cells.
 * - `label` is the colour of the uppercase micro labels and `tick` the
 *   colour of a missing value and an axis tick.
 * - `sand` is the page ground of the phone only. The web does not use it.
 */
export const palette: Readonly<Record<ColorName, string>> = {
  ground: "#FAFAF8",
  surface: "#FFFFFF",
  well: "#EFECE6",
  railActive: "#F1EEE8",
  border: "#ECE8E0",
  hairline: "#F0ECE5",
  sand: "#F7EFE2",
  paper: "#FCF7EE",
  ink: "#1F1D1A",
  muted: "#6A6155",
  label: "#7A7165",
  tick: "#B9B0A2",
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

/** The parts of the drawn Apple Watch that are not text. */
export type WatchPartName =
  | "hairline"
  | "action"
  | "glass"
  | "caseLight"
  | "caseMid"
  | "caseDark"
  | "bandLight"
  | "bandDark";

/**
 * The colours of the Apple Watch drawing on the web: the hairline between the
 * rows of the screen, the Action button, the glass, the titanium case and the
 * band. No text uses them, so they are apart from `watchPalette`.
 */
export const watchPartColors: Readonly<Record<WatchPartName, string>> = {
  hairline: "#1F2421",
  action: "#F0641E",
  glass: "#060606",
  caseLight: "#DDD9D0",
  caseMid: "#BDB8AE",
  caseDark: "#918C82",
  bandLight: "#3A4130",
  bandDark: "#2A2F22",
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
export type TypeStep = "micro" | "xs" | "sm" | "readout" | "title" | "gauge";

/**
 * The type scale of the Paper design file, in pixels. `micro` is the size
 * of the uppercase labels, `readout` and `gauge` are large numbers, and
 * `title` is the size of a card title in Source Serif 4.
 */
export const typeScale: Readonly<Record<TypeStep, number>> = {
  micro: 10,
  xs: 12,
  sm: 13,
  readout: 22,
  title: 28,
  gauge: 36,
};

/** The letter spacing of the uppercase micro labels and of large serif titles. */
export const tracking: Readonly<Record<"micro" | "tight", string>> = {
  micro: "0.08em",
  tight: "-0.02em",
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
export type RadiusStep = "none" | "sm" | "md" | "lg" | "full";

/**
 * The corner radii, in pixels. `sm` rounds a family tag, `md` a control or
 * a button, and `lg` a card. `full` makes a pill of any box.
 */
export const radii: Readonly<Record<RadiusStep, number>> = {
  none: 0,
  sm: 4,
  md: 8,
  lg: 12,
  full: 9999,
};

/**
 * The edge of a field, a switch and a pale chart bar on the web. WCAG 2.2
 * (1.4.11) asks for 3:1 against the surface, the ground and the paper.
 */
export const CONTROL_EDGE = "#8E8578";

/** The levels of elevation on the web. */
export type ElevationStep =
  | "card"
  | "control"
  | "field"
  | "fieldError"
  | "button"
  | "thumb"
  | "well"
  | "knob";

/**
 * The shadows of the Paper design file, as CSS `box-shadow` values in ink
 * at a low alpha.
 *
 * - `card` lifts a white card off the ground with a 1 px edge and two soft
 *   shadows.
 * - `control` is the edge of a quiet button, a chip and the box around a switch.
 * - `field` is the edge of an input, a select and a search.
 * - `fieldError` is the edge and the heather ring of a field with an error.
 * - `button` is the edge of a solid deep olive button.
 * - `thumb` is the selected segment of a segmented control.
 * - `well` is the inset edge of the track of a segmented control.
 * - `knob` is the shadow of the knob of a switch.
 *
 * The phone and the watch draw no shadows, so only the CSS file holds these
 * values.
 */
export const elevations: Readonly<Record<ElevationStep, string>> = {
  card: "0 0 0 1px #1F1D1A12, 0 1px 1px #1F1D1A08, 0 3px 6px -2px #1F1D1A0D, 0 10px 24px -12px #1F1D1A1F",
  control: "0 1px 2px #1F1D1A1A, 0 0 0 1px #1F1D1A1F",
  field: `0 1px 2px #1F1D1A1A, 0 0 0 1px ${CONTROL_EDGE}`,
  fieldError: `0 1px 2px #1F1D1A1A, 0 0 0 1px ${palette.deepHeather}, 0 0 0 4px ${palette.heather}66`,
  button: "inset 0 1px 0 #FFFFFF1F, 0 1px 2px #1F1D1A29",
  thumb: "0 1px 2px #1F1D1A1A, 0 0 0 0.5px #1F1D1A14",
  well: "inset 0 0 0 1px #1F1D1A0A",
  knob: "0 1px 2px #1F1D1A33",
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

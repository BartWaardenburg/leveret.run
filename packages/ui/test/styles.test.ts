import { describe, expect, it } from "@effect/vitest";
import { kebab, palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as RegExpEscape from "effect/RegExp";
import * as Str from "effect/String";
import { ROUTE_HIGHLIGHT } from "../src/components/RouteMapView.ts";
import { reedRhythmStyle } from "../src/styles.ts";

/** The relative luminance of a `#RRGGBB` colour (WCAG 2.2). */
const luminance = (hex: string): number => {
  const channel = (offset: number): number => {
    const value = Number.parseInt(Str.slice(offset, offset + 2)(hex), 16) / 255;
    return value <= 0.040_45 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
};

const contrast = (a: string, b: string): number => {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
};

/** The declarations of the first rule of the style sheet with `selector`. */
const declarations = (selector: string): string => {
  const rule = new RegExp(`${RegExpEscape.escape(selector)} \\{([^}]*)\\}`, "u").exec(
    reedRhythmStyle,
  );
  expect(rule).not.toBeNull();
  return rule?.[1] ?? "";
};

/**
 * The opaque `#RRGGBB` colour of a CSS colour value: a hex value or a
 * palette variable such as `var(--color-muted)`. `null` for any other
 * value, such as a translucent `rgba()`.
 */
const opaqueColor = (value: string): string | null => {
  const hex = /#[0-9A-Fa-f]{6}\b/u.exec(value);
  if (hex !== null) {
    return hex[0];
  }
  const variable = /var\(--color-([a-z-]+)\)/u.exec(value);
  if (variable === null) {
    return null;
  }
  return Option.getOrNull(
    Option.map(
      Arr.findFirst(Rec.toEntries(palette), ([key]) => kebab(key) === variable[1]),
      ([, hex]) => hex,
    ),
  );
};

describe("the contrast of the controls (WCAG 2.2 AA, 1.4.11)", () => {
  it("draws the border of the unchecked switch at 3:1 on the surface", () => {
    const shadow = /box-shadow: inset 0 0 0 1px ([^;]+);/u.exec(declarations(".rr-toggle input"));
    const border = opaqueColor(shadow?.[1] ?? "");
    expect(border).not.toBeNull();
    expect(contrast(border ?? "", palette.surface)).toBeGreaterThanOrEqual(3);
  });

  it("rings a file button when its hidden file input has the focus, at 3:1 on paper", () => {
    const outline = /outline: 2px solid ([^;]+);/u.exec(
      declarations(".rr-file-button:focus-within"),
    );
    const ring = opaqueColor(outline?.[1] ?? "");
    expect(ring).not.toBeNull();
    expect(contrast(ring ?? "", palette.paper)).toBeGreaterThanOrEqual(3);
  });

  it("draws the edge of a highlighted route part at 3:1 on the paper of the map", () => {
    expect(ROUTE_HIGHLIGHT.ground).toBe(palette.paper);
    expect(contrast(ROUTE_HIGHLIGHT.edge, ROUTE_HIGHLIGHT.ground)).toBeGreaterThanOrEqual(3);
    expect(ROUTE_HIGHLIGHT.edgeWidth - ROUTE_HIGHLIGHT.coreWidth).toBeGreaterThanOrEqual(4);
  });

  it("draws the placeholder of the pairing code at 3:1 on paper", () => {
    const color = /color: ([^;]+);/u.exec(declarations(".rr-code-input::placeholder"));
    const placeholder = opaqueColor(color?.[1] ?? "");
    expect(placeholder).not.toBeNull();
    expect(contrast(placeholder ?? "", palette.paper)).toBeGreaterThanOrEqual(3);
  });

  it("draws empty load pips with 3:1 outline on white and 3:1 fill contrast", () => {
    const pipOutline = /box-shadow: inset 0 0 0 1px ([^;]+);/u.exec(declarations(".rr-pip"));
    const pipBorder = opaqueColor(pipOutline?.[1] ?? "");
    expect(pipBorder).not.toBeNull();
    expect(contrast(pipBorder ?? "", palette.surface)).toBeGreaterThanOrEqual(3);

    const pipBg = /background: ([^;]+);/u.exec(declarations(".rr-pip"));
    const pipWell = opaqueColor(pipBg?.[1] ?? "");
    expect(pipWell).not.toBeNull();
    expect(contrast(palette.olive, pipWell ?? "")).toBeGreaterThanOrEqual(3);
    expect(contrast(palette.deepHeather, pipWell ?? "")).toBeGreaterThanOrEqual(3);
  });

  it("draws empty HR micro-bar tracks with 3:1 outline on white and 3:1 fill contrast", () => {
    const hrOutline = /box-shadow: 0 0 0 1px ([^;]+);/u.exec(declarations(".rr-hr-bar"));
    const hrBorder = opaqueColor(hrOutline?.[1] ?? "");
    expect(hrBorder).not.toBeNull();
    expect(contrast(hrBorder ?? "", palette.surface)).toBeGreaterThanOrEqual(3);

    const hrBg = /background: ([^;]+);/u.exec(declarations(".rr-hr-bar"));
    const hrWell = opaqueColor(hrBg?.[1] ?? "");
    expect(hrWell).not.toBeNull();
    expect(contrast(palette.olive, hrWell ?? "")).toBeGreaterThanOrEqual(3);
  });

  it("draws missing result dashes at 4.5:1 on white cards", () => {
    const color = /color: ([^;]+);/u.exec(declarations(".rr-none"));
    const dash = opaqueColor(color?.[1] ?? "");
    expect(dash).not.toBeNull();
    expect(contrast(dash ?? "", palette.surface)).toBeGreaterThanOrEqual(4.5);
  });
});

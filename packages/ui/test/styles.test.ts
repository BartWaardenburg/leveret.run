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

describe("the runs list with a large text size", () => {
  it("gives the text of a run card a height that grows with its size", () => {
    for (const selector of [".rr-run-row", ".rr-run-name", ".rr-cell", ".rr-week-sum"]) {
      expect(declarations(selector)).not.toMatch(/line-height: [\d.]+px/u);
    }
    expect(declarations(".rr-run-row")).toContain("line-height: 1.231");
    const cards = /@container \(max-width: [\d.]+em\) \{([\s\S]*?)\n\}/u.exec(reedRhythmStyle)?.[1];
    expect(cards).toMatch(
      /\.rr-week-head > \.rr-week-sum \{[^}]*grid-template-columns: repeat\(auto-fit, minmax\(6em, 1fr\)\);/u,
    );
  });

  it("frees the sums of a week from the columns of the wide list on a run card", () => {
    const cards = /@container \(max-width: [\d.]+em\) \{([\s\S]*?)\n\}/u.exec(reedRhythmStyle)?.[1];
    expect(cards).toMatch(
      /\.rr-week-sum > \[data-col\] \{[^}]*grid-column: auto; grid-row: auto; justify-self: auto;/u,
    );
  });

  it("puts the sums of a week in the columns of its runs", () => {
    expect(declarations(".rr-week-sum")).toContain("display: contents");
    expect(declarations('.rr-week-sum > [data-col="load"]')).toContain("padding-right: 38px");
    expect(declarations('.rr-runs-head > [data-col="load"]')).toContain("padding-right: 38px");
  });

  it("measures the width of the list in the text size", () => {
    expect(declarations(".rr-runs-table")).toContain("container-type: inline-size");
    expect(reedRhythmStyle).toMatch(/@container \(max-width: [\d.]+em\) \{\s*\.rr-runs-head/u);
  });
});

describe("a page that takes no input", () => {
  it("is dim after a moment, so a quick answer shows nothing of it", () => {
    const rule = declarations("[inert] :is(.rr-brand, .rr-nav, .rr-main)");
    expect(rule).toContain("opacity: 0.5");
    expect(rule).toMatch(/transition: opacity \d+ms ease 400ms/u);
    expect(declarations(".rr-rail-alert.rr-rail-busy")).toMatch(
      /animation: rr-late \d+ms ease 400ms backwards/u,
    );
  });
});

describe("the animations", () => {
  it("have the keyframes that they name", () => {
    const names = Arr.map(
      [...Str.matchAll(/animation: (rr-[a-z-]+)/gu)(reedRhythmStyle)],
      ([, name = ""]) => name,
    );
    expect(names).toContain("rr-late");
    for (const name of names) {
      expect(reedRhythmStyle).toContain(`@keyframes ${name} {`);
    }
  });
});

describe("the note beside the sign-out button", () => {
  it("is not under the tooltip of the button", () => {
    // Both rules have the same specificity, so the later one counts.
    expect(reedRhythmStyle).toMatch(
      /\.rr-rail-action:hover \.rr-rail-tip[\s\S]*\.rr-rail-action:has\(\+ \.rr-rail-alert\) \.rr-rail-tip \{ opacity: 0; \}/u,
    );
  });
});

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

  it("rings a field with a wrong value when it has the focus, at 3:1 on the surface", () => {
    const outline = /outline: 2px solid ([^;]+);/u.exec(
      declarations('.rr-input[aria-invalid="true"]:focus-visible'),
    );
    const ring = opaqueColor(outline?.[1] ?? "");
    expect(ring).not.toBeNull();
    expect(contrast(ring ?? "", palette.surface)).toBeGreaterThanOrEqual(3);
  });

  it("draws the edge of a highlighted route part at 3:1 on the well of the map", () => {
    expect(ROUTE_HIGHLIGHT.ground).toBe(palette.railActive);
    expect(contrast(ROUTE_HIGHLIGHT.edge, ROUTE_HIGHLIGHT.ground)).toBeGreaterThanOrEqual(3);
    expect(ROUTE_HIGHLIGHT.edgeWidth - ROUTE_HIGHLIGHT.coreWidth).toBeGreaterThanOrEqual(4);
  });

  it("draws the placeholder of the pairing code at 3:1 on paper", () => {
    const color = /color: ([^;]+);/u.exec(declarations(".rr-code-input::placeholder"));
    const placeholder = opaqueColor(color?.[1] ?? "");
    expect(placeholder).not.toBeNull();
    expect(contrast(placeholder ?? "", palette.paper)).toBeGreaterThanOrEqual(3);
  });

  it("keeps a filled load pip at 3:1 against an empty pip", () => {
    const pipBg = /background: ([^;]+);/u.exec(declarations(".rr-pip"));
    const pipWell = opaqueColor(pipBg?.[1] ?? "");
    expect(pipWell).not.toBeNull();
    expect(contrast(palette.olive, pipWell ?? "")).toBeGreaterThanOrEqual(3);
    expect(contrast(palette.deepHeather, pipWell ?? "")).toBeGreaterThanOrEqual(3);
  });

  it("keeps the HR micro-bar fill at 3:1 against its track", () => {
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

describe("the contrast of the text (WCAG 2.2 AA, 1.4.3)", () => {
  it("draws the heading of the first steps at 4.5:1 on paper", () => {
    expect(declarations(".rr-start")).toContain("background: var(--color-paper)");
    const color = /color: ([^;]+);/u.exec(declarations(".rr-start-head .rr-card-title"));
    const heading = opaqueColor(color?.[1] ?? "");
    expect(heading).not.toBeNull();
    expect(contrast(heading ?? "", palette.paper)).toBeGreaterThanOrEqual(4.5);
  });
});

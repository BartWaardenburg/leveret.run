import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { cssText, swiftText } from "../src/render.ts";
import {
  type ColorName,
  colorValue,
  fontStack,
  kebab,
  palette,
  runFamilyColors,
  spacing,
  stepKindColors,
  stepKindTextColors,
  watchPalette,
  watchStepColors,
} from "../src/tokens.ts";

/** The relative luminance of a `#RRGGBB` colour (WCAG 2.2). */
const luminance = (hex: string): number => {
  const channel = (offset: number): number => {
    const value = Number.parseInt(Str.slice(offset, offset + 2)(hex), 16) / 255;
    return value <= 0.040_45 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
};

const hexContrast = (a: string, b: string): number => {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
};

const contrast = (a: ColorName, b: ColorName): number => hexContrast(palette[a], palette[b]);

describe("the Reed Rhythm tokens", () => {
  it("hold the palette of the Paper design file", () => {
    expect(palette).toStrictEqual({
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
    });
  });

  it("give each step block a text colour that reads at WCAG AA contrast", () => {
    for (const [kind, field] of Rec.toEntries(stepKindColors)) {
      expect({ kind, contrast: contrast(field, stepKindTextColors[kind]) >= 4.5 }).toStrictEqual({
        kind,
        contrast: true,
      });
    }
  });

  it("give each luminous watch colour WCAG AAA contrast (7:1) on the black ground", () => {
    for (const [name, hex] of Rec.toEntries(watchPalette)) {
      if (name !== "ground") {
        expect({ name, contrast: hexContrast(hex, watchPalette.ground) >= 7 }).toStrictEqual({
          name,
          contrast: true,
        });
      }
    }
    expect(watchPalette.ground).toBe("#000000");
  });

  it("draw the watch strip with the zone colours, never with the ground", () => {
    expect(Rec.values(watchStepColors)).not.toContain("ground");
    expect(watchStepColors.work).toBe("inTarget");
  });

  it("give each run family a header field whose text reads at WCAG AA contrast", () => {
    for (const [family, colors] of Rec.toEntries(runFamilyColors)) {
      expect({ family, contrast: contrast(colors.field, colors.text) >= 4.5 }).toStrictEqual({
        family,
        contrast: true,
      });
    }
  });

  it("put Source Serif 4 and Figtree first in the font stacks", () => {
    expect(fontStack("serif")).toBe('"Source Serif 4", Georgia, serif');
    expect(fontStack("sans")).toBe('"Figtree", system-ui, sans-serif');
  });

  it("read a colour from its custom property with the hex value as the fallback", () => {
    expect(colorValue("deepOlive")).toBe("var(--color-deep-olive, #37422A)");
    expect(kebab("steady_hard")).toBe("steady-hard");
  });

  it("keep the spacing scale ascending", () => {
    const values = Rec.values(spacing);
    expect(values).toStrictEqual(Arr.sort(values, Order.Number));
  });
});

describe("the written token files", () => {
  it("define a custom property for each palette colour", () => {
    const css = cssText();
    for (const [name, hex] of Rec.toEntries(palette)) {
      expect(css).toContain(`  --color-${kebab(name)}: ${hex};`);
    }
    expect(css).toContain("  --family-steady-hard-field: var(--color-muted);");
    expect(css).toContain("  --step-warm-up: var(--color-wheat);");
    expect(css).toContain("  --watch-in-target: #B6D47A;");
    expect(css).toContain("  --series-power: var(--color-olive);");
    expect(css).toMatch(/^ {2}--shadow-card: 0 0 0 1px #1F1D1A12, .+;$/mu);
    expect(css).toContain("  --tracking-micro: 0.08em;");
    expect(css).toContain("  --text-micro: 10px;");
  });

  it("write Swift constants that import nothing, so LeveretCore builds on Linux", () => {
    const swift = swiftText();
    expect(swift).not.toMatch(/^import /mu);
    expect(swift).toContain("public static let deepOlive: UInt32 = 0x37422A");
    expect(swift).toContain("public static let steadyHard: UInt32 = 0x6A6155");
    expect(swift).toContain("public static let md: Double = 16.0");
    expect(swift).toContain("public static let inTarget: UInt32 = 0xB6D47A");
  });
});

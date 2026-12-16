# 0013: The design system across web and native

Status: proposed, 2026-12-15. [0015](0015-phone-first.md) makes the shared chart geometry necessary. [0016](0016-web-with-effect-ui.md) changes the web part: Effect UI, and no Storybook.

This record covers the technical form only. The design thread owns the look.

Labels: "verified" is a fact from a source that this work read. "Inferred" follows from verified facts.

## Context

The style is "Reed Rhythm": heath colours, Source Serif 4 for names and large numbers, Figtree for the interface. The charts are custom SVG and canvas. Three clients show the same data: the web, the phone and the watch.

`packages/ui` of isagentready is a React library with Tailwind CSS 4, DaisyUI, Storybook 11 and D3 renderers that load after the mount (verified). Its parity tests against Phoenix have no use for Leveret.

## Choice

### Tokens: one source, two outputs

- `packages/tokens` holds the colours, the type sizes, the spacing and the radii as one data file.
- A script in `tooling/` writes a CSS file with custom properties for the web and a Swift file with constants for the phone and the watch.
- CI fails when a written file is older than the source.
- The two font families have the SIL Open Font License, so the native applications can hold the font files (inferred from the font licenses; check the license files at build).

### Web

- `packages/ui`: Effect UI components, Tailwind CSS 4 with the tokens. No React, no Storybook and no DaisyUI ([0016](0016-web-with-effect-ui.md)).
- The package imports no Effect, as in isagentready.
- A chart is a component that gets a plain data object. The geometry (scales, paths, the workout bands) is a pure module without React, so a test can check it without a DOM.

### Charts on native

| Client                    | Charts                                                  | Reason                                           |
| ------------------------- | ------------------------------------------------------- | ------------------------------------------------ |
| Phone, review and prepare | The web charts, in the web view (see 0004)              | One implementation                               |
| Phone, native screens     | SwiftUI with the tokens; small charts with Swift Charts | Few and simple                                   |
| Watch                     | SwiftUI `Canvas`                                        | Small screen, one update per second, no web view |

The watch has few charts: a step bar, a target gauge and the route. They are their own designs, not small copies of the web charts.

### One chart behaviour

When a chart moves to SwiftUI later, the geometry module is the specification. Its test vectors (data in, path points out) are files that a Swift test can also read, as in 0002.

### Checks

- A gallery route with each component in each state, with screenshot comparison between the light and dark themes and two sizes.
- The property lane of isagentready (Bombadil) for the web application: no horizontal overflow, no `NaN` in an SVG attribute, one `main` and one `h1` per page.
- Snapshot tests of the SwiftUI views for the watch sizes.

## Why

- Tokens as data keep the colours and sizes equal on three clients without a shared runtime.
- A pure geometry module makes the custom charts testable and portable.

## Reversal

Easy.

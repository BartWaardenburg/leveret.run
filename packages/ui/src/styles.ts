/**
 * The Reed Rhythm base stylesheet of the web pages, in the Elevated Warm
 * direction (DESIGN.md): white cards with layered soft shadows on a warm
 * alabaster canvas, a light sidebar with a thin olive bar on the current
 * link, Source Serif 4 for the titles of pages and runs, and Figtree with
 * tabular figures for the rest.
 *
 * It reads the colours, fonts, radii and shadows from the custom properties
 * that `cssText` of `@leveret/tokens/render` writes, so a page must include
 * both. The classes hold what inline styles cannot: hover and focus states,
 * the narrow-screen layout, and reduced motion.
 */

/** The width of the sidebar on a wide screen, in pixels. */
export const RAIL_WIDTH = 220;

/** Below this viewport width the sidebar becomes a bar above the page, in pixels. */
export const NARROW_BREAKPOINT = 860;

/** Ink at a low alpha: the hairlines between rows and around regions. */
const HAIRLINE = "rgba(46, 42, 36, 0.08)";

/** A softer hairline, between the rows of a table. */
const HAIRLINE_SOFT = "rgba(46, 42, 36, 0.05)";

/** The background of a hovered link or button on the canvas. */
const HOVER = "rgba(46, 42, 36, 0.04)";

/** The olive tint behind the current link and a hovered table row. */
const OLIVE_TINT = "rgba(86, 99, 63, 0.09)";

/** The focus ring of an input: a soft olive halo. */
const FOCUS_HALO = "0 0 0 3px rgba(86, 99, 63, 0.2)";

/** The raised edge of a solid olive button. */
const BUTTON_EDGE = "inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 1px 2px rgba(55, 66, 42, 0.3)";

/** The base rules and the component classes of Reed Rhythm. */
export const reedRhythmStyle = `
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
html, body { margin: 0; background: var(--color-canvas); color: var(--color-ink); }
body { font-family: var(--font-sans); font-size: 14px; font-weight: 400; line-height: 1.45; font-variant-numeric: var(--font-numeric); -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; text-rendering: optimizeLegibility; }
h1 { font-family: var(--font-serif); font-weight: 600; letter-spacing: -0.012em; line-height: 1.12; color: var(--color-ink); font-optical-sizing: auto; }
h2, h3 { font-family: var(--font-sans); font-weight: 600; letter-spacing: -0.005em; line-height: 1.25; color: var(--color-ink); }
p { margin: 0 0 var(--spacing-sm); }
a { color: var(--color-deep-olive); text-decoration-thickness: 1px; text-underline-offset: 3px; }
a:hover { text-decoration-thickness: 2px; }
button, input, select, textarea { font: inherit; color: inherit; }
button { cursor: pointer; }
button:disabled { opacity: 0.55; cursor: default; }
svg { overflow: visible; }
::selection { background: var(--color-heather); color: var(--color-ink); }
:focus { outline: none; }
:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; border-radius: 4px; }
table { border-collapse: collapse; width: 100%; font-variant-numeric: var(--font-numeric); }
th { font-weight: 500; }
.rr-visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

.rr-shell { display: grid; grid-template-columns: ${RAIL_WIDTH}px minmax(0, 1fr); min-height: 100vh; background: var(--color-canvas); }
.rr-rail { position: sticky; top: 0; height: 100vh; display: flex; flex-direction: column; gap: 20px; padding: 22px 12px 16px; background: var(--color-canvas); box-shadow: inset -1px 0 0 rgba(46, 42, 36, 0.06); overflow-y: auto; }
.rr-brand { display: flex; align-items: center; gap: 9px; padding: 0 8px; color: var(--color-ink); text-decoration: none; font-family: var(--font-serif); font-size: 21px; font-weight: 600; letter-spacing: -0.015em; line-height: 1; }
.rr-brand:hover { text-decoration: none; }
.rr-nav ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.rr-nav a { position: relative; display: flex; align-items: center; gap: 10px; min-height: 36px; padding: 7px 10px; border-radius: var(--radius-md); color: var(--color-muted); font-size: 14px; font-weight: 400; letter-spacing: -0.003em; text-decoration: none; transition: background-color 120ms ease, color 120ms ease; }
.rr-nav a svg { opacity: 0.8; }
.rr-nav a:hover { background: ${HOVER}; color: var(--color-ink); }
.rr-nav a[aria-current="page"] { font-weight: 500; color: var(--color-deep-olive); background: ${OLIVE_TINT}; box-shadow: inset 0 0 0 1px rgba(86, 99, 63, 0.08); }
.rr-nav a[aria-current="page"] svg { opacity: 1; color: var(--color-olive); }
.rr-nav a[aria-current="page"]::before { content: ""; position: absolute; left: -12px; top: 9px; bottom: 9px; width: 2px; border-radius: 0 2px 2px 0; background: var(--color-olive); }
.rr-rail-foot { margin-top: auto; padding-top: 10px; border-top: 1px solid ${HAIRLINE}; }
.rr-rail-action { position: relative; display: flex; align-items: center; gap: 10px; width: 100%; min-height: 36px; padding: 7px 10px; border: 0; border-radius: var(--radius-md); background: transparent; color: var(--color-muted); font-size: 14px; font-weight: 400; text-align: left; text-decoration: none; transition: background-color 120ms ease, color 120ms ease; }
.rr-rail-action:hover { background: ${HOVER}; color: var(--color-ink); }
.rr-rail-action[aria-current="page"] { font-weight: 500; color: var(--color-deep-olive); background: ${OLIVE_TINT}; }
.rr-rail-alert { margin: 8px 10px 0; font-size: 12.5px; color: var(--color-deep-heather); }
.rr-main { min-width: 0; }
.rr-page { padding: clamp(20px, 3.2vw, 40px) clamp(20px, 3.6vw, 48px) 56px; max-width: 1160px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-content: start; }
.rr-page-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px var(--spacing-md); margin: 0 0 4px; }
.rr-page-title { margin: 0; font-size: 32px; }
.rr-page-count { color: var(--color-muted); font-size: 13px; }
.rr-muted { color: var(--color-muted); }

.rr-crumbs { display: flex; align-items: center; gap: 6px; min-height: 24px; font-size: 13px; color: var(--color-muted); }
.rr-crumbs a { color: var(--color-muted); text-decoration: none; }
.rr-crumbs a:hover { color: var(--color-ink); text-decoration: underline; }
.rr-crumbs [aria-current="page"] { color: var(--color-ink); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.rr-card { position: relative; background: var(--color-surface); border-radius: var(--radius-xl); box-shadow: var(--shadow-card); }
.rr-card-pad { padding: 18px 20px; }
.rr-card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin: 0 0 12px; }
.rr-card-title { margin: 0; font-size: 15px; font-weight: 500; letter-spacing: -0.005em; }
.rr-card-title small { margin-left: 8px; font-size: 13px; font-weight: 400; color: var(--color-muted); }

.rr-badge { display: inline-flex; align-items: center; height: 21px; padding: 0 8px; border-radius: 6px; font-size: 11.5px; font-weight: 500; letter-spacing: 0.01em; line-height: 1; white-space: nowrap; box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 1px 2px rgba(46, 42, 36, 0.22); }
.rr-button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 40px; padding: 8px 16px; border: 0; border-radius: 9px; background: var(--color-deep-olive); color: var(--color-paper); font-size: 14px; font-weight: 500; text-decoration: none; box-shadow: ${BUTTON_EDGE}; transition: background-color 120ms ease, box-shadow 120ms ease; }
.rr-button:hover:not(:disabled) { background: var(--color-olive); text-decoration: none; }
.rr-button-quiet { background: var(--color-surface); color: var(--color-ink); box-shadow: var(--shadow-control); }
.rr-button-quiet:hover:not(:disabled) { background: var(--color-surface); box-shadow: var(--shadow-control), 0 2px 6px -2px rgba(60, 45, 20, 0.16); }
.rr-field { display: grid; gap: 6px; font-size: 13px; font-weight: 500; color: var(--color-muted); }
.rr-input { min-height: 40px; padding: 8px 12px; border: 0; border-radius: 9px; background: var(--color-surface); color: var(--color-ink); font-size: 14px; font-weight: 400; box-shadow: var(--shadow-control); transition: box-shadow 120ms ease; }
.rr-input:hover { box-shadow: 0 0 0 1px rgba(60, 45, 20, 0.18), 0 1px 2px rgba(60, 45, 20, 0.07); }
.rr-input:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--color-olive), ${FOCUS_HALO}; }
.rr-alert { color: var(--color-deep-heather); font-weight: 500; }
.rr-status { color: var(--color-deep-olive); font-weight: 500; }

.rr-table th { padding: 8px 10px 7px; border-bottom: 1px solid ${HAIRLINE}; color: var(--color-muted); font-size: 12px; font-weight: 500; letter-spacing: 0.01em; text-align: left; white-space: nowrap; }
.rr-table td { height: 40px; padding: 6px 10px; border-bottom: 1px solid ${HAIRLINE_SOFT}; vertical-align: middle; font-size: 13.5px; white-space: nowrap; }
.rr-table th:first-child, .rr-table td:first-child { padding-left: 0; }
.rr-table th:last-child, .rr-table td:last-child { padding-right: 0; }
.rr-table tbody tr:last-child td { border-bottom: 0; }
.rr-table tbody tr { transition: background-color 120ms ease; }
.rr-table tbody tr:hover { background: rgba(86, 99, 63, 0.035); }
.rr-table .rr-num { text-align: right; white-space: nowrap; }
.rr-table .rr-strong { font-weight: 600; }
.rr-table a { color: var(--color-ink); font-weight: 500; text-decoration: none; }
.rr-table a:hover { color: var(--color-deep-olive); text-decoration: underline; }
.rr-table-wrap { overflow-x: auto; }

.rr-kpis { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); margin-top: 18px; }
.rr-kpis > * { padding: 2px 16px 0; box-shadow: inset 1px 0 0 ${HAIRLINE}; }
.rr-kpis > :first-child { padding-left: 0; box-shadow: none; }
.rr-kpi-label { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 400; color: var(--color-muted); white-space: nowrap; }
.rr-kpi-label svg { color: var(--color-olive); opacity: 0.85; }
.rr-kpi-value { font-family: var(--font-sans); font-weight: 600; letter-spacing: -0.02em; line-height: 1.1; color: var(--color-ink); }
.rr-kpi-unit { margin-left: 2px; font-family: var(--font-sans); font-size: 12px; font-weight: 400; letter-spacing: 0; color: var(--color-muted); }
.rr-kpi-detail { font-size: 12px; color: var(--color-muted); white-space: nowrap; }
.rr-kpi-detail b { font-weight: 500; color: var(--color-ink); }

.rr-run-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.rr-run-card { display: grid; grid-template-columns: minmax(200px, 1.15fr) minmax(0, 2fr) auto; align-items: center; gap: 12px 28px; padding: 16px 20px; transition: box-shadow 160ms ease, transform 160ms ease; }
.rr-run-card:hover { box-shadow: var(--shadow-raised); transform: translateY(-1px); }
.rr-run-card:focus-within { box-shadow: 0 0 0 2px var(--color-olive), var(--shadow-card); }
.rr-run-title { margin: 0; font-family: var(--font-serif); font-size: 19px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.2; overflow-wrap: anywhere; }
.rr-run-title a { color: var(--color-ink); text-decoration: none; }
.rr-run-title a::after { content: ""; position: absolute; inset: 0; border-radius: var(--radius-xl); }
.rr-run-title a:focus-visible { outline: none; }
.rr-run-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; min-height: 21px; margin-top: 6px; font-size: 12.5px; color: var(--color-muted); }
.rr-run-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); margin: 0; }
.rr-run-stat { display: grid; gap: 2px; padding: 0 14px; box-shadow: inset 1px 0 0 ${HAIRLINE}; }
.rr-run-stat:first-child { padding-left: 0; box-shadow: none; }
.rr-run-stat dt { font-size: 12px; color: var(--color-muted); white-space: nowrap; }
.rr-run-stat dd { margin: 0; font-size: 17px; font-weight: 600; letter-spacing: -0.02em; white-space: nowrap; }
.rr-run-stat dd small { margin-left: 2px; font-size: 11.5px; font-weight: 400; letter-spacing: 0; color: var(--color-muted); }
.rr-run-signature { display: block; }
.rr-empty { display: grid; justify-items: start; gap: 12px; padding: 32px; }
.rr-empty h2 { margin: 0; font-family: var(--font-serif); font-size: 24px; font-weight: 600; }

.rr-review { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
.rr-review-hero { padding: 20px 22px 18px; }
.rr-review-top { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 16px 32px; }
.rr-review-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font-size: 13px; color: var(--color-muted); }
.rr-review-meta time { display: inline-flex; align-items: center; gap: 6px; }
.rr-review-top h1 { margin: 10px 0 0; font-size: clamp(28px, 3.4vw, 34px); overflow-wrap: anywhere; }
.rr-review-structure { margin: 4px 0 0; font-size: 13px; color: var(--color-muted); }
.rr-review-signature { display: grid; justify-items: end; gap: 4px; }
.rr-review-signature small { font-size: 11px; color: var(--color-muted); letter-spacing: 0.02em; }
.rr-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; font-size: 12px; color: var(--color-muted); }
.rr-legend span { display: inline-flex; align-items: center; gap: 6px; }
.rr-swatch { display: inline-block; flex: none; width: 10px; height: 10px; border-radius: 3px; }
.rr-chart-scroll { overflow-x: auto; padding-bottom: 2px; }
.rr-aligned svg { display: block; width: 100%; height: auto; }
.rr-chart-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin-top: 10px; min-height: 20px; }
.rr-readout { margin: 0 0 0 auto; font-size: 12.5px; color: var(--color-ink); font-variant-numeric: var(--font-numeric); white-space: nowrap; }
.rr-readout em { font-style: normal; color: var(--color-muted); margin: 0 5px; }
.rr-chart-hit { cursor: crosshair; touch-action: manipulation; }
.rr-step-name { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; white-space: nowrap; }

.rr-hero-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
.rr-hero { padding: 16px 18px; }

.rr-center { display: grid; place-items: center; align-content: center; min-height: calc(100vh - 2 * clamp(20px, 3.2vw, 40px)); }
.rr-auth-card { width: min(100%, 400px); padding: 36px 32px 28px; display: grid; justify-items: center; gap: 14px; text-align: center; }
.rr-auth-card h1 { margin: 2px 0 4px; font-size: 30px; }
.rr-auth-actions { display: grid; gap: 10px; width: 100%; }

.rr-dropzone { position: relative; display: grid; place-items: center; gap: 6px; min-height: 176px; padding: 28px; border: 1.5px dashed rgba(86, 99, 63, 0.32); border-radius: var(--radius-lg); background: var(--color-canvas); color: var(--color-olive); text-align: center; box-shadow: var(--shadow-well); transition: border-color 120ms ease, background-color 120ms ease; }
.rr-dropzone:hover, .rr-dropzone:focus-within { border-color: var(--color-olive); background: #F1EDE4; }
.rr-dropzone-title { font-size: 16px; font-weight: 600; color: var(--color-ink); }
.rr-dropzone input[type="file"] { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.rr-file-status { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; }
.rr-file-status::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }

.rr-code-input { width: 100%; min-height: 68px; padding: 10px 16px; border: 0; border-radius: var(--radius-lg); background: var(--color-surface); color: var(--color-ink); font-family: var(--font-sans); font-size: 34px; font-weight: 600; letter-spacing: 0.3em; text-align: center; text-transform: uppercase; font-variant-numeric: var(--font-numeric); box-shadow: var(--shadow-control); }
.rr-code-input:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--color-olive), ${FOCUS_HALO}; }
.rr-code-input[aria-invalid="true"] { box-shadow: 0 0 0 1px var(--color-deep-heather), 0 0 0 3px rgba(125, 68, 112, 0.16); }

@media (max-width: 1080px) {
  .rr-run-card { grid-template-columns: minmax(0, 1fr) auto; }
  .rr-run-stats { grid-column: 1 / -1; grid-row: 2; }
  .rr-kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 16px; }
  .rr-kpis > :nth-child(4) { padding-left: 0; box-shadow: none; }
}

@media (max-width: ${NARROW_BREAKPOINT}px) {
  .rr-shell { display: block; }
  .rr-rail { position: sticky; z-index: 5; height: auto; flex-direction: row; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 10px 14px; box-shadow: inset 0 -1px 0 rgba(46, 42, 36, 0.08); background: rgba(245, 242, 235, 0.94); backdrop-filter: blur(8px); }
  .rr-brand { font-size: 19px; padding: 0; }
  .rr-nav { order: 3; flex-basis: 100%; overflow-x: auto; }
  .rr-nav ul { display: flex; gap: 4px; }
  .rr-nav a { min-height: 34px; padding: 6px 10px; white-space: nowrap; }
  .rr-nav a[aria-current="page"]::before { left: 10px; right: 10px; top: auto; bottom: -1px; width: auto; height: 2px; border-radius: 2px 2px 0 0; }
  .rr-rail-foot { margin: 0 0 0 auto; padding: 0; border: 0; }
  .rr-rail-action { min-height: 34px; padding: 6px 10px; }
  .rr-page-title { font-size: 28px; }
}

@media (max-width: 560px) {
  .rr-run-card { grid-template-columns: minmax(0, 1fr); padding: 14px 16px; }
  .rr-run-signature { display: none; }
  .rr-run-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); row-gap: 10px; }
  .rr-run-stat:nth-child(3) { padding-left: 0; box-shadow: none; }
  .rr-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rr-kpis > :nth-child(4) { padding-left: 16px; box-shadow: inset 1px 0 0 ${HAIRLINE}; }
  .rr-kpis > :nth-child(odd) { padding-left: 0; box-shadow: none; }
  .rr-review-signature { justify-items: start; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; animation: none !important; }
  .rr-run-card:hover { transform: none; }
}
`;

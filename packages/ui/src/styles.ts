/**
 * The Reed Rhythm base stylesheet of the web pages. It reads the colours,
 * fonts and sizes from the custom properties that `cssText` of
 * `@leveret/tokens/render` writes, so a page must include both. The classes
 * hold what inline styles cannot: hover and focus states, the narrow-screen
 * layout, and reduced motion.
 */

/** The width of the sidebar on a wide screen, in pixels. */
export const RAIL_WIDTH = 220;

/** Below this viewport width the sidebar becomes a bar above the page, in pixels. */
export const NARROW_BREAKPOINT = 860;

/** The background of a hovered row or link on sand and paper. */
const HOVER = "#EFE5D3";

/** The base rules and the component classes of Reed Rhythm. */
export const reedRhythmStyle = `
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
html, body { margin: 0; background: var(--color-paper); color: var(--color-ink); }
body { font-family: var(--font-sans); font-size: 15px; font-weight: 500; line-height: 1.45; font-variant-numeric: var(--font-numeric); -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility; }
h1, h2, h3 { font-family: var(--font-serif); font-weight: 700; letter-spacing: -0.02em; line-height: 1.1; color: var(--color-ink); }
p { margin: 0 0 var(--spacing-sm); }
a { color: var(--color-deep-olive); text-decoration-thickness: 1px; text-underline-offset: 3px; }
a:hover { text-decoration-thickness: 2px; }
button, input, select, textarea { font: inherit; color: inherit; }
button { cursor: pointer; }
button:disabled { opacity: 0.55; cursor: default; }
svg { overflow: visible; }
::selection { background: var(--color-heather); color: var(--color-ink); }
:focus { outline: none; }
:focus-visible { outline: 2px solid var(--color-deep-heather); outline-offset: 2px; border-radius: 4px; }
table { border-collapse: collapse; width: 100%; font-variant-numeric: var(--font-numeric); }
th { font-weight: 600; }
.rr-visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

.rr-shell { display: grid; grid-template-columns: ${RAIL_WIDTH}px minmax(0, 1fr); min-height: 100vh; background: linear-gradient(90deg, var(--color-sand) ${RAIL_WIDTH - 1}px, var(--color-line) ${RAIL_WIDTH - 1}px ${RAIL_WIDTH}px, var(--color-paper) ${RAIL_WIDTH}px); }
.rr-rail { position: sticky; top: 0; height: 100vh; display: flex; flex-direction: column; gap: var(--spacing-lg); padding: 24px 16px; background: var(--color-sand); border-right: 1px solid var(--color-line); overflow-y: auto; }
.rr-brand { display: flex; align-items: center; gap: 8px; padding: 0 6px; color: var(--color-deep-olive); text-decoration: none; font-family: var(--font-serif); font-size: 27px; font-weight: 700; letter-spacing: -0.04em; line-height: 1; }
.rr-brand:hover { text-decoration: none; }
.rr-nav ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.rr-nav a { display: flex; align-items: center; gap: 12px; min-height: 42px; padding: 10px 12px; border-radius: 10px; color: var(--color-deep-olive); font-size: 15px; font-weight: 600; text-decoration: none; transition: background-color 120ms ease, color 120ms ease; }
.rr-nav a:hover { background: ${HOVER}; }
.rr-nav a[aria-current="page"] { background: var(--color-deep-olive); color: var(--color-paper); }
.rr-rail-foot { margin-top: auto; padding-top: var(--spacing-md); border-top: 1px solid var(--color-line); }
.rr-rail-action { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 42px; padding: 10px 12px; border: 0; border-radius: 10px; background: transparent; color: var(--color-deep-olive); font-size: 15px; font-weight: 600; text-align: left; text-decoration: none; }
.rr-rail-action:hover { background: ${HOVER}; }
.rr-rail-action[aria-current="page"] { background: var(--color-deep-olive); color: var(--color-paper); }
.rr-rail-alert { margin: 8px 12px 0; font-size: 13px; color: var(--color-deep-heather); }
.rr-main { min-width: 0; }
.rr-page { padding: clamp(24px, 4vw, 56px); max-width: 1180px; }
.rr-page-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: var(--spacing-md); margin: 0 0 var(--spacing-lg); }
.rr-page-title { font-size: 44px; margin: 0; }
.rr-section { padding: var(--spacing-xl) 0; border-top: 1px solid var(--color-line); }
.rr-section:first-child { border-top: 0; padding-top: 0; }
.rr-section-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--spacing-sm) var(--spacing-md); margin: 0 0 var(--spacing-md); }
.rr-section-title { font-size: 28px; margin: 0; }
.rr-muted { color: var(--color-muted); }

.rr-card { background: var(--color-paper); border: 1px solid var(--color-line); border-radius: 14px; }
.rr-badge { display: inline-flex; align-items: center; gap: 6px; padding: 4px 12px; border-radius: 999px; font-size: 13px; font-weight: 600; line-height: 1.4; white-space: nowrap; }
.rr-button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 44px; padding: 10px 20px; border: 1px solid var(--color-deep-olive); border-radius: 999px; background: var(--color-deep-olive); color: var(--color-paper); font-size: 15px; font-weight: 600; text-decoration: none; transition: background-color 120ms ease, border-color 120ms ease; }
.rr-button:hover:not(:disabled) { background: var(--color-olive); border-color: var(--color-olive); }
.rr-button-quiet { background: transparent; color: var(--color-deep-olive); border-color: var(--color-line); }
.rr-button-quiet:hover:not(:disabled) { background: ${HOVER}; border-color: var(--color-deep-olive); }
.rr-field { display: grid; gap: 6px; font-size: 14px; font-weight: 600; color: var(--color-muted); }
.rr-input { min-height: 44px; padding: 10px 14px; border: 1px solid var(--color-line); border-radius: 10px; background: #FFFDF8; color: var(--color-ink); font-weight: 500; transition: border-color 120ms ease, box-shadow 120ms ease; }
.rr-input:hover { border-color: #CDBDA3; }
.rr-input:focus-visible { outline: none; border-color: var(--color-deep-olive); box-shadow: 0 0 0 3px rgba(86, 99, 63, 0.22); }
.rr-alert { color: var(--color-deep-heather); font-weight: 600; }
.rr-status { color: var(--color-deep-olive); font-weight: 600; }

.rr-table th { padding: 10px 12px; border-bottom: 1px solid var(--color-line); color: var(--color-muted); font-size: 13px; font-weight: 600; text-align: left; white-space: nowrap; }
.rr-table td { padding: 12px; border-bottom: 1px solid var(--color-line); vertical-align: middle; font-size: 14px; }
.rr-table tbody tr { transition: background-color 120ms ease; }
.rr-table tbody tr:hover { background: ${HOVER}; }
.rr-table .rr-num { text-align: right; white-space: nowrap; }
.rr-table .rr-strong { font-weight: 700; }
.rr-table-wrap { overflow-x: auto; }

.rr-kpis { display: flex; flex-wrap: wrap; gap: var(--spacing-lg) clamp(24px, 4vw, 56px); }
.rr-kpi-label { display: inline-flex; align-items: center; gap: 6px; font-size: 14px; font-weight: 600; color: var(--color-ink); }
.rr-kpi-label svg { color: var(--color-deep-olive); }
.rr-kpi-value { font-family: var(--font-serif); font-weight: 600; letter-spacing: -0.04em; line-height: 1.05; }
.rr-kpi-unit { margin-left: 4px; font-family: var(--font-sans); font-size: 13px; font-weight: 600; letter-spacing: 0; color: var(--color-muted); }

.rr-run-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
.rr-run-card { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px var(--spacing-lg); padding: 18px 22px; transition: border-color 120ms ease, box-shadow 120ms ease; }
.rr-run-card:hover { border-color: #CDBDA3; box-shadow: 0 1px 0 rgba(46, 42, 36, 0.04), 0 6px 18px -12px rgba(46, 42, 36, 0.35); }
.rr-run-card:focus-within { border-color: var(--color-deep-olive); }
.rr-run-title { margin: 0; font-size: 22px; }
.rr-run-title a { color: var(--color-ink); text-decoration: none; }
.rr-run-title a::after { content: ""; position: absolute; inset: 0; border-radius: 14px; }
.rr-run-title a:focus-visible { outline: none; }
.rr-run-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-top: 6px; font-size: 13px; color: var(--color-muted); }
.rr-run-stats { display: flex; flex-wrap: wrap; gap: 6px 28px; margin-top: 14px; }
.rr-run-stat { display: grid; gap: 1px; }
.rr-run-stat dt { font-size: 12px; font-weight: 600; color: var(--color-muted); }
.rr-run-stat dd { margin: 0; font-family: var(--font-serif); font-size: 22px; font-weight: 600; letter-spacing: -0.03em; }
.rr-run-stat dd small { margin-left: 3px; font-family: var(--font-sans); font-size: 12px; font-weight: 600; letter-spacing: 0; color: var(--color-muted); }
.rr-empty { display: grid; justify-items: start; gap: var(--spacing-sm); padding: 40px; }
.rr-empty h2 { margin: 0; font-size: 26px; }

.rr-review-field { padding: clamp(24px, 4vw, 48px) clamp(24px, 4vw, 56px) 32px; border-bottom: 1px solid var(--color-line); }
.rr-review-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--spacing-sm) var(--spacing-md); }
.rr-review-date { display: inline-flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 600; }
.rr-review-title { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: var(--spacing-md) var(--spacing-xl); margin: 14px 0 26px; }
.rr-review-title h1 { margin: 0; font-size: clamp(36px, 5vw, 56px); letter-spacing: -0.035em; overflow-wrap: anywhere; }
.rr-review-body { padding: 0 clamp(24px, 4vw, 56px) 56px; max-width: 1180px; }
.rr-review-body > .rr-section:first-child { padding-top: var(--spacing-xl); }
.rr-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; font-size: 13px; font-weight: 600; color: var(--color-muted); }
.rr-legend span { display: inline-flex; align-items: center; gap: 6px; }
.rr-swatch { display: inline-block; flex: none; width: 12px; height: 12px; border-radius: 3px; }
.rr-chart-scroll { overflow-x: auto; padding-bottom: 4px; }
.rr-aligned svg { display: block; width: 100%; height: auto; }
.rr-step-name { display: inline-flex; align-items: center; gap: 10px; font-weight: 600; }

.rr-hero-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin: 0 0 var(--spacing-xl); }
.rr-hero { padding: 18px 20px 20px; }
.rr-hero-value { font-size: 44px; }

.rr-center { display: grid; place-items: center; min-height: calc(100vh - 2 * clamp(24px, 4vw, 56px)); }
.rr-auth-card { width: min(100%, 420px); padding: 40px 36px 32px; display: grid; justify-items: center; gap: var(--spacing-md); text-align: center; }
.rr-auth-card h1 { margin: 4px 0 0; font-size: 36px; }
.rr-auth-actions { display: grid; gap: 10px; width: 100%; }

.rr-dropzone { position: relative; display: grid; place-items: center; gap: 8px; min-height: 188px; padding: 28px; border: 1.5px dashed #CDBDA3; border-radius: 14px; background: var(--color-sand); color: var(--color-deep-olive); text-align: center; transition: border-color 120ms ease, background-color 120ms ease; }
.rr-dropzone:hover, .rr-dropzone:focus-within { border-color: var(--color-deep-olive); background: ${HOVER}; }
.rr-dropzone-title { font-family: var(--font-serif); font-size: 22px; font-weight: 700; color: var(--color-ink); }
.rr-dropzone input[type="file"] { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.rr-file-status { display: inline-flex; align-items: center; gap: 8px; font-weight: 600; }
.rr-file-status::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: currentColor; }

.rr-code-input { width: 100%; min-height: 72px; padding: 12px 16px; border: 1px solid var(--color-line); border-radius: 12px; background: #FFFDF8; color: var(--color-ink); font-family: var(--font-serif); font-size: 40px; font-weight: 600; letter-spacing: 0.32em; text-align: center; text-transform: uppercase; font-variant-numeric: var(--font-numeric); }
.rr-code-input:focus-visible { outline: none; border-color: var(--color-deep-olive); box-shadow: 0 0 0 3px rgba(86, 99, 63, 0.22); }
.rr-code-input[aria-invalid="true"] { border-color: var(--color-deep-heather); }

@media (max-width: ${NARROW_BREAKPOINT}px) {
  .rr-shell { display: block; background: var(--color-paper); }
  .rr-rail { position: sticky; z-index: 5; height: auto; flex-direction: row; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 10px 14px; border-right: 0; border-bottom: 1px solid var(--color-line); }
  .rr-brand { font-size: 22px; padding: 0; }
  .rr-nav { order: 3; flex-basis: 100%; overflow-x: auto; }
  .rr-nav ul { display: flex; gap: 4px; }
  .rr-nav a { min-height: 36px; padding: 6px 12px; white-space: nowrap; }
  .rr-rail-foot { margin: 0 0 0 auto; padding: 0; border: 0; }
  .rr-rail-action { min-height: 36px; padding: 6px 12px; }
  .rr-run-card { grid-template-columns: minmax(0, 1fr); }
  .rr-page-title { font-size: 36px; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; animation: none !important; }
}
`;

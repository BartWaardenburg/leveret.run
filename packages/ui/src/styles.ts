/**
 * The Reed Rhythm base stylesheet of the web pages, in the Precision
 * Instrument direction: white cards with layered soft shadows on a warm
 * alabaster canvas, a 56 px icon rail with a thin olive bar on the current
 * link, a quiet telemetry ribbon above the page, Source Serif 4 for the
 * titles of pages and runs, and Figtree with tabular figures for the rest.
 *
 * It reads the colours, fonts, radii and shadows from the custom properties
 * that `cssText` of `@leveret/tokens/render` writes, so a page must include
 * both. The classes hold what inline styles cannot: hover and focus states,
 * the narrow-screen layout, and reduced motion.
 */

/** The width of the icon rail on a wide screen, in pixels. */
export const RAIL_WIDTH = 56;

/** The size of one item of the icon rail, in pixels. */
const RAIL_ITEM = 36;

/** Below this viewport width the rail becomes a bar above the page, in pixels. */
export const NARROW_BREAKPOINT = 860;

/** Ink at a low alpha: the hairlines between rows and around regions. */
const HAIRLINE = "rgba(46, 42, 36, 0.08)";

/** A softer hairline, between the rows of a table. */
const HAIRLINE_SOFT = "rgba(46, 42, 36, 0.05)";

/** The background of a hovered link or button on the canvas. */
const HOVER = "rgba(46, 42, 36, 0.04)";

/** The olive tint behind the current link and a hovered table row. */
const OLIVE_TINT = "rgba(86, 99, 63, 0.09)";

/** The hairline inside a card: between the rows of the runs list. */
const ROW_LINE = "#F0ECE5";

/** The ground of a track or an empty pip: a warm well. */
const WELL = "#EFECE6";

/** A darker warm track that meets 3:1 non-text contrast on white cards and hovered rows. */
const TRACK_CONTRAST = "#8E8578";

/** The column template of the runs list, shared by its head and its rows. */
const RUN_COLUMNS =
  "[date] 92px [run] minmax(150px, 1fr) [family] 96px [signature] 184px [km] 60px [time] 70px [pace] 58px [power] 58px [hr] 58px [result] 146px [load] 86px";

/** The column template of the runs list without the signature, on a mid-size screen. */
const RUN_COLUMNS_MID =
  "[date] 92px [run] minmax(150px, 1fr) [family] 96px [km] 60px [time] 70px [pace] 58px [power] 58px [hr] 58px [result] 146px [load] 86px";

/** The column template of the runs list on a small laptop screen. */
const RUN_COLUMNS_SMALL =
  "[date] 84px [run] minmax(130px, 1fr) [km] 56px [time] 66px [power] 54px [hr] 54px [result] 140px [load] 80px";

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
.rr-rail { position: sticky; top: 0; z-index: 10; height: 100vh; display: flex; flex-direction: column; align-items: center; gap: 18px; padding: 14px 0 14px; background: var(--color-canvas); box-shadow: inset -1px 0 0 ${HAIRLINE}; }
.rr-brand, .rr-nav a, .rr-rail-action { position: relative; display: grid; place-items: center; width: ${RAIL_ITEM}px; height: ${RAIL_ITEM}px; padding: 0; border: 0; border-radius: 9px; background: transparent; color: var(--color-muted); text-decoration: none; transition: background-color 120ms ease, color 120ms ease; }
.rr-brand { color: var(--color-deep-olive); }
.rr-brand:hover, .rr-nav a:hover, .rr-rail-action:hover { background: ${HOVER}; color: var(--color-ink); text-decoration: none; }
.rr-nav ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.rr-nav a[aria-current="page"], .rr-rail-action[aria-current="page"] { color: var(--color-deep-olive); background: ${OLIVE_TINT}; box-shadow: inset 0 0 0 1px rgba(86, 99, 63, 0.1); }
.rr-nav a[aria-current="page"]::before { content: ""; position: absolute; left: -10px; top: 9px; bottom: 9px; width: 2px; border-radius: 0 2px 2px 0; background: var(--color-olive); }
.rr-rail-tip { position: absolute; left: calc(100% + 10px); top: 50%; z-index: 20; padding: 4px 8px; border-radius: 6px; background: var(--color-ink); color: var(--color-paper); font-size: 12px; font-weight: 500; line-height: 1.3; letter-spacing: 0; white-space: nowrap; pointer-events: none; opacity: 0; transform: translate(-4px, -50%); transition: opacity 120ms ease, transform 120ms ease; box-shadow: 0 4px 12px -4px rgba(31, 29, 26, 0.35); }
.rr-brand:hover .rr-rail-tip, .rr-brand:focus-visible .rr-rail-tip, .rr-nav a:hover .rr-rail-tip, .rr-nav a:focus-visible .rr-rail-tip, .rr-rail-action:hover .rr-rail-tip, .rr-rail-action:focus-visible .rr-rail-tip { opacity: 1; transform: translate(0, -50%); }
.rr-rail-foot { display: grid; justify-items: center; gap: 6px; margin-top: auto; padding-top: 10px; box-shadow: inset 0 1px 0 ${HAIRLINE}; }
.rr-rail-alert { position: absolute; left: calc(100% + 10px); bottom: 12px; width: 220px; margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--color-surface); box-shadow: var(--shadow-raised); font-size: 12.5px; color: var(--color-deep-heather); }

.rr-ribbon { position: sticky; top: 0; z-index: 5; display: flex; align-items: stretch; min-height: 36px; background: rgba(255, 255, 255, 0.92); backdrop-filter: blur(8px); box-shadow: inset 0 -1px 0 ${HAIRLINE}; font-size: 12px; overflow-x: auto; scrollbar-width: none; }
.rr-ribbon::-webkit-scrollbar { display: none; }
.rr-ribbon dl { display: flex; align-items: stretch; flex: 0 0 auto; margin: 0; }
.rr-ribbon-cell { display: flex; align-items: center; flex: 0 0 auto; gap: 7px; padding: 0 16px; white-space: nowrap; box-shadow: inset -1px 0 0 ${ROW_LINE}; }
.rr-ribbon-cell dt { display: inline-flex; align-items: center; gap: 7px; color: var(--color-muted); font-weight: 500; }
.rr-ribbon-cell dd[data-sync] { display: inline-flex; align-items: center; gap: 7px; }
.rr-ribbon-cell dd { margin: 0; color: var(--color-ink); font-weight: 600; font-variant-numeric: var(--font-numeric); }
.rr-ribbon-cell dd small { margin-left: 1px; font-size: 11px; font-weight: 500; color: var(--color-muted); }
.rr-ribbon-sync { margin-left: auto; box-shadow: inset 1px 0 0 ${ROW_LINE}; }
.rr-ribbon-sync .rr-ribbon-cell:last-child { box-shadow: none; }
.rr-live { align-self: center; width: 6px; height: 6px; flex: none; border-radius: 50%; background: var(--color-olive); box-shadow: 0 0 0 3px rgba(86, 99, 63, 0.16); }
.rr-live[data-state="waiting"] { background: var(--color-ochre); box-shadow: 0 0 0 3px rgba(176, 138, 62, 0.18); }
.rr-live[data-state="offline"] { background: var(--color-deep-heather); box-shadow: 0 0 0 3px rgba(125, 68, 112, 0.16); }
.rr-main { min-width: 0; }
.rr-page { padding: clamp(20px, 3vw, 36px) clamp(16px, 3.2vw, 44px) 56px; max-width: 1320px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-content: start; }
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
.rr-file-button { position: relative; overflow: hidden; }
.rr-file-button input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.rr-file-button:focus-within { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-button-quiet { background: var(--color-surface); color: var(--color-ink); box-shadow: var(--shadow-control); }
.rr-button-quiet:hover:not(:disabled) { background: var(--color-surface); box-shadow: var(--shadow-control), 0 2px 6px -2px rgba(60, 45, 20, 0.16); }
.rr-field { display: grid; gap: 6px; font-size: 13px; font-weight: 500; color: var(--color-muted); }
.rr-input { min-height: 40px; padding: 8px 12px; border: 0; border-radius: 9px; background: var(--color-surface); color: var(--color-ink); font-size: 14px; font-weight: 400; box-shadow: var(--shadow-control); transition: box-shadow 120ms ease; }
.rr-input:hover { box-shadow: 0 0 0 1px rgba(60, 45, 20, 0.18), 0 1px 2px rgba(60, 45, 20, 0.07); }
.rr-input:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--color-olive), ${FOCUS_HALO}; }
.rr-input[aria-invalid="true"] { box-shadow: 0 0 0 1.5px var(--color-deep-heather); }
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

.rr-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.rr-search { position: relative; flex: 1 1 260px; min-width: 0; }
.rr-search svg { position: absolute; left: 12px; top: 50%; transform: translateY(-50%); color: var(--color-muted); pointer-events: none; }
.rr-search .rr-input { width: 100%; min-height: 36px; padding-left: 36px; }
.rr-select { min-height: 36px; padding: 6px 30px 6px 12px; border: 0; border-radius: 9px; background: var(--color-surface) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%236A6155' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") no-repeat right 12px center; color: var(--color-ink); font-size: 13px; font-weight: 500; appearance: none; box-shadow: var(--shadow-control); }
.rr-select:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--color-olive), ${FOCUS_HALO}; }
.rr-toggle { display: inline-flex; align-items: center; gap: 8px; min-height: 36px; padding: 6px 12px 6px 8px; border-radius: 9px; background: var(--color-surface); color: var(--color-ink); font-size: 13px; font-weight: 500; white-space: nowrap; box-shadow: var(--shadow-control); cursor: pointer; }
.rr-toggle input { position: relative; flex: none; width: 28px; height: 16px; margin: 0; border-radius: 999px; background: ${WELL}; box-shadow: inset 0 0 0 1px var(--color-muted); appearance: none; cursor: pointer; transition: background-color 120ms ease; }
.rr-toggle input::after { content: ""; position: absolute; left: 2px; top: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--color-surface); box-shadow: 0 1px 2px rgba(31, 29, 26, 0.3); transition: transform 120ms ease; }
.rr-toggle input:checked { background: var(--color-olive); box-shadow: none; }
.rr-toggle input:checked::after { transform: translateX(12px); }
.rr-toggle input:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; }

.rr-runs { display: grid; gap: 14px; }
.rr-runs-grid { display: grid; grid-template-columns: ${RUN_COLUMNS}; column-gap: 10px; align-items: center; }
.rr-runs-head { padding: 0 20px; color: var(--color-muted); font-size: 11.5px; font-weight: 500; letter-spacing: 0.01em; }
.rr-runs-head > span { padding: 2px 0; white-space: nowrap; }
.rr-week { display: grid; gap: 8px; }
.rr-week-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 16px; padding: 0 4px; font-size: 12.5px; color: var(--color-muted); }
.rr-week-head h2 { margin: 0; font-size: 13px; font-weight: 600; color: var(--color-ink); }
.rr-week-head h2 span { margin-left: 8px; font-weight: 400; color: var(--color-muted); }
.rr-week-sum { display: flex; flex-wrap: wrap; gap: 2px 10px; font-variant-numeric: var(--font-numeric); }
.rr-week-sum b { font-weight: 600; color: var(--color-ink); }
.rr-week-card { list-style: none; margin: 0; padding: 0; overflow: hidden; }
.rr-run-row { position: relative; min-height: 58px; padding: 8px 20px; box-shadow: inset 0 -1px 0 ${ROW_LINE}; transition: background-color 120ms ease; }
.rr-run-row:last-child { box-shadow: none; }
.rr-run-row:hover { background: #F9F7F2; }
.rr-run-row:focus-within { background: #F7F5F0; }
.rr-run-row:focus-within::before { content: ""; position: absolute; left: 0; top: 10px; bottom: 10px; width: 2px; border-radius: 0 2px 2px 0; background: var(--color-ink); }
.rr-cell { min-width: 0; font-size: 13px; line-height: 1.25; }
.rr-cell-num { text-align: right; font-variant-numeric: var(--font-numeric); white-space: nowrap; }
.rr-cell-date b { display: block; font-size: 13px; font-weight: 600; white-space: nowrap; }
.rr-cell-date time { font-size: 11.5px; color: var(--color-muted); }
.rr-run-name { margin: 0; overflow: hidden; font-size: 14px; font-weight: 600; letter-spacing: -0.003em; line-height: 1.25; text-overflow: ellipsis; white-space: nowrap; }
.rr-run-name a { color: var(--color-ink); text-decoration: none; }
.rr-run-name a::after { content: ""; position: absolute; inset: 0; }
.rr-run-name a:hover { text-decoration: underline; }
.rr-run-name a:focus-visible { outline: none; }
.rr-run-detail { overflow: hidden; margin-top: 2px; font-size: 11.5px; color: var(--color-muted); text-overflow: ellipsis; white-space: nowrap; }
.rr-cell-hr { display: grid; justify-items: end; gap: 4px; }
.rr-cell-result { display: flex; justify-content: center; }
.rr-cell-load { display: flex; align-items: center; justify-content: flex-end; gap: 8px; color: var(--color-muted); font-variant-numeric: var(--font-numeric); }
.rr-none { color: #6A6155; }
.rr-label-sm { display: none; }

.rr-pips { display: inline-flex; gap: 2px; }
.rr-pip { width: 6px; height: 6px; border-radius: 1.5px; background: ${TRACK_CONTRAST}; box-shadow: inset 0 0 0 0.5px rgba(31, 29, 26, 0.12); }
.rr-pip[data-on="true"] { box-shadow: none; }
.rr-hr-bar { display: block; width: 24px; height: 2px; border-radius: 1px; background: ${TRACK_CONTRAST}; overflow: hidden; }
.rr-hr-bar > span { display: block; height: 2px; border-radius: 1px; }
.rr-pill { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 9px; border-radius: 11px; font-size: 11px; font-weight: 500; letter-spacing: 0.01em; white-space: nowrap; }
.rr-pill b { font-size: 12px; font-weight: 700; font-variant-numeric: var(--font-numeric); }
.rr-pill-dot { width: 6px; height: 6px; flex: none; border-radius: 3px; background: currentColor; }
.rr-pill[data-tone="in"] { background: rgba(86, 99, 63, 0.16); color: var(--color-deep-olive); }
.rr-pill[data-tone="in"] .rr-pill-dot { background: var(--color-olive); }
.rr-pill[data-tone="under"] { background: rgba(212, 168, 87, 0.26); color: #6B511F; }
.rr-pill[data-tone="under"] .rr-pill-dot { background: var(--color-ochre); }
.rr-pill[data-tone="over"], .rr-pill[data-tone="cp"] { background: rgba(201, 169, 192, 0.34); color: var(--color-deep-heather); }
.rr-pill[data-tone="pr"] { background: rgba(212, 168, 87, 0.22); color: #5F4818; }
.rr-pill[data-tone="pr"] .rr-pill-dot { background: var(--color-ochre); }

.rr-empty { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 340px); align-items: center; gap: 24px 40px; padding: 32px; }
.rr-empty h2 { margin: 0; font-family: var(--font-serif); font-size: 24px; font-weight: 600; }
.rr-empty-lead { display: grid; justify-items: start; gap: 12px; }
.rr-empty-lead p { margin: 0; color: var(--color-muted); }
.rr-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.rr-checklist { display: grid; gap: 14px; margin: 0; padding: 18px 20px; border-radius: var(--radius-lg); background: var(--color-paper); list-style: none; box-shadow: var(--shadow-well); }
.rr-checklist li { display: grid; grid-template-columns: 24px minmax(0, 1fr); align-items: start; gap: 2px 10px; font-size: 13px; }
.rr-checklist li > span:first-child { display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--color-surface); color: var(--color-muted); font-size: 11.5px; font-weight: 600; box-shadow: inset 0 0 0 1px rgba(31, 29, 26, 0.14); }
.rr-checklist li[data-done="true"] > span:first-child { background: var(--color-deep-olive); color: var(--color-paper); box-shadow: none; }
.rr-checklist b { font-weight: 600; color: var(--color-ink); }
.rr-checklist small { grid-column: 2; font-size: 12px; color: var(--color-muted); }

.rr-steps3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.rr-step-card { display: grid; grid-template-rows: auto auto 1fr auto; gap: 14px; padding: 22px 24px 20px; }
.rr-step-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12px; font-weight: 500; color: var(--color-muted); }
.rr-progress { display: inline-flex; gap: 4px; }
.rr-progress span { width: 18px; height: 3px; border-radius: 2px; background: ${WELL}; }
.rr-progress span[data-on="true"] { background: var(--color-deep-olive); }
.rr-step-card h2 { margin: 0; font-family: var(--font-serif); font-size: 22px; font-weight: 600; letter-spacing: -0.01em; }
.rr-step-card p { margin: 0; color: var(--color-muted); }
.rr-step-icon { color: var(--color-olive); }
.rr-step-foot { font-size: 12px; color: var(--color-muted); }
.rr-step-card[data-state="done"] .rr-step-icon { color: var(--color-deep-olive); }
.rr-done { display: inline-flex; align-items: center; gap: 6px; color: var(--color-deep-olive); font-weight: 500; }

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
.rr-chart-hit { cursor: crosshair; touch-action: manipulation; user-select: none; -webkit-user-select: none; }
.rr-step-name { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; white-space: nowrap; }

.rr-review-line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; margin: 8px 0 0; font-size: 12.5px; color: var(--color-muted); }
.rr-review-line b { font-weight: 600; color: var(--color-ink); font-variant-numeric: var(--font-numeric); }
.rr-route { display: grid; grid-template-columns: minmax(0, 1.65fr) minmax(240px, 1fr); gap: 20px 24px; align-items: start; }
.rr-route-map svg { display: block; width: 100%; height: auto; }
.rr-route-side { display: grid; gap: 16px; }
.rr-route-stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.rr-route-side svg[data-elevation] { display: block; width: 100%; height: auto; }
.rr-swatch-line { display: inline-block; flex: none; width: 14px; height: 0; border-top: 3px solid currentColor; border-radius: 2px; }
.rr-swatch-line[data-dashed="true"] { border-top-style: dashed; }
.rr-table tfoot td { height: 40px; padding: 6px 10px; border-top: 1px solid ${HAIRLINE}; font-size: 13.5px; font-weight: 600; white-space: nowrap; }
.rr-table tfoot td:first-child { padding-left: 0; }
.rr-table tfoot td:last-child { padding-right: 0; }
.rr-in { font-weight: 600; }

.rr-hero-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
.rr-hero { padding: 16px 18px; }

.rr-hero-detail { margin-top: 6px; font-size: 12px; color: var(--color-muted); }
.rr-hero-detail b { font-weight: 600; color: var(--color-ink); }
.rr-type { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 5px; font-size: 11.5px; font-weight: 600; letter-spacing: 0.01em; }
.rr-type[data-type="test"] { background: var(--color-ink); color: var(--color-paper); }
.rr-type[data-type="auto"] { background: ${WELL}; color: var(--color-muted); }
.rr-type[data-type="unknown"] { color: var(--color-muted); }
.rr-eligibility { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; font-size: 12.5px; color: var(--color-muted); }
.rr-check { display: inline-flex; align-items: center; gap: 5px; font-weight: 500; color: var(--color-ink); }
.rr-check > span { display: grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; }
.rr-check[data-ok="true"] > span { background: var(--color-olive); color: var(--color-paper); }
.rr-check[data-ok="false"] { color: var(--color-muted); }
.rr-check[data-ok="false"] > span { box-shadow: inset 0 0 0 1px rgba(31, 29, 26, 0.24); }
.rr-bests { display: grid; grid-template-columns: minmax(120px, auto) repeat(6, minmax(0, 1fr)); align-items: stretch; }
.rr-bests > * { display: grid; align-content: center; gap: 2px; padding: 2px 16px; box-shadow: inset 1px 0 0 ${HAIRLINE}; min-width: 0; }
.rr-bests > :first-child { padding-left: 0; box-shadow: none; }
.rr-bests h2 { margin: 0; font-size: 13px; font-weight: 600; }
.rr-bests h2 small { display: block; font-size: 12px; font-weight: 400; color: var(--color-muted); }
.rr-best-label { font-size: 12px; color: var(--color-muted); }
.rr-best-value { font-size: 20px; font-weight: 600; letter-spacing: -0.02em; font-variant-numeric: var(--font-numeric); white-space: nowrap; }
.rr-best-value small { margin-left: 3px; font-size: 12px; font-weight: 400; letter-spacing: 0; color: var(--color-muted); }
.rr-best-run { overflow: hidden; font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.rr-best-run a { color: var(--color-muted); text-decoration: none; }
.rr-best-run a:hover { color: var(--color-ink); text-decoration: underline; }
.rr-calibrate { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 16px 24px; }
.rr-calibrate h2 { margin: 0 0 4px; font-family: var(--font-serif); font-size: 22px; font-weight: 600; }
.rr-calibrate p { margin: 0; color: var(--color-muted); }
.rr-meter { display: grid; gap: 6px; min-width: 220px; font-size: 12px; color: var(--color-muted); }
.rr-meter-track { height: 4px; border-radius: 2px; background: ${WELL}; overflow: hidden; }
.rr-meter-track > span { display: block; height: 4px; border-radius: 2px; background: var(--color-olive); }

.rr-center { display: grid; place-items: center; align-content: center; min-height: calc(100vh - 2 * clamp(20px, 3.2vw, 40px)); }
.rr-auth-card { width: min(100%, 400px); padding: 36px 32px 28px; display: grid; justify-items: center; gap: 14px; text-align: center; }
.rr-auth-card h1 { margin: 2px 0 4px; font-size: 30px; }
.rr-auth-actions { display: grid; gap: 10px; width: 100%; }

.rr-dropzone { position: relative; display: grid; place-items: center; gap: 6px; min-height: 176px; padding: 28px; border: 1.5px dashed rgba(86, 99, 63, 0.32); border-radius: var(--radius-lg); background: var(--color-canvas); color: var(--color-olive); text-align: center; box-shadow: var(--shadow-well); transition: border-color 120ms ease, background-color 120ms ease; }
.rr-dropzone:hover, .rr-dropzone:focus-within { border-color: var(--color-olive); background: #F1EDE4; }
.rr-dropzone:focus-within { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-dropzone-title { font-size: 16px; font-weight: 600; color: var(--color-ink); }
.rr-dropzone input[type="file"] { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.rr-file-status { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; }
.rr-file-status::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }

.rr-code-input { width: 100%; min-height: 72px; padding: 10px 16px; border: 0; border-radius: var(--radius-lg); background: var(--color-paper); color: var(--color-deep-olive); font-family: var(--font-sans); font-size: 36px; font-weight: 600; letter-spacing: 0.28em; text-indent: 0.28em; text-align: center; text-transform: uppercase; font-variant-numeric: var(--font-numeric); box-shadow: var(--shadow-control); }
.rr-code-input:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--color-olive), ${FOCUS_HALO}; }
.rr-code-input::placeholder { color: var(--color-muted); }
.rr-code-input[aria-invalid="true"] { box-shadow: 0 0 0 1px var(--color-deep-heather), 0 0 0 3px rgba(125, 68, 112, 0.16); }

.rr-tabs { display: inline-flex; flex-wrap: wrap; gap: 2px; padding: 3px; border-radius: 10px; background: ${WELL}; box-shadow: inset 0 0 0 1px ${HAIRLINE}; }
.rr-tab { min-height: 32px; padding: 6px 14px; border: 0; border-radius: 8px; background: transparent; color: var(--color-muted); font-size: 13px; font-weight: 500; white-space: nowrap; transition: background-color 120ms ease, color 120ms ease; }
.rr-tab:hover { color: var(--color-ink); }
.rr-tab[aria-selected="true"], .rr-tab[aria-pressed="true"] { background: var(--color-surface); color: var(--color-ink); box-shadow: var(--shadow-control); }
.rr-grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; align-items: start; }
.rr-builder { grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr); }
.rr-stack { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-content: start; min-width: 0; }
.rr-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px 14px; align-items: end; }
.rr-form .rr-input, .rr-form .rr-select { width: 100%; min-width: 0; }
.rr-form-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; grid-column: 1 / -1; }
.rr-form-actions .rr-alert, .rr-form-actions .rr-status { margin: 0; font-size: 13px; }
.rr-button-danger { background: var(--color-deep-heather); }
.rr-button-danger:hover:not(:disabled) { background: #6A3A5F; }
.rr-button-sm { min-height: 32px; padding: 5px 12px; font-size: 13px; }
.rr-stat-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 16px; margin: 0; font-size: 12.5px; color: var(--color-muted); }
.rr-stat-line b { font-weight: 600; color: var(--color-ink); font-variant-numeric: var(--font-numeric); }
.rr-stat-line dt { display: inline; }
.rr-stat-line dd { display: inline; margin: 0 0 0 4px; font-weight: 600; color: var(--color-ink); font-variant-numeric: var(--font-numeric); }
.rr-stat-line > div { white-space: nowrap; }

.rr-breakdown { display: grid; gap: 6px; min-width: 0; }
.rr-breakdown-title { font-size: 12px; font-weight: 500; color: var(--color-muted); }
.rr-breakdown-bar { display: flex; height: 8px; overflow: hidden; border-radius: 4px; background: ${WELL}; gap: 1px; }
.rr-breakdown-bar > span { display: block; height: 8px; min-width: 2px; }
.rr-breakdown .rr-legend { gap: 4px 12px; font-size: 11.5px; }
.rr-breakdown .rr-swatch { width: 8px; height: 8px; border-radius: 2px; }

.rr-route-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr)); gap: 16px; }
.rr-route-card { display: grid; grid-template-columns: 88px minmax(0, 1fr); gap: 14px 16px; align-content: start; }
.rr-route-thumb { display: grid; place-items: center; width: 88px; height: 88px; border-radius: var(--radius-lg); background: var(--color-paper); box-shadow: var(--shadow-well); color: var(--color-olive); }
.rr-route-thumb svg { display: block; }
.rr-route-card h3 { margin: 0 0 6px; font-size: 15px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rr-route-card .rr-breakdowns { grid-column: 1 / -1; display: grid; gap: 10px; }
.rr-route-card .rr-card-actions { grid-column: 1 / -1; display: flex; justify-content: flex-end; gap: 8px; }
.rr-shape { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 5px; background: ${OLIVE_TINT}; color: var(--color-deep-olive); font-size: 11.5px; font-weight: 600; white-space: nowrap; }

.rr-eff-bar { display: inline-block; width: 64px; height: 4px; border-radius: 2px; background: ${WELL}; overflow: hidden; vertical-align: middle; }
.rr-eff-bar > span { display: block; height: 4px; border-radius: 2px; background: var(--color-olive); }
.rr-cell-bar { display: inline-flex; align-items: center; justify-content: flex-end; gap: 8px; }

.rr-workout-list { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.rr-workout-list button { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 12px; width: 100%; padding: 10px 12px; border: 0; border-radius: 10px; background: transparent; color: var(--color-ink); text-align: left; }
.rr-workout-list button:hover { background: ${HOVER}; }
.rr-workout-list button[aria-pressed="true"] { background: ${OLIVE_TINT}; box-shadow: inset 0 0 0 1px rgba(86, 99, 63, 0.12); }
.rr-workout-list b { font-weight: 600; font-size: 14px; }
.rr-workout-list small { grid-column: 1 / -1; color: var(--color-muted); font-size: 12px; }
.rr-strip-wrap { overflow-x: auto; padding-bottom: 2px; }
.rr-strip-wrap svg { display: block; width: 100%; min-width: 520px; height: auto; }
.rr-wprime svg { display: block; width: 100%; height: auto; }
.rr-verdict { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; }
.rr-verdict[data-ok="true"] { color: var(--color-deep-olive); }
.rr-verdict[data-ok="false"] { color: var(--color-deep-heather); }
.rr-stepper { display: inline-flex; align-items: center; gap: 6px; }
.rr-stepper .rr-input { width: 76px; min-height: 36px; text-align: right; }

.rr-goal { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr); gap: 18px 32px; align-items: center; }
.rr-goal h2 { margin: 0 0 4px; font-family: var(--font-serif); font-size: 24px; font-weight: 600; }
.rr-prediction { display: grid; gap: 6px; min-width: 0; }
.rr-prediction svg { display: block; width: 100%; height: auto; }
.rr-range-scale { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--color-muted); font-variant-numeric: var(--font-numeric); }
.rr-season { display: grid; grid-template-columns: repeat(12, minmax(42px, 1fr)); min-width: 540px; gap: 3px; align-items: end; }
.rr-season-week { display: grid; gap: 5px; justify-items: center; min-width: 0; font-size: 11px; color: var(--color-muted); }
.rr-season-week > span:first-child { display: block; width: 100%; border-radius: 3px 3px 1px 1px; }
.rr-season-week[data-phase="base"] > span:first-child { background: var(--color-wheat); }
.rr-season-week[data-phase="build"] > span:first-child { background: var(--color-olive); }
.rr-season-week[data-phase="peak"] > span:first-child { background: var(--color-deep-olive); }
.rr-season-week[data-phase="taper"] > span:first-child { background: var(--color-heather); }
.rr-season-week[data-phase="race"] > span:first-child { background: var(--color-deep-heather); }
.rr-season-week[data-changed="true"] > span:first-child { box-shadow: 0 0 0 1.5px var(--color-surface), 0 0 0 3px var(--color-ochre); }
.rr-season-week[aria-current="true"] { color: var(--color-ink); font-weight: 600; }
.rr-week-tag { display: inline-flex; align-items: center; padding: 1px 4px; border-radius: 4px; font-size: 9.5px; font-weight: 600; line-height: 1.2; white-space: nowrap; }
.rr-week-tag[data-tag="deload"] { background: rgba(212, 168, 87, 0.24); color: #5F4818; }
.rr-week-tag[data-tag="b-race"] { background: rgba(201, 169, 192, 0.32); color: var(--color-deep-heather); }
.rr-delta { font-weight: 600; font-variant-numeric: var(--font-numeric); }
.rr-delta[data-tone="down"] { color: var(--color-deep-heather); }
.rr-delta[data-tone="up"] { color: var(--color-deep-olive); }
.rr-fuel { display: inline-flex; align-items: center; gap: 5px; color: #6B511F; font-size: 12px; font-weight: 500; }
.rr-fuel::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--color-wheat); }

.rr-settings { display: grid; gap: 0; }
.rr-setting { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px 16px; padding: 12px 0; border-bottom: 1px solid ${HAIRLINE_SOFT}; }
.rr-setting:last-child { border-bottom: 0; padding-bottom: 0; }
.rr-setting:first-child { padding-top: 0; }
.rr-setting-name { font-size: 13.5px; font-weight: 500; }
.rr-shoes { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; }
.rr-shoe { display: grid; grid-template-columns: 56px minmax(0, 1fr) auto; align-items: center; gap: 6px 14px; padding: 12px 0; border-bottom: 1px solid ${HAIRLINE_SOFT}; }
.rr-shoe:last-child { border-bottom: 0; }
.rr-shoe-glyph { display: block; }
.rr-shoe-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; min-width: 0; }
.rr-shoe-name { margin: 0; font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rr-shoe[data-retired="true"] .rr-shoe-name { color: var(--color-muted); }
.rr-shoe .rr-meter { min-width: 0; margin-top: 6px; }
.rr-meter-track > span[data-tone="over"] { background: var(--color-deep-heather); }
.rr-meter-track > span[data-tone="near"] { background: var(--color-ochre); }
.rr-code { margin: 0; padding: 12px 14px; overflow-x: auto; border-radius: var(--radius-lg); background: var(--color-paper); box-shadow: var(--shadow-well); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.55; color: var(--color-ink); white-space: pre; }
.rr-link-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding: 10px 0; border-bottom: 1px solid ${HAIRLINE_SOFT}; }
.rr-link-row:first-child { padding-top: 0; }
.rr-link-row a { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; }

.rr-run-controls { display: grid; gap: 14px; }
.rr-confirm { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 12px 14px; border-radius: var(--radius-lg); background: rgba(201, 169, 192, 0.18); font-size: 13px; }
.rr-confirm b { font-weight: 600; color: var(--color-deep-heather); }
.rr-textarea { min-height: 76px; resize: vertical; }

.rr-range-controls { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; align-items: end; gap: 10px 18px; margin-top: 14px; padding-top: 14px; border-top: 1px solid ${HAIRLINE_SOFT}; }
.rr-range-field { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 10px; font-size: 13px; font-weight: 500; color: var(--color-muted); }
.rr-range { width: 100%; min-width: 0; height: 24px; margin: 0; accent-color: var(--color-deep-heather); }
.rr-range:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-range-value { min-width: 4.5em; color: var(--color-ink); font-weight: 600; text-align: right; font-variant-numeric: var(--font-numeric); }
.rr-selection { position: sticky; top: 36px; z-index: 4; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 10px 20px; padding: 12px 18px; box-shadow: var(--shadow-raised), inset 3px 0 0 var(--color-deep-heather); }
.rr-inspector-slot { display: contents; }
.rr-selection[data-sheet="open"] { position: relative; top: auto; }
.rr-selection-note { grid-column: 1 / -1; margin: 0; font-size: 12.5px; }
.rr-selection-span { margin: 0; font-size: 13px; white-space: nowrap; }
.rr-selection-span b { font-weight: 600; font-variant-numeric: var(--font-numeric); }
.rr-selection-cells { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 8px 16px; margin: 0; }
.rr-selection-cell { display: grid; gap: 1px; min-width: 0; }
.rr-selection-cell dt { font-size: 11.5px; color: var(--color-muted); }
.rr-selection-cell dd { margin: 0; font-size: 15px; font-weight: 600; white-space: nowrap; font-variant-numeric: var(--font-numeric); }
.rr-selection-cell dd small { font-size: 11px; font-weight: 400; color: var(--color-muted); }
.rr-trim-confirm { grid-column: 1 / -1; }
.rr-trim-confirm p { margin: 0; }
.rr-trim-diff b { font-variant-numeric: var(--font-numeric); }
.rr-trim-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.rr-trim-badge { display: inline-flex; align-items: center; min-height: 24px; padding: 0 9px; border-radius: 6px; background: rgba(201, 169, 192, 0.18); color: var(--color-deep-heather); font-size: 12.5px; font-weight: 600; font-variant-numeric: var(--font-numeric); }
.rr-plan-status { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; min-height: 32px; }
.rr-plan-status p { display: inline-flex; align-items: center; gap: 6px; margin: 0; font-size: 13px; }
.rr-plan-changes { display: grid; margin: 0; padding: 0; list-style: none; }
.rr-plan-changes li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding: 8px 0; border-top: 1px solid ${HAIRLINE_SOFT}; font-size: 13.5px; }
.rr-account { display: grid; gap: 18px; }
.rr-account .rr-card-head { margin: 0; }
.rr-account-part { display: grid; gap: 10px; min-width: 0; }
.rr-account-title { margin: 0; font-size: 13.5px; font-weight: 600; }
.rr-sessions { display: grid; margin: 0; padding: 0; list-style: none; }
.rr-session { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding: 10px 0; border-bottom: 1px solid ${HAIRLINE_SOFT}; }
.rr-session:first-child { padding-top: 0; }
.rr-session-main { display: grid; gap: 4px; min-width: 0; }
.rr-session-name { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; overflow-wrap: anywhere; }
.rr-session-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; font-size: 12.5px; }
.rr-type[data-type="scope"] { background: ${WELL}; color: var(--color-ink); }
.rr-type[data-type="current"] { background: var(--color-deep-olive); color: var(--color-paper); }
.rr-account-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
.rr-account-row p { margin: 0; }
.rr-deletion-counts { margin: 0; font-size: 13.5px; font-variant-numeric: var(--font-numeric); }
.rr-deletion-date { font-weight: 600; color: var(--color-deep-heather); }
.rr-sheet .rr-form { margin: 0; }
.rr-records { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 14px 0; }
.rr-records > * { display: grid; align-content: start; gap: 2px; padding: 2px 16px; box-shadow: inset 1px 0 0 ${HAIRLINE}; min-width: 0; }
.rr-records > :first-child { padding-left: 0; box-shadow: none; }
.rr-best-meta { font-size: 12px; color: var(--color-muted); font-variant-numeric: var(--font-numeric); }
.rr-best-meta-item { white-space: nowrap; }
.rr-consent { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px 24px; box-shadow: var(--shadow-card), inset 3px 0 0 var(--color-olive); }
.rr-consent h2 { margin: 0 0 4px; font-family: var(--font-serif); font-size: 20px; font-weight: 600; }
.rr-consent h2 .rr-muted { font-family: var(--font-sans); font-size: 15px; font-weight: 500; }
.rr-consent p { margin: 0; font-size: 13px; }
.rr-zone-editor { display: grid; gap: 12px; margin-top: 16px; padding-top: 14px; border-top: 1px solid ${HAIRLINE_SOFT}; }
.rr-zone-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
.rr-zone-head h3 { margin: 0; font-size: 13.5px; font-weight: 600; }
.rr-zone-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px 14px; }
.rr-zone-field { display: grid; gap: 4px; font-size: 13px; font-weight: 500; color: var(--color-muted); }
.rr-zone-input { display: flex; align-items: center; gap: 6px; }
.rr-zone-input .rr-input { width: 100%; min-width: 0; }
.rr-zone-input .rr-input[aria-invalid="true"] { box-shadow: 0 0 0 1.5px var(--color-deep-heather); }
.rr-zone-unit { color: var(--color-ink); white-space: nowrap; }
.rr-zone-other, .rr-zone-problem { font-size: 12px; font-weight: 400; }
.rr-zone-problem { font-weight: 500; }
.rr-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.rr-chip { min-height: 32px; padding: 5px 12px; border: 0; border-radius: 999px; background: var(--color-surface); color: var(--color-ink); font-size: 13px; font-weight: 500; box-shadow: var(--shadow-control); }
.rr-chip[aria-pressed="true"] { background: var(--color-deep-olive); color: var(--color-paper); box-shadow: ${BUTTON_EDGE}; }
.rr-units-sample p { font-size: 14px; font-weight: 600; font-variant-numeric: var(--font-numeric); }

@media (max-width: 1320px) {
  .rr-runs-grid { grid-template-columns: ${RUN_COLUMNS_MID}; }
  .rr-runs-grid > [data-col="signature"] { display: none; }
}

@media (max-width: 1120px) {
  .rr-runs-grid { grid-template-columns: ${RUN_COLUMNS_SMALL}; }
  .rr-runs-grid > [data-col="family"], .rr-runs-grid > [data-col="pace"] { display: none; }
  .rr-kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 16px; }
  .rr-kpis > :nth-child(4) { padding-left: 0; box-shadow: none; }
  .rr-bests { grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 14px; }
  .rr-bests > :first-child { grid-column: 1 / -1; }
  .rr-bests > :nth-child(2), .rr-bests > :nth-child(5) { padding-left: 0; box-shadow: none; }
  .rr-route { grid-template-columns: minmax(0, 1fr); }
  .rr-steps3 { grid-template-columns: minmax(0, 1fr); max-width: 560px; }
  .rr-empty { grid-template-columns: minmax(0, 1fr); }
  .rr-grid2, .rr-builder, .rr-goal { grid-template-columns: minmax(0, 1fr); }
  .rr-selection { grid-template-columns: minmax(0, 1fr) auto; }
  .rr-selection-cells { grid-column: 1 / -1; grid-row: 2; grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

@media (max-width: ${NARROW_BREAKPOINT}px) {
  .rr-shell { display: block; }
  .rr-rail { position: sticky; top: 0; z-index: 10; height: auto; flex-direction: row; align-items: center; gap: 6px; padding: 8px 10px; box-shadow: inset 0 -1px 0 ${HAIRLINE}; background: rgba(245, 242, 235, 0.94); backdrop-filter: blur(8px); }
  .rr-nav { flex: 1 1 auto; min-width: 0; }
  .rr-nav ul { display: flex; justify-content: center; gap: 4px; }
  .rr-brand, .rr-nav a, .rr-rail-action { width: 44px; height: 40px; }
  .rr-nav a[aria-current="page"]::before { left: 12px; right: 12px; top: auto; bottom: -8px; width: auto; height: 2px; border-radius: 2px 2px 0 0; }
  .rr-rail-tip { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; opacity: 1; transform: none; box-shadow: none; }
  .rr-rail-foot { margin: 0; padding: 0; box-shadow: none; }
  .rr-rail-alert { left: auto; right: 0; top: calc(100% + 8px); bottom: auto; }
  .rr-ribbon { position: static; }
  .rr-ribbon-cell { padding: 0 12px; }
  .rr-page-title { font-size: 28px; }
  .rr-runs-head { display: none; }
  .rr-runs-grid { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "run load" "date result" "stats stats"; column-gap: 12px; row-gap: 6px; }
  .rr-run-row { padding: 12px 16px; }
  .rr-runs-grid > [data-col="date"] { grid-area: date; display: flex; align-items: baseline; gap: 6px; }
  .rr-cell-date b { display: inline; font-weight: 500; color: var(--color-muted); font-size: 12px; }
  .rr-runs-grid > [data-col="run"] { grid-area: run; }
  .rr-runs-grid > [data-col="load"] { grid-area: load; }
  .rr-runs-grid > [data-col="result"] { grid-area: result; justify-content: flex-end; }
  .rr-cell-result .rr-none { display: none; }
  .rr-runs-grid > [data-col="km"], .rr-runs-grid > [data-col="time"], .rr-runs-grid > [data-col="power"], .rr-runs-grid > [data-col="hr"] { display: none; }
  .rr-run-stats { grid-area: stats; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; margin-top: 2px; }
  .rr-run-stats > span { display: grid; gap: 1px; font-size: 14px; font-weight: 600; font-variant-numeric: var(--font-numeric); white-space: nowrap; }
  .rr-run-stats > span small { font-size: 11px; font-weight: 400; color: var(--color-muted); }
  .rr-route-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rr-calibrate { grid-template-columns: minmax(0, 1fr); }
  .rr-meter { min-width: 0; }
  .rr-selection { top: 56px; }
  .rr-range-controls { grid-template-columns: minmax(0, 1fr); }
  .rr-consent { grid-template-columns: minmax(0, 1fr); }
}

@media (min-width: ${NARROW_BREAKPOINT + 1}px) {
  .rr-run-stats { display: none; }
}

@media (max-width: 640px) {
  .rr-selection { position: static; top: auto; grid-template-columns: minmax(0, 1fr); }
  .rr-selection-cells { grid-row: auto; }
  .rr-selection-actions { grid-column: 1 / -1; }
  .rr-selection-actions > .rr-button { flex: 1 1 auto; }
}

@media (max-width: 560px) {
  .rr-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rr-kpis > :nth-child(4) { padding-left: 16px; box-shadow: inset 1px 0 0 ${HAIRLINE}; }
  .rr-kpis > :nth-child(odd) { padding-left: 0; box-shadow: none; }
  .rr-review-signature { justify-items: start; }
  .rr-bests { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rr-bests > * { padding-left: 12px; }
  .rr-bests > :nth-child(2), .rr-bests > :nth-child(5) { padding-left: 12px; box-shadow: inset 1px 0 0 ${HAIRLINE}; }
  .rr-bests > :nth-child(even) { padding-left: 0; box-shadow: none; }
  .rr-empty { padding: 22px 20px; }
  .rr-step-card { padding: 20px; }
  .rr-toggle, .rr-select { flex: 1 1 auto; }
  .rr-route-map [data-km-label] { display: none; }
  .rr-route-card { grid-template-columns: 64px minmax(0, 1fr); }
  .rr-route-thumb { width: 64px; height: 64px; }
  .rr-season { gap: 2px; }
  .rr-setting { grid-template-columns: minmax(0, 1fr); }
  .rr-shoe { grid-template-columns: 44px minmax(0, 1fr); }
  .rr-shoe > .rr-shoe-action { grid-column: 2; justify-self: start; }
  .rr-selection { padding: 10px 14px; }
  .rr-selection-cells { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rr-records { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rr-records > * { padding: 2px 12px; }
  .rr-records > :nth-child(odd) { padding-left: 0; box-shadow: none; }
  .rr-tabs { display: flex; }
  .rr-tab { flex: 1 1 auto; padding: 6px 8px; }
  .rr-ribbon-cell[data-cell="form"], .rr-ribbon-cell[data-cell="runs"] { display: none; }
}

@media (max-width: 400px) {
  .rr-rail { gap: 2px; padding: 6px; }
  .rr-nav ul { gap: 2px; }
  .rr-brand, .rr-nav a, .rr-rail-action { width: 40px; height: 40px; flex: none; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; animation: none !important; }
}
`;

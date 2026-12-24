/**
 * The Reed Rhythm base stylesheet of the web pages. It follows the Paper
 * design file, which is the source of the web look: white cards with a thin
 * edge and soft shadows on the `ground` colour, a 56 px white icon rail, a
 * 36 px telemetry ribbon with uppercase micro labels, Source Serif 4 for the
 * titles of pages, and Figtree with tabular figures for the rest.
 *
 * It reads the colours, fonts, radii and shadows from the custom properties
 * that `cssText` of `@leveret/tokens/render` writes, so a page must include
 * both. The classes hold what inline styles cannot: hover and focus states,
 * the narrow-screen layout, and reduced motion.
 */

import { CONTROL_EDGE } from "@leveret/tokens/tokens";
import { prepareStyle } from "./prepareStyle.ts";

/** The width of the icon rail on a wide screen, in pixels. */
export const RAIL_WIDTH = 56;

/**
 * The height that the browser keeps free at the top when it scrolls to the
 * focus, in pixels. The sticky bar there is the ribbon, or the rail on a
 * narrow screen, and the focus ring needs space below it.
 */
const STICKY_TOP = 48;
const STICKY_TOP_NARROW = 68;

/** The size of one item of the icon rail, in pixels. */
const RAIL_ITEM = 36;

/** Below this viewport width the rail becomes a bar above the page, in pixels. */
export const NARROW_BREAKPOINT = 860;

/** The olive tint behind a chosen item in a list of the prepare page. */
const OLIVE_TINT = "rgba(86, 99, 63, 0.09)";

/** The faint inset edge of an empty load pip, as in the Paper run row. */
const TRACK_EDGE = "rgba(31, 29, 26, 0.08)";

/** The tint of a selected or hovered row of a card, from the selected run row of the Paper design. */
const ROW_TINT = "#F7F5F0";

/**
 * The column template of the runs list, shared by its head and its rows:
 * the column widths of the run row of the Paper design.
 */
const RUN_COLUMNS =
  "[date] 96px [run] minmax(0, 1fr) [family] 100px [signature] 196px [km] 72px [time] 78px [pace] 80px [power] 92px [hr] 72px [result] 156px [load] 92px";

/** The column template of the runs list without the signature, on a mid-size screen. */
const RUN_COLUMNS_MID =
  "[date] 96px [run] minmax(0, 1fr) [family] 100px [km] 72px [time] 78px [pace] 80px [power] 92px [hr] 72px [result] 156px [load] 92px";

/** The column template of the runs list on a small laptop screen. */
const RUN_COLUMNS_SMALL =
  "[date] 88px [run] minmax(0, 1fr) [km] 64px [time] 72px [power] 88px [hr] 64px [result] 156px [load] 84px";

/**
 * The runs list with a card per run in place of table columns. A narrow
 * screen uses these rules, and so does a wider screen with a large text size.
 */
const RUN_CARDS = `
  .rr-runs-head { display: none; }
  .rr-runs-grid { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "run load" "date result" "stats stats"; column-gap: 12px; row-gap: 6px; }
  .rr-run-row { padding: 12px 16px; }
  .rr-runs-grid > [data-col="date"] { grid-area: date; display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 6px; }
  .rr-cell-date b { display: inline; white-space: normal; font-weight: 500; color: var(--color-muted); font-size: 12px; }
  .rr-runs-grid > [data-col="run"] { grid-area: run; }
  .rr-runs-grid > [data-col="load"] { grid-area: load; }
  .rr-runs-grid > [data-col="result"] { grid-area: result; justify-content: flex-end; }
  .rr-cell-result .rr-none { display: none; }
  .rr-runs-grid > :is([data-col="family"], [data-col="signature"], [data-col="pace"]), .rr-runs-grid > [data-col="distance"], .rr-runs-grid > [data-col="time"], .rr-runs-grid > [data-col="power"], .rr-runs-grid > [data-col="hr"] { display: none; }
  .rr-run-stats { grid-area: stats; display: grid; grid-template-columns: repeat(auto-fit, minmax(3.9em, 1fr)); gap: 8px; margin-top: 2px; }
  .rr-run-stats > span { display: grid; gap: 1px; font-size: 14px; font-weight: 600; font-variant-numeric: var(--font-numeric); white-space: nowrap; }
  .rr-run-stats > span small { font-size: 11px; font-weight: 400; color: var(--color-muted); }
  .rr-week-head { display: flex; }
  .rr-week-head > .rr-week-sum { display: grid; flex: 1 1 100%; grid-template-columns: repeat(auto-fit, minmax(6em, 1fr)); }
  .rr-week-sum > [data-col] { grid-column: auto; grid-row: auto; justify-self: auto; padding-right: 0; }
  .rr-week-unit { position: static; width: auto; height: auto; margin: 0; overflow: visible; clip-path: none; }
`;

/** The focus ring of an input: the control edge in olive. */
const FOCUS_RING = "0 0 0 2px var(--color-olive), 0 1px 2px #1F1D1A1A";

/** The chevron of a select, in the label colour, from the select of the Paper design. */
const CHEVRON =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='M3 4.5l3 3 3-3' fill='none' stroke='%237A7165' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")";

/** The base rules and the component classes of Reed Rhythm. */
export const reedRhythmStyle = `
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; scroll-padding-top: ${STICKY_TOP}px; }
html, body { margin: 0; background: var(--color-ground); color: var(--color-ink); }
body { font-family: var(--font-sans); font-size: 13px; font-weight: 400; line-height: 16px; font-variant-numeric: var(--font-numeric); -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; text-rendering: optimizeLegibility; }
h1 { font-family: var(--font-serif); font-weight: 600; letter-spacing: var(--tracking-tight); line-height: 1.1; color: var(--color-ink); font-optical-sizing: auto; }
h2, h3 { font-family: var(--font-sans); font-weight: 600; line-height: 1.25; color: var(--color-ink); }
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
.rr-skip { position: absolute; top: 8px; left: 8px; z-index: 20; padding: 10px 14px; border-radius: 8px; background: var(--color-surface); color: var(--color-ink); font-weight: 500; box-shadow: 0 0 0 1px var(--color-border); transform: translateY(-200%); }
.rr-skip:focus { transform: none; }
.rr-main:focus-visible { outline-offset: -2px; }
.rr-micro { color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 1.2; text-transform: uppercase; }

.rr-shell { display: grid; grid-template-columns: ${RAIL_WIDTH}px minmax(0, 1fr); min-height: 100vh; background: var(--color-ground); }
.rr-rail { position: sticky; top: 0; z-index: 10; height: 100vh; display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 14px 0 16px; background: var(--color-surface); border-right: 1px solid var(--color-border); }
.rr-brand, .rr-nav a, .rr-rail-action { position: relative; display: grid; place-items: center; width: ${RAIL_ITEM}px; height: ${RAIL_ITEM}px; padding: 0; border: 0; border-radius: 9px; background: transparent; color: var(--color-label); text-decoration: none; transition: background-color 120ms ease, color 120ms ease; }
.rr-brand { margin-bottom: 12px; }
.rr-nav a:hover, .rr-rail-action:hover { background: var(--color-rail-active); text-decoration: none; }
.rr-nav ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.rr-nav a[aria-current="page"], .rr-rail-action[aria-current="page"] { background: var(--color-rail-active); color: var(--color-ink); }
.rr-rail-tip { position: absolute; left: calc(100% + 10px); top: 50%; z-index: 20; padding: 4px 8px; border-radius: 6px; background: var(--color-ink); color: var(--color-paper); font-size: 12px; font-weight: 500; line-height: 16px; letter-spacing: 0; white-space: nowrap; pointer-events: none; opacity: 0; transform: translate(-4px, -50%); transition: opacity 120ms ease, transform 120ms ease; }
.rr-brand:hover .rr-rail-tip, .rr-brand:focus-visible .rr-rail-tip, .rr-nav a:hover .rr-rail-tip, .rr-nav a:focus-visible .rr-rail-tip, .rr-rail-action:hover .rr-rail-tip, .rr-rail-action:focus-visible .rr-rail-tip { opacity: 1; transform: translate(0, -50%); }
.rr-rail-foot { display: grid; justify-items: center; gap: 6px; margin-top: auto; }
.rr-rail-alert { position: absolute; left: calc(100% + 10px); bottom: 0; width: 220px; margin: 0; padding: 8px 10px; border-radius: var(--radius-md); background: var(--color-surface); box-shadow: var(--shadow-card); font-size: 12px; color: var(--color-deep-heather); }
.rr-rail-alert.rr-rail-busy { width: max-content; color: var(--color-muted); animation: rr-late 120ms ease 400ms backwards; }
.rr-rail-action:has(+ .rr-rail-alert) .rr-rail-tip { opacity: 0; }

/* A page that takes no input is dim, and none of its dialogs shows: an open modal would still take input. A short wait shows nothing of it. */
[inert] :is(.rr-brand, .rr-nav, .rr-main) { opacity: 0.5; transition: opacity 120ms ease 400ms; }
[inert] dialog { display: none; }
@keyframes rr-late { from { opacity: 0; } }

.rr-ribbon { position: sticky; top: 0; z-index: 5; display: flex; align-items: stretch; height: 36px; background: var(--color-surface); border-bottom: 1px solid var(--color-border); overflow-x: auto; scrollbar-width: none; white-space: nowrap; }
.rr-ribbon::-webkit-scrollbar { display: none; }
.rr-ribbon dl { display: flex; align-items: stretch; flex: 0 0 auto; margin: 0; }
.rr-ribbon-cell { display: flex; align-items: center; flex: 0 0 auto; gap: 7px; padding: 0 16px; border-right: 1px solid var(--color-hairline); font-size: var(--text-micro); letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-ribbon-cell dt { display: inline-flex; align-items: center; gap: 7px; color: var(--color-label); font-weight: 500; }
.rr-ribbon-cell dd { margin: 0; color: var(--color-ink); font-weight: 600; font-variant-numeric: var(--font-numeric); }
.rr-ribbon .rr-ribbon-end { margin-left: auto; }
.rr-ribbon-end .rr-ribbon-cell { border-right: 0; border-left: 1px solid var(--color-hairline); }
.rr-live { align-self: center; width: 6px; height: 6px; flex: none; border-radius: 50%; background: var(--color-olive); box-shadow: 0 0 0 3px #56633F29; }
.rr-live[data-state="waiting"] { background: var(--color-ochre); box-shadow: 0 0 0 3px #B08A3E29; }
.rr-live[data-state="offline"] { background: var(--color-deep-heather); box-shadow: 0 0 0 3px #7D447029; }
.rr-main { min-width: 0; }
.rr-page { padding: 20px 28px 40px; max-width: 1384px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; align-content: start; }
.rr-page-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px var(--spacing-md); margin: 0 0 4px; }
.rr-page-title { margin: 0; font-size: 30px; line-height: 32px; letter-spacing: var(--tracking-tight); }
.rr-page-count { color: var(--color-muted); font-size: 13px; }
.rr-muted { color: var(--color-muted); }
.rr-unreadable { margin: 0; color: var(--color-deep-heather); font-size: 13px; font-weight: 500; line-height: 18px; overflow-wrap: anywhere; }

.rr-crumbs { display: flex; align-items: center; gap: 6px; min-height: 24px; font-size: 13px; color: var(--color-muted); }
.rr-crumbs a { color: var(--color-muted); text-decoration: none; }
.rr-crumbs a:hover { color: var(--color-ink); text-decoration: underline; }
.rr-crumbs [aria-current="page"] { color: var(--color-ink); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.rr-card { position: relative; background: var(--color-surface); border-radius: var(--radius-lg); box-shadow: var(--shadow-card); }
.rr-card-pad { padding: 20px 24px 22px; }
.rr-card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin: 0 0 16px; }
.rr-card-title { margin: 0; color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-card-title small { margin-left: 6px; font-size: var(--text-micro); font-weight: 500; color: var(--color-muted); }
.rr-chip-status { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px 3px 8px; border-radius: var(--radius-full); background: var(--color-well); color: var(--color-muted); font-size: 11px; font-weight: 600; line-height: 14px; white-space: nowrap; }
.rr-chip-status::before { content: ""; width: 5px; height: 5px; border-radius: 50%; background: var(--color-tick); }

.rr-badge { display: inline-flex; align-items: center; height: 18px; padding: 0 7px; border-radius: var(--radius-sm); font-size: 9.5px; font-weight: 600; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; white-space: nowrap; }
.rr-button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; padding: 0 14px; border: 0; border-radius: var(--radius-md); background: var(--color-deep-olive); color: var(--color-paper); font-size: 13px; font-weight: 600; line-height: 16px; white-space: nowrap; text-decoration: none; box-shadow: var(--shadow-button); transition: background-color 120ms ease; }
.rr-button:hover:not(:disabled) { background: var(--color-olive); text-decoration: none; }
.rr-button svg { width: 14px; height: 14px; }
.rr-file-button { position: relative; overflow: hidden; }
.rr-file-button input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.rr-file-button:focus-within { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-button-quiet { background: var(--color-surface); color: var(--color-ink); font-weight: 500; box-shadow: 0 0 0 1px #1F1D1A1A, 0 1px 2px #1F1D1A12; }
.rr-button-quiet:hover:not(:disabled) { background: ${ROW_TINT}; }
.rr-field { display: grid; gap: 6px; font-size: 13px; font-weight: 500; color: var(--color-muted); }
.rr-input { min-height: 34px; padding: 0 12px; border: 0; border-radius: var(--radius-md); background: var(--color-surface); color: var(--color-ink); font-size: 13px; font-weight: 500; line-height: 16px; box-shadow: var(--shadow-field); transition: box-shadow 120ms ease; }
.rr-input::placeholder { color: var(--color-label); opacity: 1; }
.rr-input:focus-visible { outline: none; box-shadow: ${FOCUS_RING}; }
.rr-input[aria-invalid="true"] { box-shadow: 0 0 0 1.5px var(--color-deep-heather); }
.rr-input[aria-invalid="true"]:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; }
textarea.rr-input { padding: 8px 12px; }
.rr-alert { color: var(--color-deep-heather); font-weight: 500; }
.rr-status { color: var(--color-deep-olive); font-weight: 500; }

.rr-table :where(thead) th { padding: 0 10px 8px; border-bottom: 1px solid var(--color-hairline); color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-align: left; text-transform: uppercase; white-space: nowrap; }
/* The :where() selector adds no specificity, so a class or a later row rule still sets the weight and the height of a cell. */
.rr-table :where(tbody th) { text-align: left; font-weight: inherit; }
.rr-table td, .rr-table :where(tbody) th { height: 44px; padding: 6px 10px; border-bottom: 1px solid var(--color-hairline); vertical-align: middle; font-size: 13px; line-height: 16px; white-space: nowrap; }
.rr-table th:first-child, .rr-table td:first-child { padding-left: 0; }
.rr-table th:last-child, .rr-table td:last-child { padding-right: 0; }
.rr-table tbody tr:last-child > * { border-bottom: 0; }
.rr-table tbody tr { transition: background-color 120ms ease; }
.rr-table tbody tr:hover { background: ${ROW_TINT}; }
.rr-table .rr-num { text-align: right; white-space: nowrap; }
.rr-table .rr-strong { font-weight: 600; }
.rr-table a { color: var(--color-ink); font-weight: 600; text-decoration: none; }
.rr-table a:hover { color: var(--color-deep-olive); text-decoration: underline; }
.rr-table-wrap { overflow-x: auto; }
.rr-compare { width: 100%; border-collapse: collapse; }
.rr-compare :is(th, td) { padding: 6px 0 6px 14px; text-align: right; white-space: nowrap; }
.rr-compare :is(th, td):first-child { padding-left: 0; text-align: left; }
.rr-compare :is(th, td)[data-text="true"] { text-align: left; }
.rr-compare thead th { border-bottom: 1px solid var(--color-border); color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-compare tbody :is(th, td) { border-bottom: 1px solid var(--color-hairline); color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; font-variant-numeric: var(--font-numeric); }
.rr-compare tbody tr:last-child > * { border-bottom: 0; }
.rr-compare tbody th { color: var(--color-ink); font-weight: 600; }
.rr-compare tbody th small { margin-left: 7px; color: var(--color-muted); font-size: 12px; font-weight: 500; }
.rr-compare tbody td[data-strong="true"] { color: var(--color-ink); font-weight: 600; }
.rr-compare tr[data-tone="near"] td:last-child { color: #7A5E24; }
.rr-compare tr[data-tone="over"] td:last-child { color: var(--color-deep-heather); }
.rr-compare tr[data-tone="dropped"] > * { color: var(--color-label); }
.rr-compare tr[data-tone="dropped"] td[data-strong="true"] { color: var(--color-label); font-weight: 500; }

.rr-kpis { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); margin-top: 18px; }
.rr-kpis > * { padding: 2px 16px 0; border-left: 1px solid var(--color-hairline); }
.rr-kpis > :first-child { padding-left: 0; border-left: 0; }
.rr-kpi-label { display: inline-flex; align-items: center; gap: 6px; color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; white-space: nowrap; }
.rr-kpi-label svg { color: var(--color-label); }
.rr-kpi-value { font-family: var(--font-sans); font-weight: 600; letter-spacing: var(--tracking-tight); line-height: 1.1; color: var(--color-ink); }
.rr-kpi-unit { margin-left: 2px; font-family: var(--font-sans); font-size: 12px; font-weight: 500; letter-spacing: 0; color: var(--color-muted); }
.rr-kpi-detail { font-size: 12px; color: var(--color-muted); white-space: nowrap; }
.rr-kpi-detail b { font-weight: 600; color: var(--color-ink); }

.rr-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.rr-search { position: relative; display: flex; align-items: center; gap: 8px; flex: 1 1 260px; min-width: 0; height: 34px; padding: 0 12px; border-radius: var(--radius-md); background: var(--color-surface); box-shadow: var(--shadow-field); color: var(--color-label); }
.rr-search:focus-within { box-shadow: ${FOCUS_RING}; }
.rr-search input { flex: 1 1 auto; min-width: 0; height: 100%; padding: 0; border: 0; background: transparent; color: var(--color-ink); font-size: 13px; font-weight: 500; line-height: 16px; appearance: none; }
.rr-search input::placeholder { color: var(--color-label); opacity: 1; }
.rr-search input:focus-visible { outline: none; }
.rr-search input::-webkit-search-cancel-button { appearance: none; }
.rr-select { min-height: 34px; padding: 0 30px 0 12px; border: 0; border-radius: var(--radius-md); background: var(--color-surface) ${CHEVRON} no-repeat right 12px center; color: var(--color-ink); font-size: 13px; font-weight: 600; line-height: 16px; appearance: none; box-shadow: var(--shadow-field); }
.rr-select:focus-visible { outline: none; box-shadow: ${FOCUS_RING}; }
.rr-select-field { display: inline-flex; align-items: center; height: 34px; padding-left: 12px; border-radius: var(--radius-md); background: var(--color-surface); box-shadow: var(--shadow-field); color: var(--color-muted); font-size: 13px; font-weight: 500; line-height: 16px; white-space: nowrap; }
.rr-select-field:focus-within { box-shadow: ${FOCUS_RING}; }
.rr-select-field .rr-select { min-height: 32px; padding-left: 8px; background-color: transparent; box-shadow: none; field-sizing: content; }
.rr-select-field .rr-select:focus-visible { box-shadow: none; }
.rr-toggle { display: inline-flex; align-items: center; gap: 8px; height: 34px; padding: 0 12px; border-radius: var(--radius-md); background: var(--color-surface); color: var(--color-ink); font-size: 13px; font-weight: 500; line-height: 16px; white-space: nowrap; box-shadow: var(--shadow-control); cursor: pointer; }
.rr-toggle input { position: relative; flex: none; width: 26px; height: 16px; margin: 0; border-radius: var(--radius-full); background: var(--color-well); box-shadow: inset 0 0 0 1px ${CONTROL_EDGE}; appearance: none; cursor: pointer; transition: background-color 120ms ease; }
.rr-toggle input::after { content: ""; position: absolute; left: 2px; top: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--color-surface); box-shadow: var(--shadow-knob); transition: transform 120ms ease; }
.rr-toggle input:checked { background: var(--color-olive); box-shadow: none; }
.rr-toggle input:checked::after { transform: translateX(10px); }
.rr-toggle input:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; }

.rr-runs { display: grid; gap: 12px; }
.rr-runs-table { display: grid; container-type: inline-size; }
.rr-run-stats { display: none; }
.rr-runs-grid { display: grid; grid-template-columns: ${RUN_COLUMNS}; align-items: center; }
.rr-runs-head { height: 28px; align-items: end; padding: 0 20px 8px; color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-runs-head > span { white-space: nowrap; }
.rr-runs-head > [data-col="load"] { padding-right: 38px; }
.rr-week { display: grid; }
.rr-week-head { flex-wrap: wrap; justify-content: space-between; gap: 4px 0; padding: 18px 20px 10px; }
.rr-week:first-of-type .rr-week-head { padding-top: 6px; }
.rr-week-head h2 { display: flex; flex-wrap: wrap; align-items: center; gap: 0 12px; margin: 0; color: var(--color-ink); font-size: 11px; font-weight: 600; letter-spacing: var(--tracking-micro); line-height: 1.455; text-transform: uppercase; }
.rr-week-head h2 span { color: var(--color-muted); font-weight: 500; white-space: pre; }
.rr-week-head > h2 { grid-column: date / km; grid-row: 1; }
.rr-week-sum { display: contents; text-align: right; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 1.333; font-variant-numeric: var(--font-numeric); white-space: pre; }
.rr-week-sum > span { margin: 0; grid-row: 1; }
.rr-week-sum > [data-col="runs"] { grid-column: date / km; justify-self: end; }
.rr-week-sum > [data-col="distance"] { grid-column: km; }
.rr-week-sum > [data-col="time"] { grid-column: time; }
.rr-week-sum > [data-col="load"] { grid-column: load; padding-right: 38px; }
.rr-week-sum b { font-weight: 600; color: var(--color-ink); }
.rr-week-unit { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); }
.rr-week-card { list-style: none; margin: 0; padding: 0; overflow: hidden; }
.rr-run-row { position: relative; line-height: 1.231; min-height: 56px; padding: 0 20px; border-bottom: 1px solid var(--color-hairline); transition: background-color 120ms ease; }
.rr-run-row:last-child { border-bottom: 0; }
.rr-run-row:hover, .rr-run-row:focus-within { background: ${ROW_TINT}; }
.rr-run-row:focus-within::before { content: ""; position: absolute; left: 0; top: 10px; bottom: 10px; width: 2px; border-radius: 2px; background: var(--color-ink); }
.rr-cell { min-width: 0; font-size: 13px; line-height: 1.231; }
.rr-cell-num { text-align: right; font-variant-numeric: var(--font-numeric); white-space: nowrap; }
.rr-cell-date { display: grid; gap: 3px; }
.rr-cell-date b { display: block; font-size: 13px; font-weight: 600; line-height: 1.231; white-space: nowrap; }
.rr-cell-date time { color: var(--color-label); font-size: 11px; line-height: 1.182; }
.rr-run-row:hover .rr-cell-date time, .rr-run-row:focus-within .rr-cell-date time { color: var(--color-muted); }
.rr-cell[data-col="run"] { display: grid; gap: 3px; padding-right: 16px; }
.rr-run-title { display: flex; align-items: center; gap: 8px; min-width: 0; }
.rr-run-title .rr-badge { flex: none; }
.rr-run-name { margin: 0; overflow: hidden; font-size: 14px; font-weight: 600; line-height: 1.214; text-overflow: ellipsis; white-space: nowrap; }
.rr-run-name a { color: var(--color-ink); text-decoration: none; }
.rr-run-name a::after { content: ""; position: absolute; inset: 0; }
.rr-run-name a:hover { text-decoration: underline; }
.rr-run-name a:focus-visible { outline: none; }
.rr-run-detail { overflow: hidden; margin: 0; color: var(--color-muted); font-size: 11.5px; line-height: 14px; text-overflow: ellipsis; white-space: nowrap; }
.rr-cell-hr { display: grid; justify-items: end; gap: 5px; padding-top: 7px; }
.rr-cell-result { display: flex; justify-content: center; }
.rr-cell-load { display: flex; align-items: center; justify-content: flex-end; gap: 8px; color: var(--color-muted); font-variant-numeric: var(--font-numeric); }
.rr-none { color: var(--color-muted); }
.rr-label-sm { display: none; }

.rr-pips { display: inline-flex; gap: 2px; }
.rr-pip { width: 6px; height: 6px; border-radius: 1.5px; background: var(--color-well); box-shadow: inset 0 0 0 0.5px ${TRACK_EDGE}; }
.rr-pip[data-on="true"] { box-shadow: none; }
.rr-hr-bar { display: flex; width: 24px; height: 2px; border-radius: 1px; background: var(--color-well); overflow: hidden; }
.rr-hr-bar > span { display: block; height: 2px; border-radius: 1px; }
.rr-pill { display: inline-flex; align-items: center; gap: 5px; min-height: 22px; padding: 0 9px; border-radius: 11px; font-size: 11px; font-weight: 500; letter-spacing: 0.02em; line-height: 1.455; white-space: nowrap; }
.rr-pill b { font-size: 12px; font-weight: 700; letter-spacing: 0; font-variant-numeric: var(--font-numeric); }
.rr-pill-dot { width: 6px; height: 6px; flex: none; border-radius: 3px; background: currentColor; }
.rr-pill[data-tone="in"] { background: color-mix(in oklab, var(--color-olive) 18%, transparent); color: var(--color-deep-olive); }
.rr-pill[data-tone="in"] .rr-pill-dot { background: var(--color-olive); }
.rr-pill[data-tone="under"], .rr-pill[data-tone="pr"] { background: color-mix(in oklab, var(--color-wheat) 26%, transparent); color: #6B511F; }
.rr-pill[data-tone="under"] .rr-pill-dot, .rr-pill[data-tone="pr"] .rr-pill-dot { background: var(--color-ochre); }
.rr-pill[data-tone="over"], .rr-pill[data-tone="cp"] { background: color-mix(in oklab, var(--color-heather) 34%, transparent); color: var(--color-deep-heather); }
.rr-pill[data-tone="over"] .rr-pill-dot, .rr-pill[data-tone="cp"] .rr-pill-dot { background: var(--color-deep-heather); }

.rr-empty { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 340px); align-items: center; gap: 24px 40px; padding: 32px; }
.rr-empty-lead h2 { margin: 0; font-family: var(--font-serif); font-size: 24px; font-weight: 600; }
.rr-empty-lead { display: grid; justify-items: start; gap: 12px; }
.rr-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.rr-start { display: grid; gap: 14px; padding: 18px 20px; border-radius: var(--radius-lg); background: var(--color-paper); box-shadow: var(--shadow-well); }
.rr-start-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 12px; }
.rr-start-head .rr-card-title { color: var(--color-muted); }
.rr-start-head .rr-micro { color: var(--color-ink); font-weight: 600; white-space: nowrap; }
.rr-start[data-layout="row"] { margin-bottom: 16px; }
.rr-start[data-layout="row"] .rr-checklist { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px 24px; }
.rr-checklist { display: grid; gap: 16px; margin: 0; padding: 0; list-style: none; }
.rr-checklist li { display: grid; grid-template-columns: 24px minmax(0, 1fr); align-content: start; align-items: center; gap: 6px 10px; font-size: 13px; }
.rr-checklist li > :nth-child(n + 3) { grid-column: 2; }
.rr-checklist .rr-skeleton { width: 120px; height: 14px; }
.rr-checklist li > span:first-child { display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--color-surface); color: var(--color-muted); font-size: 11.5px; font-weight: 600; box-shadow: inset 0 0 0 1px rgba(31, 29, 26, 0.14); }
.rr-checklist li[data-done="true"] > span:first-child { background: var(--color-deep-olive); color: var(--color-paper); box-shadow: none; }
.rr-checklist b { font-weight: 600; color: var(--color-ink); }

.rr-steps3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.rr-step-card { display: grid; grid-template-rows: auto auto 1fr auto; gap: 14px; padding: 22px 24px 20px; }
.rr-step-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12px; font-weight: 500; color: var(--color-muted); }
.rr-progress { display: inline-flex; gap: 4px; }
.rr-progress span { width: 18px; height: 3px; border-radius: 2px; background: var(--color-well); }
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
/* The scroll box and its fade cut off each outline outside their edge. */
.rr-chart-scroll:focus-visible, .rr-chart-select:focus-visible { outline-offset: -2px; }
/* A right-to-left scroll box starts at its right end, so a chart of past days opens at its newest day. */
[data-open="newest"] { direction: rtl; }
[data-open="newest"] > * { direction: ltr; }
/* The edge with more content fades. A box without overflow has no scroll timeline, so it has no fade. */
@property --rr-fade-start { syntax: "<length>"; inherits: false; initial-value: 0px; }
@property --rr-fade-end { syntax: "<length>"; inherits: false; initial-value: 0px; }
@keyframes rr-scroll-cue {
  0% { --rr-fade-start: 0px; --rr-fade-end: 48px; }
  8% { --rr-fade-start: 48px; }
  92% { --rr-fade-end: 48px; }
  100% { --rr-fade-start: 48px; --rr-fade-end: 0px; }
}
@supports (animation-timeline: scroll(self inline)) {
  .rr-ribbon, .rr-chart-scroll {
    -webkit-mask-image: linear-gradient(to right, transparent, #000 var(--rr-fade-start), #000 calc(100% - var(--rr-fade-end)), transparent);
    mask-image: linear-gradient(to right, transparent, #000 var(--rr-fade-start), #000 calc(100% - var(--rr-fade-end)), transparent);
    animation: rr-scroll-cue linear both;
    animation-timeline: scroll(self inline);
  }
  .rr-chart-scroll[data-open="newest"] {
    animation-direction: reverse;
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - var(--rr-fade-end)), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - var(--rr-fade-end)), transparent);
  }
}
@supports not (animation-timeline: scroll(self inline)) {
  .rr-ribbon, .rr-chart-scroll { scrollbar-width: thin; }
  .rr-ribbon::-webkit-scrollbar { display: block; height: 4px; }
}
.rr-aligned svg { display: block; width: 100%; height: auto; }
.rr-chart-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin-top: 10px; min-height: 20px; }
.rr-readout { margin: 0 0 0 auto; font-size: 12.5px; color: var(--color-ink); font-variant-numeric: var(--font-numeric); white-space: nowrap; }
.rr-readout em { font-style: normal; color: var(--color-muted); margin: 0 5px; }
/* A browser ignores touch-action on an element inside a drawing, so the root of the drawing has it. */
.rr-chart-select { touch-action: pan-y pinch-zoom; }
.rr-chart-hit { cursor: crosshair; user-select: none; -webkit-user-select: none; }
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
.rr-table tfoot :is(td, th) { height: 40px; padding: 6px 10px; border-top: 1px solid var(--color-hairline); font-size: 13.5px; font-weight: 600; white-space: nowrap; }
.rr-table tfoot :is(td, th):first-child { padding-left: 0; }
.rr-table tfoot td:last-child { padding-right: 0; }
.rr-in { font-weight: 600; }


.rr-type { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 5px; font-size: 11.5px; font-weight: 600; letter-spacing: 0.01em; }
.rr-type[data-type="test"] { background: var(--color-ink); color: var(--color-paper); }
.rr-type[data-type="auto"] { background: var(--color-well); color: var(--color-muted); }
.rr-type[data-type="unknown"] { color: var(--color-muted); }
.rr-eligibility { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; font-size: 12.5px; color: var(--color-muted); }
.rr-check { display: inline-flex; align-items: center; gap: 5px; font-weight: 500; color: var(--color-ink); }
.rr-check > span { display: grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; }
.rr-check[data-ok="true"] > span { background: var(--color-olive); color: var(--color-paper); }
.rr-check[data-ok="false"] { color: var(--color-muted); }
.rr-check[data-ok="false"] > span { box-shadow: inset 0 0 0 1px rgba(31, 29, 26, 0.24); }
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
.rr-meter-track { height: 4px; border-radius: 2px; background: var(--color-well); overflow: hidden; }
.rr-meter-track > span { display: block; height: 4px; border-radius: 2px; background: var(--color-olive); }

.rr-center { display: grid; place-items: center; align-content: center; min-height: calc(100vh - 2 * clamp(20px, 3.2vw, 40px)); }
.rr-auth-card { width: min(100%, 400px); padding: 36px 32px 28px; display: grid; justify-items: center; gap: 14px; text-align: center; }
.rr-auth-card h1 { margin: 2px 0 4px; font-size: 30px; }
.rr-auth-actions { display: grid; gap: 10px; width: 100%; }

.rr-dropzone { position: relative; display: grid; place-items: center; gap: 6px; min-height: 176px; padding: 28px; border: 1.5px dashed rgba(86, 99, 63, 0.32); border-radius: var(--radius-lg); background: var(--color-ground); color: var(--color-olive); text-align: center; box-shadow: var(--shadow-well); transition: border-color 120ms ease, background-color 120ms ease; }
.rr-dropzone:hover, .rr-dropzone:focus-within { border-color: var(--color-olive); background: #F1EDE4; }
.rr-dropzone:focus-within { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-dropzone-title { font-size: 16px; font-weight: 600; color: var(--color-ink); }
.rr-dropzone input[type="file"] { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.rr-file-status { display: inline-flex; align-items: baseline; gap: 8px; font-weight: 500; white-space: normal; }
.rr-file-status::before { content: ""; flex: none; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }

.rr-code-input { width: 100%; min-height: 72px; padding: 10px 16px; border: 0; border-radius: var(--radius-lg); background: var(--color-paper); color: var(--color-deep-olive); font-family: var(--font-sans); font-size: 36px; font-weight: 600; letter-spacing: 0.28em; text-indent: 0.28em; text-align: center; text-transform: uppercase; font-variant-numeric: var(--font-numeric); box-shadow: var(--shadow-field); }
.rr-code-input:focus-visible { outline: none; box-shadow: ${FOCUS_RING}; }
.rr-code-input::placeholder { color: var(--color-muted); }
.rr-code-input[aria-invalid="true"] { box-shadow: 0 0 0 1px var(--color-deep-heather), 0 0 0 3px rgba(125, 68, 112, 0.16); }

.rr-tabs { display: inline-flex; flex-wrap: wrap; padding: 2px; border-radius: 9px; background: var(--color-well); box-shadow: var(--shadow-well); }
.rr-tab { min-height: 26px; padding: 6px 13px; border: 0; border-radius: 7px; background: transparent; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 14px; white-space: nowrap; transition: background-color 120ms ease, color 120ms ease; }
.rr-tab:hover { color: var(--color-ink); }
.rr-tab[aria-selected="true"], .rr-tab[aria-pressed="true"] { background: var(--color-surface); color: var(--color-ink); font-weight: 600; box-shadow: var(--shadow-thumb); }
.rr-grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; align-items: start; }
.rr-builder { grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr); }
.rr-stack { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-content: start; min-width: 0; }
.rr-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px 14px; align-items: end; }
.rr-form .rr-input, .rr-form .rr-select { width: 100%; min-width: 0; }
.rr-form-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; grid-column: 1 / -1; }
.rr-form-actions .rr-alert, .rr-form-actions .rr-status { margin: 0; font-size: 13px; }
.rr-button-danger { background: var(--color-deep-heather); }
.rr-button-danger:hover:not(:disabled) { background: #6A3A5F; }
.rr-dialog { width: min(420px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); padding: 0; border: 0; border-radius: 12px; background: var(--color-surface); color: var(--color-ink); box-shadow: 0 12px 40px #1F1D1A33; }
.rr-dialog::backdrop { background: #1F1D1A59; }
.rr-dialog-body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; padding: 20px; }
.rr-dialog h2 { margin: 0; font-size: 16px; font-weight: 600; line-height: 22px; overflow-wrap: anywhere; }
.rr-dialog .rr-alert { margin: 0; }
.rr-dialog-fields { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; min-width: 0; margin: 0; padding: 0; border: 0; }
.rr-dialog-fields .rr-input, .rr-dialog-fields .rr-select { width: 100%; min-width: 0; min-height: 36px; }
.rr-dialog-subject { font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
.rr-dialog-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
@keyframes rr-pulse { 50% { opacity: 0.45; } }
.rr-skeleton { display: block; height: 12px; border-radius: 4px; background: var(--color-well); animation: rr-pulse 1.4s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) { .rr-skeleton { animation: none; } }
.rr-button-sm { min-height: 32px; padding: 5px 12px; font-size: 13px; }
.rr-stat-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 16px; margin: 0; font-size: 12.5px; color: var(--color-muted); }
.rr-stat-line b { font-weight: 600; color: var(--color-ink); font-variant-numeric: var(--font-numeric); }
.rr-stat-line dt { display: inline; }
.rr-stat-line dd { display: inline; margin: 0 0 0 4px; font-weight: 600; color: var(--color-ink); font-variant-numeric: var(--font-numeric); }
.rr-stat-line > div { white-space: nowrap; }

.rr-breakdown { display: grid; gap: 6px; min-width: 0; }
.rr-breakdown-title { font-size: 12px; font-weight: 500; color: var(--color-muted); }
.rr-breakdown-bar { display: flex; height: 8px; overflow: hidden; border-radius: 4px; background: var(--color-well); gap: 1px; }
.rr-breakdown-bar > span { display: block; height: 8px; min-width: 2px; }
.rr-breakdown .rr-legend { gap: 4px 12px; font-size: 11.5px; }
.rr-breakdown .rr-swatch { width: 8px; height: 8px; border-radius: 2px; }

.rr-route-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr)); gap: 16px; }
.rr-route-thumb { display: grid; place-items: center; width: 88px; height: 88px; border-radius: var(--radius-lg); background: var(--color-paper); box-shadow: var(--shadow-well); color: var(--color-olive); }
.rr-route-thumb svg { display: block; }
.rr-shape { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 5px; background: ${OLIVE_TINT}; color: var(--color-deep-olive); font-size: 11.5px; font-weight: 600; white-space: nowrap; }

.rr-eff-bar { display: inline-block; width: 64px; height: 4px; border-radius: 2px; background: var(--color-well); overflow: hidden; vertical-align: middle; }
.rr-eff-bar > span { display: block; height: 4px; border-radius: 2px; background: var(--color-olive); }
.rr-cell-bar { display: inline-flex; align-items: center; justify-content: flex-end; gap: 8px; }

.rr-strip-wrap { overflow-x: auto; padding-bottom: 2px; }
.rr-strip-wrap svg { display: block; width: 100%; min-width: 520px; height: auto; }
.rr-wprime svg { display: block; width: 100%; height: auto; }
.rr-verdict { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; }
.rr-verdict[data-ok="true"] { color: var(--color-deep-olive); }
.rr-verdict[data-ok="false"] { color: var(--color-deep-heather); }
.rr-stepper { display: inline-flex; align-items: center; gap: 6px; }
.rr-stepper .rr-input { width: 76px; min-height: 36px; text-align: right; }


.rr-setting { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px 16px; padding: 12px 0; border-bottom: 1px solid var(--color-hairline); }
.rr-setting:last-child { border-bottom: 0; padding-bottom: 0; }
.rr-setting:first-child { padding-top: 0; }
.rr-setting-name { font-size: 13.5px; font-weight: 500; }
.rr-shoes { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; }
.rr-shoe { display: grid; grid-template-columns: 56px minmax(0, 1fr) auto; align-items: center; gap: 6px 14px; padding: 12px 0; border-bottom: 1px solid var(--color-hairline); }
.rr-shoe:last-child { border-bottom: 0; }
.rr-shoe-glyph { display: block; }
.rr-shoe-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; min-width: 0; }
.rr-shoe-name { margin: 0; font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rr-shoe[data-retired="true"] .rr-shoe-name { color: var(--color-muted); }
.rr-shoe .rr-meter { min-width: 0; margin-top: 6px; }
.rr-meter-track > span[data-tone="over"] { background: var(--color-deep-heather); }
.rr-meter-track > span[data-tone="near"] { background: var(--color-ochre); }
.rr-code { margin: 0; padding: 12px 14px; overflow-x: auto; border-radius: var(--radius-lg); background: var(--color-paper); box-shadow: var(--shadow-well); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.55; color: var(--color-ink); white-space: pre; }
.rr-link-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding: 10px 0; border-bottom: 1px solid var(--color-hairline); }
.rr-link-row:first-child { padding-top: 0; }
.rr-link-row a { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; }

.rr-run-controls { display: grid; gap: 14px; }
.rr-confirm { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 12px 14px; border-radius: var(--radius-lg); background: rgba(201, 169, 192, 0.18); font-size: 13px; }
.rr-confirm b { font-weight: 600; color: var(--color-deep-heather); }
.rr-delete { display: grid; gap: 12px; justify-self: end; width: min(440px, 100%); padding: 16px 18px; }
.rr-delete p { margin: 0; font-size: 13px; font-weight: 500; }
.rr-delete-effect:empty { display: none; }
.rr-undo { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.rr-undo p { margin: 0; }
.rr-trash { width: 100%; }
.rr-table.rr-trash tbody th { font-weight: 600; white-space: normal; overflow-wrap: break-word; }
.rr-trash [data-narrow] { display: none; }
.rr-textarea { min-height: 76px; resize: vertical; }

.rr-range-field { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 10px; font-size: 13px; font-weight: 500; color: var(--color-muted); }
.rr-range { width: 100%; min-width: 0; height: 24px; margin: 0; accent-color: var(--color-deep-heather); }
.rr-range:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-range-value { min-width: 4.5em; color: var(--color-ink); font-weight: 600; text-align: right; font-variant-numeric: var(--font-numeric); }
.rr-selection { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 10px 20px; padding: 12px 18px; box-shadow: var(--shadow-card); }
.rr-inspector-slot { position: sticky; bottom: 12px; z-index: 4; display: grid; gap: 14px; }
.rr-inspector-slot:empty { display: none; }
.rr-inspector-slot:has([data-sheet="open"]) { position: static; }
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
.rr-trim-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.rr-trim-badge { display: inline-flex; align-items: center; min-height: 24px; padding: 0 9px; border-radius: 6px; background: rgba(201, 169, 192, 0.18); color: var(--color-deep-heather); font-size: 12.5px; font-weight: 600; font-variant-numeric: var(--font-numeric); }
.rr-account { display: grid; gap: 18px; }
.rr-account .rr-card-head { margin: 0; }
.rr-account-part { display: grid; gap: 10px; min-width: 0; }
.rr-account-title { margin: 0; font-size: 13.5px; font-weight: 600; }
.rr-sessions { display: grid; margin: 0; padding: 0; list-style: none; }
.rr-session { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding: 10px 0; border-bottom: 1px solid var(--color-hairline); }
.rr-session:first-child { padding-top: 0; }
.rr-session-main { display: grid; gap: 4px; min-width: 0; }
.rr-session-name { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; overflow-wrap: anywhere; }
.rr-session-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; font-size: 12.5px; }
.rr-type[data-type="scope"] { background: var(--color-well); color: var(--color-ink); }
.rr-type[data-type="current"] { background: var(--color-deep-olive); color: var(--color-paper); }
.rr-account-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
.rr-account-row p { margin: 0; }
.rr-deletion-counts { margin: 0; font-size: 13.5px; font-variant-numeric: var(--font-numeric); }
.rr-deletion-date { font-weight: 600; color: var(--color-deep-heather); }
.rr-sheet .rr-form { margin: 0; }
.rr-records { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 14px 0; }
.rr-records > * { display: grid; align-content: start; gap: 2px; padding: 2px 16px; box-shadow: inset 1px 0 0 var(--color-hairline); min-width: 0; }
.rr-records > :first-child { padding-left: 0; box-shadow: none; }
.rr-best-meta { font-size: 12px; color: var(--color-muted); font-variant-numeric: var(--font-numeric); }
.rr-best-meta-item { white-space: nowrap; }
.rr-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.rr-chip { min-height: 32px; padding: 5px 12px; border: 0; border-radius: 999px; background: var(--color-surface); color: var(--color-ink); font-size: 13px; font-weight: 500; box-shadow: var(--shadow-control); }
.rr-chip[aria-pressed="true"] { background: var(--color-deep-olive); color: var(--color-paper); box-shadow: var(--shadow-button); }
.rr-units-sample p { font-size: 14px; font-weight: 600; font-variant-numeric: var(--font-numeric); }

.rr-plan { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.rr-plan-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.rr-plan-status { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.rr-plan-status p { display: inline-flex; align-items: center; gap: 6px; margin: 0; font-size: 12px; font-weight: 500; line-height: 1.333; }
.rr-plan-goal-field { padding-right: 2px; }
.rr-plan-goal-input { width: 76px; min-height: 32px; padding: 0 8px; border: 0; background: transparent; color: var(--color-ink); font-size: 13px; font-weight: 600; line-height: 1.231; font-variant-numeric: var(--font-numeric); }
.rr-plan-goal-input:focus-visible { outline: none; }
.rr-plan-goal-field:has([aria-invalid="true"]) { box-shadow: 0 0 0 1.5px var(--color-deep-heather); }
.rr-plan-goal-field:has([aria-invalid="true"]:focus-visible) { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-plan-goal-fields { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.rr-plan-problem { margin: 0; font-size: 13px; }
.rr-plan-goal { padding: 14px 20px; }
.rr-plan-goal-tags { display: flex; align-items: center; gap: 8px; }
.rr-plan-tag { padding: 3px 6px; border-radius: var(--radius-sm); background: var(--color-well); color: var(--color-ink); font-size: var(--text-micro); font-weight: 600; letter-spacing: var(--tracking-micro); line-height: 1.2; text-transform: uppercase; white-space: nowrap; }
.rr-plan-goal-name { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 10px; margin-top: 10px; }
.rr-plan-goal-name h2 { margin: 0; font-family: var(--font-serif); font-size: 22px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.182; }
.rr-plan-goal-name span { color: var(--color-muted); font-size: 15px; font-weight: 500; line-height: 1.733; }
.rr-plan-goal-stats { display: flex; flex-wrap: wrap; gap: 12px 16px; margin: 14px 0 0; }
.rr-plan-goal-stats > div { display: flex; flex: none; flex-direction: column; gap: 4px; width: 11.6em; max-width: 100%; }
.rr-plan-goal-stats > div:nth-child(2) { width: 20em; }
.rr-plan-goal-stats > div:nth-child(3) { width: 13.9em; }
.rr-plan-goal-stats dt { color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 1.2; text-transform: uppercase; }
.rr-plan-goal-stats dd { margin: 0; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 1.333; }
.rr-plan-goal-stats dd[data-tone="in"] { color: var(--color-olive); }
.rr-plan-goal-stats .rr-plan-goal-value { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px; color: var(--color-ink); font-size: 28px; font-weight: 600; letter-spacing: -0.02em; line-height: 1.143; white-space: nowrap; }
.rr-plan-goal-stats .rr-plan-goal-facts { display: flex; flex-wrap: wrap; gap: 0 16px; }
.rr-plan-goal-stats .rr-plan-cp { display: grid; gap: 4px; width: 9.3em; margin: 4px 0 0; }
.rr-plan-cp > div { display: flex; align-items: baseline; justify-content: space-between; }
.rr-plan-goal-stats .rr-plan-cp dt { color: var(--color-muted); font-size: 12px; letter-spacing: 0; line-height: 1.333; text-transform: none; }
.rr-plan-goal-stats .rr-plan-cp dd { color: var(--color-ink); font-weight: 600; font-variant-numeric: var(--font-numeric); }
.rr-plan-goal-value small { color: var(--color-muted); font-size: 15px; font-weight: 500; letter-spacing: 0; }
.rr-plan-goal-value .rr-plan-unit { font-size: 12px; line-height: 1.167; }
.rr-plan-range { position: relative; height: 62px; margin-top: 12px; container-type: inline-size; }
.rr-plan-range-axis { position: absolute; inset: 0 12px; }
.rr-plan-range-axis > span { position: absolute; display: block; }
.rr-plan-range-base { left: 0; right: 0; top: 34px; height: 1px; background: var(--color-tick); }
.rr-plan-range-tick { top: 39px; width: 1px; height: 5px; background: var(--color-tick); }
.rr-plan-range-tick small { position: absolute; top: 9px; left: 0; transform: translateX(-50%); color: var(--color-label); font-size: 11px; font-weight: 500; line-height: 1.2; white-space: nowrap; }
.rr-plan-range-band { top: 30.5px; height: 8px; border-radius: 2px; background: #DADDD2; }
.rr-plan-range-end { top: 27px; width: 2px; height: 15px; margin-left: -1px; background: var(--color-olive); }
.rr-plan-range-mid { top: 30.5px; width: 1px; height: 8px; background: var(--color-deep-olive); }
.rr-plan-range-goal { top: 20px; width: 1.5px; height: 24px; margin-left: -0.75px; background: var(--color-ink); }
.rr-plan-range-goal small { position: absolute; bottom: calc(100% + 5px); left: 50%; display: flex; gap: 5px; transform: translateX(-50%); color: var(--color-ink); font-size: 11px; font-weight: 600; line-height: 1.2; white-space: nowrap; }
@container (max-width: 560px) { .rr-plan-range-tick[data-major="false"] small { display: none; } }
.rr-plan-range-goal small span { color: var(--color-label); font-weight: 500; letter-spacing: var(--tracking-micro); text-transform: uppercase; }
.rr-plan-season, .rr-plan-adapt { display: flex; flex-direction: column; gap: 14px; padding: 16px 20px; }
.rr-plan-card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
.rr-plan-card-name { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 12px; margin: 0; }
.rr-plan-card-name h2, h2.rr-plan-card-name { margin: 0; font-family: var(--font-serif); font-size: 20px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.2; }
.rr-plan-card-name span { color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 1.333; }
.rr-plan-season .rr-legend { gap: 6px 16px; }
.rr-plan-season .rr-swatch { border-radius: 2px; }
.rr-plan-season .rr-swatch[data-mark="planned"] { background: var(--color-olive); }
.rr-plan-season .rr-swatch[data-mark="after"] { background: var(--color-wheat); }
.rr-plan-season .rr-swatch[data-mark="before"] { border: 1.5px dashed var(--color-tick); }
.rr-plan-strip { display: flex; min-width: 1000px; }
.rr-plan-weeks { display: flex; flex: 12 1 0; min-width: 0; }
.rr-plan-week, .rr-plan-race { display: flex; flex: 1 1 0; flex-direction: column; min-width: 0; }
.rr-plan-race { margin-left: 4px; }
.rr-plan-week[data-first="true"]:not(:first-child) { margin-left: 4px; }
.rr-plan-phase { display: flex; align-items: center; height: 26px; padding: 0 10px; background: var(--color-line); color: var(--color-ink); font-size: 12px; font-weight: 700; line-height: 1.167; white-space: nowrap; }
.rr-plan-phase > span { position: relative; z-index: 1; }
.rr-plan-phase small { font-size: 12px; font-weight: 500; }
.rr-plan-week[data-first="true"] .rr-plan-phase { border-radius: 6px 0 0 6px; }
.rr-plan-week[data-last="true"] .rr-plan-phase { border-top-right-radius: 6px; border-bottom-right-radius: 6px; }
.rr-plan-week[data-phase="build"] .rr-plan-phase { background: var(--color-olive); color: #FFFFFF; }
.rr-plan-week[data-phase="peak"] .rr-plan-phase { background: var(--color-deep-olive); color: #FFFFFF; }
.rr-plan-week[data-phase="taper"] .rr-plan-phase { background: var(--color-heather); }
.rr-plan-week[data-phase="race"] .rr-plan-phase, .rr-plan-race .rr-plan-phase { background: var(--color-ink); color: #FFFFFF; }
.rr-plan-race .rr-plan-phase { border-radius: 6px; }
.rr-plan-week-body { display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 8px 0; border-radius: 0 0 8px 8px; }
.rr-plan-week[aria-current="true"] .rr-plan-week-body { background: var(--color-rail-active); box-shadow: inset 0 -2px 0 var(--color-deep-olive); }
.rr-plan-week[data-changed="true"] .rr-plan-week-body { background: #D4A8571F; }
.rr-plan-bar-area { position: relative; display: flex; align-self: stretch; align-items: flex-end; justify-content: center; height: 132px; }
.rr-plan-bar { flex: none; width: 30px; border-radius: 4px 4px 2px 2px; background: var(--color-olive); }
.rr-plan-week[aria-current="true"] .rr-plan-bar { background: var(--color-deep-olive); }
.rr-plan-week[data-deload="true"] .rr-plan-bar { opacity: 0.55; }
.rr-plan-week[data-b-race="true"] .rr-plan-bar { box-shadow: inset 0 3px 0 var(--color-deep-heather); }
.rr-plan-week[data-changed="true"] .rr-plan-bar { background: var(--color-wheat); opacity: 1; }
.rr-plan-bar-before { position: absolute; bottom: 0; left: calc(50% - 15px); width: 30px; border: 1.5px dashed var(--color-tick); border-radius: 4px 4px 2px 2px; }
.rr-plan-now { position: absolute; top: 0; left: 8px; padding: 1px 5px; border-radius: var(--radius-sm); background: var(--color-deep-olive); color: #FFFFFF; font-size: 11px; font-weight: 600; line-height: 1.273; }
.rr-plan-week-load { color: var(--color-ink); font-size: 13px; font-weight: 600; line-height: 1.231; white-space: nowrap; font-variant-numeric: var(--font-numeric); }
.rr-plan-week[aria-current="true"] .rr-plan-week-load, .rr-plan-week[data-changed="true"] .rr-plan-week-load, .rr-plan-race .rr-plan-week-load { font-weight: 700; }
.rr-plan-week-sub { min-height: 14px; color: var(--color-muted); font-size: 11px; font-weight: 500; line-height: 1.273; white-space: nowrap; font-variant-numeric: var(--font-numeric); }
.rr-plan-week-tag { max-width: 100%; overflow: hidden; color: var(--color-label); font-size: 11px; font-weight: 600; line-height: 1.273; text-overflow: ellipsis; white-space: nowrap; }
.rr-plan-week[aria-current="true"] .rr-plan-week-tag, .rr-plan-week-tag[data-tone="race"] { color: var(--color-ink); font-weight: 700; }
.rr-plan-week-tag[data-tone="changed"] { color: #8A6A2C; font-weight: 700; }
.rr-plan-week-tag[data-tone="b-race"] { color: var(--color-deep-heather); font-weight: 700; }
.rr-plan-trigger { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 10px 14px; border-radius: 10px; background: #D4A8571A; box-shadow: inset 0 0 0 1px #D4A85759; color: #8A6A2C; }
.rr-plan-trigger p { margin: 0; color: var(--color-ink); font-size: 15px; font-weight: 700; line-height: 1.333; font-variant-numeric: var(--font-numeric); }
.rr-plan-trigger p span { color: var(--color-muted); font-weight: 500; }
.rr-plan-trigger .rr-select-field { margin-left: auto; }
.rr-plan-changes { display: flex; flex-direction: column; gap: 6px; }
.rr-plan-changes > p { margin: 0; color: var(--color-label); font-size: 12px; font-weight: 500; line-height: 1.167; }
.rr-plan-changes ul { margin: 0; padding: 0; list-style: none; }
.rr-plan-changes li { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0; border-top: 1px solid var(--color-hairline); color: var(--color-ink); font-size: 13px; font-weight: 600; line-height: 1.385; }
.rr-plan-adapt-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; margin-top: auto; padding-top: 12px; border-top: 1px solid var(--color-hairline); }
.rr-plan-adapt-foot p { margin: 0; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 1.333; font-variant-numeric: var(--font-numeric); }
.rr-plan-adapt-actions { display: flex; flex-wrap: wrap; gap: 8px; }

@media (max-width: 1320px) {
  .rr-runs-grid { grid-template-columns: ${RUN_COLUMNS_MID}; }
  .rr-runs-grid > [data-col="signature"] { display: none; }
}

@media (max-width: 1120px) {
  .rr-runs-grid { grid-template-columns: ${RUN_COLUMNS_SMALL}; }
  .rr-runs-grid > [data-col="family"], .rr-runs-grid > [data-col="pace"] { display: none; }
  .rr-kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 16px; }
  .rr-kpis > :nth-child(4) { padding-left: 0; box-shadow: none; }
  .rr-route { grid-template-columns: minmax(0, 1fr); }
  .rr-steps3 { grid-template-columns: minmax(0, 1fr); max-width: 560px; }
  .rr-empty, .rr-start[data-layout="row"] .rr-checklist { grid-template-columns: minmax(0, 1fr); }
  .rr-grid2, .rr-builder { grid-template-columns: minmax(0, 1fr); }
  .rr-selection { grid-template-columns: minmax(0, 1fr) auto; }
  .rr-selection-cells { grid-column: 1 / -1; grid-row: 2; grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

@media (max-width: ${NARROW_BREAKPOINT}px) {
  html { scroll-padding-top: ${STICKY_TOP_NARROW}px; }
  .rr-plan-actions { width: 100%; }
  .rr-plan-goal-stats > div, .rr-plan-goal-stats > div:nth-child(2), .rr-plan-goal-stats > div:nth-child(3) { width: auto; }
  .rr-plan-goal-stats { display: grid; grid-template-columns: auto 1fr; }
  .rr-plan-goal-stats .rr-plan-goal-value { font-size: 20px; line-height: 1.2; }
  .rr-plan-goal-stats > div:nth-child(3) { grid-column: 1 / -1; }
  .rr-shell { display: block; }
  .rr-rail { position: sticky; top: 0; z-index: 10; height: auto; flex-direction: row; align-items: center; gap: 6px; padding: 8px 10px; background: var(--color-surface); border-right: 0; border-bottom: 1px solid var(--color-border); }
  .rr-nav { flex: 1 1 auto; min-width: 0; }
  .rr-nav ul { display: flex; justify-content: center; gap: 4px; }
  .rr-brand, .rr-nav a, .rr-rail-action { width: 44px; height: 40px; }
  .rr-rail-tip { position: absolute; left: 0; top: 0; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; opacity: 1; transform: none; box-shadow: none; }
  .rr-brand { margin-bottom: 0; }
  .rr-rail-foot { display: flex; align-items: center; gap: 4px; margin: 0; }
  .rr-rail-foot .rr-nav { flex: none; }
  .rr-rail-alert { left: auto; right: 0; top: calc(100% + 8px); bottom: auto; }
  .rr-ribbon { position: static; }
  .rr-ribbon-cell { padding: 0 12px; }
  .rr-page { padding: 16px 16px 32px; }
  .rr-page-title { font-size: 28px; }
  ${RUN_CARDS}
  .rr-route-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rr-calibrate { grid-template-columns: minmax(0, 1fr); }
  .rr-meter { min-width: 0; }
}

@container (max-width: 57em) {${RUN_CARDS}}

@media (max-width: 640px) {
  .rr-trash [data-wide] { display: none; }
  .rr-trash [data-narrow] { display: block; color: var(--color-muted); font-size: 12px; font-weight: 500; }
  .rr-inspector-slot { position: static; }
  .rr-selection { grid-template-columns: minmax(0, 1fr); }
  .rr-selection-cells { grid-row: auto; }
  .rr-selection-actions { grid-column: 1 / -1; }
  .rr-selection-actions > .rr-button { flex: 1 1 auto; }
}

@media (max-width: 560px) {
  .rr-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rr-kpis > :nth-child(4) { padding-left: 16px; box-shadow: inset 1px 0 0 var(--color-hairline); }
  .rr-kpis > :nth-child(odd) { padding-left: 0; box-shadow: none; }
  .rr-review-signature { justify-items: start; }
  .rr-empty { padding: 22px 20px; }
  .rr-step-card { padding: 20px; }
  .rr-toggle, .rr-select { flex: 1 1 auto; }
  .rr-route-map [data-distance-label] { display: none; }
  .rr-route-thumb { width: 64px; height: 64px; }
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

/* Forced colours remove each shadow and each background, so a field and a switch need another edge and focus. */
@media (forced-colors: active) {
  :focus-visible { outline: 2px solid Highlight !important; outline-offset: 2px !important; }
  .rr-chart-scroll:focus-visible, .rr-chart-select:focus-visible { outline-offset: -2px !important; }
  .rr-input, .rr-select, .rr-search, .rr-code-input, .rr-prep-field, .rr-set-well, .rr-set-zone-input, .rr-onb-code-panel { border: 1px solid; }
  .rr-toggle input, .rr-set-switch { forced-color-adjust: none; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; }
  *:not(.rr-ribbon, .rr-chart-scroll), *::before, *::after { animation: none !important; }
}
${prepareStyle}`;

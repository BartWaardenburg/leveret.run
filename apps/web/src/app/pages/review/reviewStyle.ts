/**
 * The styles of the run review, scoped to `.rr-review`. The values come from
 * the Paper artboards "1. Run Review (Desktop)" and "7. Post-Run Control".
 * The page appends this sheet after the shared Reed Rhythm sheet, so a rule
 * here wins over a shared rule of the same weight.
 */
import { screenText } from "../../screenText.ts";
import { SESSION_CHART_WIDTH } from "./similarSessions.ts";

/** The card shadow and the hairline ring of a Paper button. */
const BUTTON_SHADOW = "0 0 0 1px #1F1D1A1A, 0 1px 2px #1F1D1A12";

/** The focus ring of a Paper field: an olive ring with a soft olive halo. */
const FIELD_FOCUS = "0 0 0 1.5px var(--color-olive), 0 0 0 4px #56633F24";

/** The micro label of the Paper review: 10 px, 500, upper case, 0.08 em tracking. */
const MICRO =
  "font-size: 10px; font-weight: 500; letter-spacing: 0.08em; line-height: 12px; text-transform: uppercase;";

/** The micro label in a chart or in its legend: 11 px, the smallest chart text. */
const CHART_MICRO =
  "font-size: 11px; font-weight: 500; letter-spacing: 0.08em; line-height: 12px; text-transform: uppercase;";

/** The width of the streams chart, in pixels (Paper: 1296). CSS scales it to the card. */
export const CHART_WIDTH = 1296;

/** The smallest width of the streams chart, in pixels. A narrower card scrolls the chart sideways. */
const STREAMS_MIN_WIDTH = 720;

/** The streams chart below this width has room for fewer step names, in pixels. */
const NARROW_CHART = 1100;

export const reviewStyle = `
.rr-review { gap: 12px; }
.rr-review .rr-rv-micro { color: var(--color-label); ${MICRO} }

.rr-rv-head { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 12px 24px; margin-bottom: 4px; }
.rr-rv-head-main { display: grid; gap: 7px; min-width: 0; }
.rr-rv-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; color: var(--color-label); ${MICRO} }
.rr-rv-head h1 { margin: 0; font-family: var(--font-serif); font-size: 30px; font-weight: 600; letter-spacing: -0.02em; line-height: 32px; overflow-wrap: anywhere; }
.rr-rv-steady { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 0; padding-top: 3px; font-size: 12px; font-weight: 500; color: var(--color-muted); font-variant-numeric: var(--font-numeric); }
.rr-rv-steady b { font-weight: 600; color: var(--color-ink); }
.rr-rv-steady span:nth-child(2) b { color: var(--color-deep-olive); }

.rr-rv-planned { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 0; }
.rr-rv-planned b { font-weight: 600; }
.rr-rv-planned span:last-child:not(.rr-badge) { color: var(--color-muted); }
.rr-rv-done { display: flex; align-items: center; gap: 10px; margin: 0; font-size: 13px; font-variant-numeric: var(--font-numeric); }
.rr-rv-done b { font-weight: 600; }
.rr-rv-weather { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 7px; margin: 0; color: var(--color-muted); font-size: 12px; font-weight: 500; font-variant-numeric: var(--font-numeric); }
.rr-rv-weather svg { flex: none; }
.rr-rv-weather b { color: var(--color-ink); font-weight: 500; }
.rr-rv-credit { color: var(--color-muted); font-size: 11px; font-weight: 500; }
.rr-rv-credit a { color: inherit; text-decoration: underline; }
.rr-rv-plan { padding: 14px 16px 16px; }
.rr-rv-strips { display: grid; gap: 6px; margin: 0 0 14px; }
.rr-rv-strip { display: grid; grid-template-columns: 56px minmax(0, 1fr) 52px; align-items: center; gap: 8px; }
.rr-rv-strip-blocks { display: flex; height: 20px; }
.rr-rv-strip-blocks span { container-type: inline-size; display: grid; place-items: center; flex: none; min-width: 0; overflow: hidden; box-sizing: border-box; border-right: 1px solid var(--color-surface); }
.rr-rv-strip-blocks b { font-size: 11px; font-weight: 600; line-height: 20px; font-variant-numeric: var(--font-numeric); }
@container (width < 15px) { .rr-rv-strip-blocks b { display: none; } }
.rr-rv-strip-time { font-size: 12px; font-weight: 500; text-align: right; font-variant-numeric: var(--font-numeric); }
.rr-rv-plan .rr-compare { max-width: 560px; }
.rr-rv-head > .rr-run-controls { display: contents; }
.rr-rv-actions { grid-column: 2; grid-row: 1; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px 10px; }
.rr-rv-actions .rr-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 10px; }
.rr-rv-actions .rr-button { min-height: 32px; padding: 0 12px; border-radius: 8px; font-size: 12px; font-weight: 500; box-shadow: ${BUTTON_SHADOW}; }
.rr-rv-actions .rr-status { margin: 0; font-size: 12px; }
.rr-run-controls > .rr-trim-row, .rr-run-controls > .rr-confirm, .rr-run-controls > .rr-rv-edit, .rr-run-controls > .rr-alert { grid-column: 1 / -1; margin: 0; }
.rr-run-controls > .rr-trim-row .rr-button { min-height: 28px; font-size: 12px; box-shadow: ${BUTTON_SHADOW}; }

.rr-rv-edit { padding: 16px 20px; gap: 14px; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); }
.rr-rv-edit-title { grid-column: 1 / -1; margin: 0; font-family: var(--font-serif); font-size: 20px; font-weight: 600; letter-spacing: -0.01em; line-height: 24px; }
.rr-rv-edit .rr-field { gap: 6px; font-size: 12px; font-weight: 500; color: var(--color-label); }
.rr-rv-edit .rr-input, .rr-rv-edit .rr-select { min-height: 36px; border-radius: 8px; }
.rr-rv-edit input.rr-input { font-size: 14px; font-weight: 600; }
.rr-rv-edit .rr-select { box-shadow: var(--shadow-field); }
.rr-rv-edit .rr-input:focus-visible, .rr-rv-edit .rr-select:focus-visible { box-shadow: ${FIELD_FOCUS}; }
.rr-rv-edit textarea.rr-input { min-height: 52px; font-size: 13px; font-weight: 500; line-height: 18px; }
.rr-rv-edit .rr-form-actions { justify-content: flex-end; padding-top: 12px; border-top: 1px solid var(--color-hairline); }
.rr-rv-edit .rr-form-actions .rr-button { min-height: 34px; padding: 0 14px; border-radius: 8px; font-size: 13px; }
.rr-rv-edit .rr-form-actions .rr-button:not(.rr-button-quiet) { color: var(--color-surface); box-shadow: inset 0 1px 0 #FFFFFF1F, 0 1px 2px #1F1D1A1F; }

.rr-rv-readouts { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.rr-rv-readouts[data-layout^="gauge"] { grid-template-columns: 272px minmax(0, 1fr); }
.rr-rv-readouts[data-layout="gauge-compare"] { grid-template-columns: 272px minmax(0, 1fr) 372px; }
.rr-rv-readouts[data-layout="plain-compare"] { grid-template-columns: minmax(0, 1fr) 372px; align-items: start; }
.rr-rv-gauge { position: relative; display: grid; justify-items: center; align-content: start; gap: 4px; padding: 12px 12px 10px; }
.rr-rv-gauge svg { display: block; width: 248px; max-width: 100%; height: auto; }
.rr-rv-gauge text { font-size: 11px; }
.rr-rv-gauge-value { position: absolute; top: 66px; left: 0; right: 0; display: grid; justify-items: center; gap: 2px; pointer-events: none; }
.rr-rv-gauge-value b { font-size: 36px; font-weight: 600; letter-spacing: -0.03em; line-height: 36px; font-variant-numeric: var(--font-numeric); }
.rr-rv-gauge-value span { color: var(--color-label); ${CHART_MICRO} }
.rr-rv-shares { display: grid; gap: 5px; width: 240px; max-width: 100%; }
.rr-rv-shares-bar { display: flex; gap: 1.5px; height: 6px; }
.rr-rv-shares-bar span { display: block; min-width: 0; border-radius: 2px; }
.rr-rv-shares-bar [data-side="under"] { background: var(--color-ochre); }
.rr-rv-shares-bar [data-side="in"] { background: var(--color-olive); }
.rr-rv-shares-bar [data-side="over"] { background: var(--color-deep-heather); }
.rr-rv-shares dl { display: flex; justify-content: space-between; margin: 0; }
.rr-rv-shares dl div { display: flex; gap: 5px; }
.rr-rv-shares dt { color: var(--color-label); ${CHART_MICRO} }
.rr-rv-shares dd { margin: 0; color: var(--color-ink); font-size: 11px; font-weight: 600; line-height: 12px; font-variant-numeric: var(--font-numeric); }

.rr-rv-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); overflow: hidden; }
.rr-rv-cell { display: grid; align-content: space-between; gap: 6px; min-width: 0; padding: 13px 16px 12px; border-right: 1px solid var(--color-hairline); border-bottom: 1px solid var(--color-hairline); }
.rr-rv-cell:nth-child(3n) { border-right: 0; }
.rr-rv-cell:nth-last-child(-n + 3) { border-bottom: 0; }
.rr-rv-cell-label { display: flex; align-items: center; gap: 6px; color: var(--color-label); ${MICRO} }
.rr-rv-cell-label svg { width: 12px; height: 12px; stroke-width: 1.7; }
.rr-rv-cell-value { display: flex; align-items: baseline; gap: 3px; }
.rr-rv-cell-value b { font-size: 24px; font-weight: 600; letter-spacing: -0.02em; line-height: 28px; font-variant-numeric: var(--font-numeric); }
.rr-rv-cell-value small { color: var(--color-label); font-size: 11px; font-weight: 500; }
.rr-rv-cell-detail { min-height: 14px; color: var(--color-label); font-size: 11px; font-weight: 500; line-height: 14px; font-variant-numeric: var(--font-numeric); }
.rr-rv-cell-detail[data-tone] { font-weight: 600; }
.rr-rv-cell-detail[data-tone="good"] { color: var(--color-olive); }
.rr-rv-cell-detail[data-tone="bad"] { color: var(--color-deep-heather); }

.rr-rv-compare { display: grid; align-content: start; gap: 8px; padding: 12px 16px 10px; }
.rr-rv-compare-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; }
.rr-rv-compare-head .rr-card-title { color: var(--color-ink); font-size: 10px; font-weight: 600; }
.rr-rv-compare-head .rr-card-title a { color: inherit; }
.rr-rv-compare-unit { color: var(--color-label); ${MICRO} }
.rr-rv-compare tr[data-tone="good"] td:last-child { color: var(--color-olive); font-weight: 600; }
.rr-rv-compare tr[data-tone="bad"] td:last-child { color: var(--color-deep-heather); font-weight: 600; }
.rr-rv-compare-rows { width: 100%; border-collapse: collapse; }
.rr-rv-compare-rows tr { height: 24px; }
.rr-rv-compare-rows tbody tr { border-top: 1px solid var(--color-hairline); }
.rr-rv-compare-rows :is(th, td) { padding: 0 0 0 10px; text-align: right; white-space: nowrap; }
.rr-rv-compare-rows thead th { color: var(--color-label); ${MICRO} }
.rr-rv-compare-rows thead th[data-run]::before { content: ""; display: inline-block; width: 7px; height: 7px; margin-right: 5px; border-radius: 50%; box-sizing: border-box; }
.rr-rv-compare-rows thead th[data-run="now"]::before { background: var(--color-olive); }
.rr-rv-compare-rows thead th[data-run="before"]::before { border: 1.3px solid #1F1D1A59; }
.rr-rv-compare-rows :is(tbody, tfoot) th { padding-left: 0; color: var(--color-ink); font-size: 12px; font-weight: 600; text-align: left; white-space: normal; overflow-wrap: break-word; }
.rr-rv-compare-rows :is(tbody, tfoot) td { color: var(--color-ink); font-size: 12px; font-weight: 500; font-variant-numeric: var(--font-numeric); }
.rr-rv-compare-rows :is(tbody, tfoot) td:nth-child(3) { color: var(--color-muted); }
.rr-rv-compare-rows :is(tbody, tfoot) td:nth-child(4) { color: var(--color-label); font-weight: 600; }
.rr-rv-compare-rows td:last-child { width: 130px; }
.rr-rv-compare-rows td svg { display: block; width: 100%; max-width: 120px; height: auto; margin-left: auto; }
.rr-rv-compare-rows :is(tbody, tfoot) td[data-tone="good"] { color: var(--color-olive); }
.rr-rv-compare-rows :is(tbody, tfoot) td[data-tone="bad"] { color: var(--color-deep-heather); }
.rr-rv-compare-rows td small { display: block; color: var(--color-label); font-size: 11px; white-space: nowrap; }
.rr-rv-compare-rows tfoot tr:first-child { border-top: 1px solid var(--color-border); }

.rr-rv-family .rr-card-title { margin: 0; color: var(--color-ink); font-size: 10px; font-weight: 600; }
.rr-rv-family .rr-card-title a { color: inherit; }
.rr-rv-family .rr-compare :is(th, td) { padding-top: 5px; padding-bottom: 5px; padding-left: 10px; }
.rr-rv-family .rr-compare :is(th, td):first-child { padding-left: 0; white-space: normal; }
.rr-rv-family .rr-compare tbody th small { display: block; margin: 0; font-size: 11px; }
.rr-rv-foot { margin: 0; }
.rr-rv-sessions .rr-rv-foot { margin: 10px 0 0 10px; }

.rr-review .rr-rv-card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin: 0 0 10px; }
.rr-review .rr-rv-card-head .rr-card-title { color: var(--color-ink); font-size: 10px; font-weight: 600; letter-spacing: 0.08em; }
.rr-review .rr-legend { gap: 6px 16px; color: var(--color-label); ${CHART_MICRO} }
.rr-review .rr-legend span { gap: 6px; }
.rr-review .rr-swatch-line { width: 14px; border-top-width: 3px; border-radius: 2px; }

.rr-rv-route { padding: 13px 16px 16px; }
.rr-rv-route-title { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
.rr-rv-route-body { display: grid; grid-template-columns: minmax(0, 880fr) minmax(260px, 360fr); gap: 20px; align-items: start; }
.rr-rv-route-map { overflow: hidden; border-radius: 8px; box-shadow: inset 0 0 0 1px #1F1D1A0F; }
.rr-rv-route-map .rr-map-fallback svg { display: block; width: 100%; height: auto; }
.rr-rv-route-map, .rr-rv-elevation { container-type: inline-size; }
.rr-rv-route-map text { font-size: ${screenText(880)}; }
.rr-rv-route-side { display: grid; align-content: start; gap: 16px; }
.rr-rv-route-stats { display: flex; flex-wrap: wrap; gap: 12px 28px; margin: 0; }
.rr-rv-route-stats dt { color: var(--color-label); ${MICRO} }
.rr-rv-route-stats dd { margin: 4px 0 0; }
.rr-rv-route-stats b { font-size: 20px; font-weight: 600; letter-spacing: -0.02em; font-variant-numeric: var(--font-numeric); }
.rr-rv-route-stats small { color: var(--color-label); font-size: 11px; font-weight: 500; }
.rr-rv-route-side svg[data-elevation] { display: block; width: 100%; max-width: 360px; height: auto; }
/* The expanded map leaves the card, so the card holds its place. */
.rr-rv-route-map:has([data-expanded="true"]) { aspect-ratio: 880 / 460; }
/* The map shows the legend of its lens, so the head keeps only the planned route. */
.rr-rv-route:has(.rr-map-legend) .rr-legend [data-tone] { display: none; }
.rr-rv-pointer { display: none; }
@media (min-width: 1181px) {
  .rr-rv-route-side { min-height: 345px; }
  .rr-rv-route-side[data-pointer] .rr-rv-pointer { display: grid; gap: 8px; padding-top: 4px; }
  .rr-rv-route-side[data-pointer] .rr-rv-elevation { display: none; }
}
.rr-rv-pointer-distance { display: flex; align-items: baseline; gap: 6px; }
.rr-rv-pointer-distance b { font-size: 36px; font-weight: 600; line-height: 44px; letter-spacing: -0.02em; font-variant-numeric: var(--font-numeric); }
.rr-rv-pointer-distance small { color: var(--color-muted); font-size: 13px; }
.rr-rv-pointer-step { margin-left: 4px; padding: 0 6px; border-radius: 4px; background: var(--color-deep-heather); color: var(--color-paper); font-size: 10px; font-weight: 600; line-height: 18px; text-transform: uppercase; }
.rr-rv-pointer-rows > div { display: flex; align-items: center; justify-content: space-between; height: 30px; box-sizing: border-box; border-bottom: 1px solid var(--color-hairline); font-size: 13px; line-height: 16px; }
.rr-rv-pointer-rows > div[hidden], .rr-rv-pointer-step[hidden] { display: none; }
.rr-rv-pointer-rows span { color: var(--color-muted); }
.rr-rv-pointer-rows b { font-weight: 600; font-variant-numeric: var(--font-numeric); }
.rr-rv-elevation { display: flex; flex-direction: column; gap: 6px; }
.rr-rv-elevation text { font-size: ${screenText(360, "min(100cqi, 360px)")}; }
.rr-rv-elevation svg { overflow: visible; }

.rr-rv-streams { padding: 13px 16px 12px; container: streams / inline-size; }
.rr-rv-streams-body { min-width: ${STREAMS_MIN_WIDTH}px; container: streams-body / inline-size; }
.rr-rv-streams-body text { font-size: ${screenText(CHART_WIDTH)}; }
@container streams-body (width < ${NARROW_CHART}px) {
  .rr-rv-streams-body text[data-tight] { display: none; }
}
.rr-rv-touch { display: none; }
/* The chart is wider than its viewport here: a finger pans it, until the toggle gives the horizontal drag to the chart. */
@container streams (width < ${STREAMS_MIN_WIDTH}px) {
  .rr-rv-streams-body[data-touch="pan"] .rr-chart-select { touch-action: pan-x pan-y pinch-zoom; }
  @media (any-pointer: coarse) {
    .rr-rv-touch { display: inline-flex; align-items: center; }
  }
}
.rr-rv-streams .rr-aligned { margin-bottom: 0; }
.rr-rv-streams .rr-chart { position: relative; margin: 0; }
.rr-rv-streams .rr-chart svg { display: block; width: 100%; height: auto; }
.rr-rv-streams .rr-readout { position: absolute; top: 4px; margin: 0; }
.rr-rv-streams .rr-readout:empty { display: none; }
.rr-readout-tag { display: inline-flex; align-items: center; gap: 8px; padding: 5px 9px; border-radius: 6px; background: var(--color-ink); box-shadow: 0 4px 12px -4px #1F1D1A59; color: var(--color-surface); font-size: 11px; font-weight: 600; letter-spacing: 0.08em; line-height: 12px; text-transform: uppercase; white-space: nowrap; font-variant-numeric: var(--font-numeric); }
.rr-readout-step { color: #BDB5A9; font-weight: 500; }

.rr-rv-steps { overflow: clip; }
.rr-rv-steps > .rr-table-wrap:focus-visible { outline-offset: -2px !important; border-radius: var(--radius-lg); }
.rr-rv-table { width: 100%; border-collapse: collapse; }
.rr-rv-table :where(thead) th { height: 34px; padding: 0 10px; border-bottom: 0; color: var(--color-label); ${MICRO} }
.rr-rv-table th[data-align="center"] { text-align: center; }
.rr-rv-table :where(tbody, tfoot) th { text-align: left; font-weight: 500; white-space: nowrap; color: var(--color-ink); }
.rr-rv-table td, .rr-rv-table :where(tbody, tfoot) th { height: 30px; padding: 0 10px; border-top: 1px solid var(--color-hairline); border-bottom: 0; font-size: 12px; font-variant-numeric: var(--font-numeric); }
.rr-rv-table th:first-child, .rr-rv-table td:first-child { padding-left: 30px; }
.rr-rv-table th:last-child, .rr-rv-table td:last-child { padding-right: 18px; }
.rr-rv-table tbody tr:hover { background: #F7F5F0; }
.rr-rv-step { display: inline-flex; align-items: baseline; gap: 9px; }
.rr-rv-step-swatch { flex: none; align-self: center; width: 3px; height: 12px; border-radius: 2px; }
.rr-rv-step-name { font-weight: 500; }
.rr-rv-step small { color: var(--color-label); font-size: 11px; }
.rr-rv-table tr[data-kind="work"] .rr-rv-step-name, .rr-rv-table tr[data-kind="work"] .rr-strong { font-weight: 600; }
.rr-rv-table tr[data-kind="work"] .rr-strong { color: var(--color-deep-olive); }
.rr-rv-state { color: var(--color-ink); font-size: 11px; font-weight: 600; font-variant-numeric: var(--font-numeric); }
.rr-rv-table tr[data-state="not-done"] :is(td, .rr-rv-step-name) { color: var(--color-muted); font-weight: 500; }
.rr-rv-table tr[data-state="not-done"] .rr-strong { color: var(--color-muted); font-weight: 500; }
.rr-rv-table tr[data-state="not-done"] .rr-rv-step-swatch { background: var(--color-line) !important; }
.rr-rv-table tr[data-set] > * { height: 34px; background: #FCFBF8; }
.rr-rv-table tr[data-place="in-set"] th:first-child { padding-left: 50px; }
.rr-rv-set { align-items: center; min-height: 28px; margin-left: -18px; padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
.rr-rv-set::before { content: ""; align-self: center; width: 5px; height: 5px; margin: 0 1px 0 2px; border: solid var(--color-label); border-width: 0 1.5px 1.5px 0; transform: rotate(-45deg); }
.rr-rv-set[aria-expanded="true"]::before { transform: rotate(45deg); }
.rr-rv-table .rr-rv-target { text-align: center; }
.rr-rv-target svg { display: inline-block; vertical-align: middle; }
.rr-rv-in { font-weight: 600; }
.rr-rv-off { color: var(--color-muted); }
.rr-rv-table tfoot :is(th, td) { height: 34px; border-top: 1px solid var(--color-border); background: #FCFBF8; font-size: 12px; font-weight: 500; }
.rr-rv-table tfoot th:first-child { padding-left: 30px; }
.rr-rv-table tfoot td:last-child { padding-right: 18px; }
.rr-rv-table tfoot .rr-rv-step-name, .rr-rv-table tfoot .rr-strong { font-weight: 600; }
.rr-rv-table tfoot .rr-strong { color: var(--color-deep-olive); }

.rr-rv-sessions { padding: 13px 16px 16px; }
.rr-rv-sessions-body { display: grid; grid-template-columns: minmax(0, ${SESSION_CHART_WIDTH}px) minmax(0, 1fr); gap: 20px 32px; align-items: start; }
.rr-rv-session-charts { display: grid; gap: 14px; }
.rr-rv-session-chart { position: relative; display: grid; gap: 4px; container-type: inline-size; }
.rr-rv-session-chart svg { display: block; width: 100%; height: auto; }
.rr-rv-session-chart text { fill: var(--color-label); font-size: ${screenText(SESSION_CHART_WIDTH)}; font-variant-numeric: var(--font-numeric); }
.rr-rv-session-chart text[data-value] { fill: var(--color-ink); stroke: var(--color-surface); stroke-width: 3px; stroke-linejoin: round; paint-order: stroke; font-weight: 600; }
.rr-rv-sessions .rr-compare tbody tr[data-tone="now"] > * { background: #F7F5F0; color: var(--color-ink); font-weight: 600; }
.rr-rv-sessions .rr-compare tbody th:first-child { padding-left: 10px; box-shadow: inset 2px 0 0 transparent; }
.rr-rv-sessions .rr-compare thead th:first-child { padding-left: 10px; }
.rr-rv-sessions .rr-compare tbody tr[data-tone="now"] th:first-child { box-shadow: inset 2px 0 0 var(--color-ink); }
.rr-rv-sessions .rr-compare :is(th, td):last-child { padding-right: 10px; }
.rr-rv-sessions .rr-compare tfoot > tr > * { border-top: 1px solid var(--color-border); color: var(--color-ink); font-size: 12px; font-weight: 600; line-height: 16px; font-variant-numeric: var(--font-numeric); }
.rr-rv-sessions .rr-compare tfoot th:first-child { padding-left: 10px; }

.rr-review .rr-selection { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; padding: 16px 20px; }
.rr-review .rr-selection-cells { display: flex; flex-wrap: wrap; align-items: stretch; padding: 10px 14px; border-radius: 10px; background: var(--color-paper); box-shadow: inset 0 0 0 1px var(--color-line); }
.rr-review .rr-selection-cell { gap: 2px; padding: 0 14px; }
.rr-review .rr-selection-cell:first-child { padding-left: 0; border-right: 1px solid var(--color-line); }
.rr-review .rr-selection-cell dt { color: var(--color-label); font-size: 12px; font-weight: 500; }
.rr-review .rr-selection-cell dd { font-size: 17px; font-weight: 600; }
.rr-review .rr-selection-cell:first-child dd { font-size: 20px; font-weight: 700; }
.rr-selection-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
.rr-review .rr-selection-span { color: var(--color-muted); font-size: 12px; font-weight: 500; font-variant-numeric: var(--font-numeric); }
.rr-review .rr-selection-actions .rr-button { min-height: 34px; border-radius: 8px; font-size: 13px; }
.rr-review .rr-selection-actions .rr-button-quiet { box-shadow: ${BUTTON_SHADOW}; }

@media (max-width: 1180px) {
  .rr-rv-readouts[data-layout="gauge-compare"] { grid-template-columns: 272px minmax(0, 1fr); }
  .rr-rv-readouts[data-layout="gauge-compare"] .rr-rv-compare { grid-column: 1 / -1; }
  .rr-rv-readouts[data-layout="plain-compare"] { grid-template-columns: minmax(0, 1fr); }
  .rr-rv-route-body { grid-template-columns: minmax(0, 1fr); }
  .rr-rv-sessions-body { grid-template-columns: minmax(0, 1fr); }
  .rr-rv-session-charts { max-width: ${SESSION_CHART_WIDTH}px; }
  .rr-rv-target svg { width: 160px; height: auto; }
}

@media (max-width: 600px) {
  .rr-rv-route-map:has([data-expanded="true"]) { height: 220px; aspect-ratio: auto; }
}

/* A phone shows the streams at their own size. */
@media (max-width: 760px) {
  .rr-rv-streams-body { min-width: ${CHART_WIDTH}px; }
  .rr-rv-head { grid-template-columns: minmax(0, 1fr); }
  .rr-rv-actions { grid-column: 1; grid-row: auto; justify-content: flex-start; }
  .rr-rv-actions .rr-actions { justify-content: flex-start; }
  .rr-rv-head h1 { font-size: 26px; line-height: 30px; }
  .rr-rv-readouts[data-layout] { grid-template-columns: minmax(0, 1fr); }
  .rr-rv-readouts[data-layout] .rr-rv-compare { grid-column: auto; }
  .rr-rv-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rr-rv-cell:nth-child(3n) { border-right: 1px solid var(--color-hairline); }
  .rr-rv-cell:nth-child(2n) { border-right: 0; }
  .rr-rv-cell:nth-last-child(-n + 3) { border-bottom: 1px solid var(--color-hairline); }
  .rr-rv-cell:nth-last-child(-n + 2) { border-bottom: 0; }
  .rr-rv-cell-value b { font-size: 22px; }
  .rr-rv-set { min-height: 44px; }
  .rr-review .rr-selection-cell { padding: 4px 10px; }
  .rr-review .rr-selection-cell:first-child { border-right: 0; }
  .rr-rv-streams .rr-readout { position: sticky; left: 0 !important; right: auto !important; top: auto; display: block; width: max-content; min-height: 22px; margin: 6px 0 0; }
  .rr-rv-streams .rr-readout:empty { display: block; }
}
`;

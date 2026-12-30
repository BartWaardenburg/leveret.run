/**
 * The page rules of the route builder and the GPX export dialog. At
 * 1440 px the map and the strip fill the left column and the inspector is
 * 340 px wide on the right. The map buttons hold the top right corner of the
 * map, the place search the top left, the toolbar the bottom centre, and the grade switch stands above the
 * scale. On a map without space for these beside each other, the scale and
 * the grade switch go above the toolbar. Under 720 px the page is one column,
 * and every target is 44 px or more.
 */
import { CONTROL_EDGE } from "@leveret/tokens/tokens";
import { BUILDER_STACK_PX } from "../../map/builderInsets.ts";

/** The hairline ring and the soft shadow of a floating map panel. */
const PANEL_SHADOW = "0 0 0 1px #1F1D1A14, 0 2px 8px #1F1D1A14";

/** The hairline ring and the shadow of a tool on the map, as the map buttons have. */
const TOOL_SHADOW = "0 0 0 1px #1F1D1A1A, 0 1px 2px #1F1D1A12";

/** The top margin of the place search, and the height of the tools under it: the grade switch, its place above the toolbar, and a gap. */
const SEARCH_CLEAR_PX = 12 + 132 + 8;

/** The field and one row and a half, so a very low map shows that the list scrolls. */
const SEARCH_MIN_PX = 111;

export const builderStyle = `
.rr-builder { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 16px; align-items: start; }
.rr-builder-main { display: grid; gap: 12px; min-width: 0; }
.rr-builder-stage { position: relative; container: rr-builder-stage / inline-size; height: 712px; border-radius: 12px; overflow: hidden; background: var(--color-paper); box-shadow: ${PANEL_SHADOW}; }
.rr-builder-stage .rr-map, .rr-builder-stage .rr-map-fallback { height: 100%; }
.rr-builder-host { position: absolute; inset: 0; z-index: 1; pointer-events: none; border-radius: 12px; }
.rr-builder-host:focus-visible { outline: 2px solid var(--color-olive); outline-offset: -2px; }
.rr-builder-host:focus-visible::after { content: ""; position: absolute; left: 50%; top: 50%; width: 20px; height: 20px; margin: -10px 0 0 -10px; border-radius: 50%; border: 2px solid var(--color-deep-heather); box-shadow: 0 0 0 4px #FFFFFFB3; }
.rr-place-search { position: absolute; top: 12px; left: 12px; z-index: 3; display: flex; flex-direction: column; width: 300px; max-width: calc(100% - 70px); max-height: max(${SEARCH_MIN_PX}px, calc(100% - ${SEARCH_CLEAR_PX}px)); overflow: hidden; border-radius: 8px; background: var(--color-surface); box-shadow: var(--shadow-field); }
.rr-place-search:focus-within { box-shadow: 0 0 0 2px var(--color-olive), 0 4px 12px #1F1D1A14; }
.rr-place-field { flex: none; display: flex; align-items: center; gap: 8px; height: 34px; box-sizing: border-box; padding: 0 10px; color: var(--color-label); cursor: text; }
.rr-place-field svg { flex: none; }
.rr-place-field input { flex: 1 1 auto; min-width: 0; height: 100%; padding: 0; border: 0; background: transparent; color: var(--color-ink); font: 400 13px/16px Figtree, system-ui, sans-serif; text-overflow: ellipsis; }
.rr-place-field input::placeholder { color: var(--color-label); opacity: 1; }
.rr-place-field input:focus-visible { outline: none; }
.rr-place-list { flex: 0 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; border-top: 1px solid var(--color-border); }
.rr-place-list[hidden] { display: none; }
.rr-place-option { display: flex; flex-direction: column; justify-content: center; height: 44px; box-sizing: border-box; padding: 0 10px; color: var(--color-ink); font: 400 13px/16px Figtree, system-ui, sans-serif; cursor: pointer; }
.rr-place-option b { font-weight: 600; }
.rr-place-option span { color: var(--color-muted); font-size: 12px; }
.rr-place-option b, .rr-place-option span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rr-place-option:hover, .rr-place-option[aria-selected="true"] { background: #F7F5F0; }
.rr-place-option[aria-selected="true"] { box-shadow: inset 2px 0 0 var(--color-ink); }
.rr-place-note { margin: 0; color: var(--color-muted); font: 400 12px/16px Figtree, system-ui, sans-serif; }
.rr-place-note:not(:empty) { padding: 9px 10px; border-top: 1px solid var(--color-border); }
.rr-builder-toolbar { position: absolute; left: 50%; bottom: 12px; z-index: 2; transform: translateX(-50%); display: flex; width: max-content; max-width: calc(100% - 16px); box-sizing: border-box; overflow-x: auto; scrollbar-width: none; border-radius: 8px; background: var(--color-surface); box-shadow: ${TOOL_SHADOW}; }
.rr-builder-toolbar button { flex: none; height: 34px; padding: 0 12px; border: 0; background: transparent; color: var(--color-ink); font: 500 13px/16px Figtree, system-ui, sans-serif; white-space: nowrap; cursor: pointer; }
.rr-builder-toolbar button:first-child { border-radius: 8px 0 0 8px; }
.rr-builder-toolbar button:last-child { border-radius: 0 8px 8px 0; }
.rr-builder-toolbar button:hover:not(:disabled) { background: #F7F5F0; }
.rr-builder-toolbar button[aria-pressed="true"], .rr-builder-toolbar button[aria-pressed="true"]:hover:not(:disabled) { background: var(--color-deep-olive); color: var(--color-paper); }
.rr-builder-toolbar button:disabled { color: var(--color-tick); cursor: default; }
.rr-builder-toolbar button:focus-visible { outline: 2px solid var(--color-olive); outline-offset: -2px; }
.rr-builder-toolbar button[aria-pressed="true"]:focus-visible { outline-color: var(--color-paper); outline-offset: -4px; }
.rr-builder-toolbar i { flex: none; width: 1px; background: var(--color-border); }
.rr-builder-grade { position: absolute; left: 12px; bottom: 40px; z-index: 2; display: flex; align-items: center; gap: 14px; max-width: calc(100% - 16px); height: 34px; box-sizing: border-box; padding: 0 12px 0 10px; border-radius: 8px; background: var(--color-surface); box-shadow: ${TOOL_SHADOW}; }
.rr-builder-grade label { flex: none; display: flex; align-items: center; gap: 10px; height: 100%; font: 500 13px/16px Figtree, system-ui, sans-serif; cursor: pointer; }
.rr-builder-grade label:has(:disabled) { color: var(--color-tick); cursor: default; }
.rr-builder-grade-legend { flex: 0 1 auto; min-width: 0; display: flex; align-items: center; gap: 2px; }
.rr-builder-grade-legend i { flex: 0 1 auto; width: 22px; min-width: 8px; height: 5px; border-radius: 2px; }
.rr-builder-grade-legend span { flex: none; margin-left: 8px; color: var(--color-muted); font: 500 11px/14px Figtree, system-ui, sans-serif; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rr-builder-switch, .rr-builder-snap::after { flex: none; width: 28px; height: 16px; margin: 0; box-sizing: border-box; border-radius: 8px; background: radial-gradient(circle at 8px 50%, #FFFFFF 5.5px, transparent 6px) ${CONTROL_EDGE}; }
.rr-builder-switch { appearance: none; cursor: inherit; }
.rr-builder-switch:checked, .rr-builder-snap[aria-pressed="true"]::after { background: radial-gradient(circle at 20px 50%, #FFFFFF 5.5px, transparent 6px) var(--color-deep-olive); }
.rr-builder-switch:disabled { background: radial-gradient(circle at 8px 50%, #FFFFFF 5.5px, transparent 6px) var(--color-tick); }
.rr-builder-switch:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-builder-offline { position: absolute; top: 12px; left: 12px; z-index: 2; margin: 0; padding: 9px 12px; border-radius: 8px; background: var(--color-surface); box-shadow: ${TOOL_SHADOW}; font: 500 12px/16px Figtree, system-ui, sans-serif; }
.rr-builder-status { position: absolute; left: 50%; bottom: 56px; z-index: 2; transform: translateX(-50%); margin: 0; padding: 6px 12px; border-radius: 8px; background: var(--color-ink); color: var(--color-paper); font: 500 12px/16px Figtree, system-ui, sans-serif; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rr-builder-status:empty { opacity: 0; }
.rr-builder-status[data-state="Failed"] { background: var(--color-deep-heather); }
.rr-builder-down { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px; }
.rr-builder-down-text { display: grid; gap: 2px; font-size: 13px; }
.rr-builder-down-text span { color: var(--color-muted); }
.rr-builder-down-actions { display: flex; gap: 8px; }
.rr-builder-strip { padding: 12px 16px; }
.rr-builder-strip-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin-bottom: 6px; font-size: 13px; }
.rr-builder-strip-head b { font-weight: 600; font-variant-numeric: tabular-nums; }
.rr-builder-bands { display: flex; align-items: center; gap: 6px; margin-left: auto; color: var(--color-muted); font: 500 11px/14px Figtree, system-ui, sans-serif; }
.rr-builder-bands i { width: 20px; height: 8px; border-radius: 2px; }
.rr-builder-plot { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 8px; color: var(--color-label); font-size: 11px; line-height: 12px; font-variant-numeric: tabular-nums; }
.rr-builder-plot-y { display: flex; flex-direction: column; justify-content: space-between; text-align: right; white-space: nowrap; }
.rr-builder-plot-area { position: relative; grid-column: 2; min-width: 0; }
.rr-builder-plot svg { display: block; width: 100%; height: 92px; }
.rr-builder-plot-x { position: relative; grid-column: 2; height: 12px; }
.rr-builder-plot-x span { position: absolute; white-space: nowrap; transform: translateX(-50%); }
.rr-builder-inspector { display: grid; gap: 16px; padding: 20px; border-radius: 12px; background: var(--color-surface); box-shadow: ${PANEL_SHADOW}; position: sticky; top: 64px; }
.rr-builder-name { display: grid; gap: 4px; }
.rr-builder-name input { width: 100%; box-sizing: border-box; padding: 4px 0; border: 0; border-bottom: 1px solid ${CONTROL_EDGE}; background: transparent; color: var(--color-ink); font: 600 26px/32px "Source Serif 4", Georgia, serif; }
.rr-builder-name input:focus-visible { outline: none; border-bottom-color: var(--color-olive); }
.rr-builder-readouts { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 0; padding: 12px 0; border-top: 1px solid var(--color-hairline); border-bottom: 1px solid var(--color-hairline); }
.rr-builder-readout dd { margin: 0; font: 600 28px/34px "Source Serif 4", Georgia, serif; font-variant-numeric: tabular-nums; }
.rr-builder-readout dd small { font: 400 12px Figtree, system-ui, sans-serif; color: var(--color-muted); }
.rr-builder-readout .rr-builder-readout-detail { font: 400 12px/16px Figtree, system-ui, sans-serif; color: var(--color-muted); }
.rr-builder-prefer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.rr-builder-snap { display: flex; align-items: center; justify-content: space-between; min-height: 28px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--color-ink); font: 400 13px/16px Figtree, system-ui, sans-serif; cursor: pointer; }
.rr-builder-snap::after { content: ""; }
.rr-builder-snap:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-builder-list { display: grid; gap: 8px; }
.rr-builder-waypoints { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; max-height: 320px; overflow-y: auto; }
.rr-builder-waypoints li { display: grid; grid-template-columns: auto auto 1fr; align-items: center; gap: 8px; padding: 4px 6px; border-radius: 8px; }
.rr-builder-waypoints li[data-selected="true"] { background: var(--color-rail-active); }
.rr-builder-pin { width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%; background: var(--color-ink); color: var(--color-paper); font: 600 11px/24px Figtree, system-ui, sans-serif; cursor: pointer; }
.rr-builder-row-distance { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--color-muted); }
.rr-builder-row-actions { display: flex; justify-content: flex-end; gap: 2px; }
.rr-builder-row-actions button { min-height: 28px; padding: 0 6px; border: 0; border-radius: 6px; background: transparent; color: var(--color-muted); font: 500 11px Figtree, system-ui, sans-serif; cursor: pointer; }
.rr-builder-row-actions button:hover:not(:disabled), .rr-builder-row-actions button[aria-pressed="true"] { background: var(--color-well); color: var(--color-ink); }
.rr-builder-row-actions button:disabled { color: var(--color-tick); cursor: default; }
.rr-builder-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.rr-builder-export { grid-column: 1 / -1; }
.rr-prep-new-route { order: 2; flex: none; }
.rr-export { width: min(440px, calc(100vw - 32px)); padding: 0; border: 0; border-radius: 12px; background: var(--color-surface); color: var(--color-ink); box-shadow: 0 12px 40px #1F1D1A33; }
.rr-export::backdrop { background: #1F1D1A59; }
.rr-export-body { display: grid; gap: 16px; padding: 20px; }
.rr-export h2 { margin: 0; font: 600 18px/24px Figtree, system-ui, sans-serif; }
.rr-export dl { display: grid; gap: 8px; margin: 0; }
.rr-export-row { display: flex; justify-content: space-between; gap: 16px; font-size: 13px; }
.rr-export-row dt { color: var(--color-muted); }
.rr-export-row dd { display: flex; gap: 16px; margin: 0; text-align: right; font-variant-numeric: tabular-nums; }
.rr-export-actions { display: flex; justify-content: flex-end; gap: 8px; }
@container rr-builder-stage (max-width: ${BUILDER_STACK_PX}px) {
  .rr-map-scale, .rr-map-attribution { bottom: 62px; }
  .rr-builder-grade { bottom: 88px; }
  .rr-builder-status { bottom: 140px; }
}
@media (max-width: 720px) {
  .rr-builder { grid-template-columns: minmax(0, 1fr); }
  .rr-builder-stage { height: min(60vh, 420px); }
  .rr-builder-toolbar button { height: 44px; padding: 0 9px; }
  .rr-builder-grade { left: 8px; height: 44px; }
  .rr-builder-snap, .rr-place-field { min-height: 44px; }
  .rr-builder-stage .rr-map-controls { right: 8px; }
  .rr-builder-stage .rr-map-controls button { width: 44px; height: 44px; }
  .rr-builder-prefer .rr-set-seg button { min-height: 44px; }
  .rr-builder-inspector { position: static; }
  .rr-builder-row-actions button, .rr-builder-pin, .rr-builder-actions .rr-button, .rr-builder-down .rr-button, .rr-export-actions .rr-button { min-height: 44px; min-width: 44px; }
  .rr-builder-pin { width: 44px; height: 44px; line-height: 44px; }
}
@media (forced-colors: active) {
  .rr-place-search { border: 1px solid; }
  .rr-place-option[aria-selected="true"] { outline: 2px solid Highlight; outline-offset: -2px; }
}
@container rr-builder-stage (max-width: 330px) {
  .rr-builder-toolbar button { padding: 0 4px; }
}
`;

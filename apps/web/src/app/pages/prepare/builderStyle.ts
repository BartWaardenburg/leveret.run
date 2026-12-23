/**
 * The page rules of the route builder and the GPX export dialog. At
 * 1440 px the map and the strip fill the left column and the inspector is
 * 340 px wide on the right. The toolbar holds the top left corner and the
 * legend the top right corner. Without space for both, the legend goes below
 * the toolbar. The zoom buttons hold the bottom right corner above the status and the attribution. Under 720 px the page is
 * one column, the toolbar scrolls sideways, and every target is 44 px or more.
 */
import { CONTROL_EDGE } from "@leveret/tokens/tokens";

/** The hairline ring and the soft shadow of a floating map panel. */
const PANEL_SHADOW = "0 0 0 1px #1F1D1A14, 0 2px 8px #1F1D1A14";

export const builderStyle = `
.rr-builder { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 16px; align-items: start; }
.rr-builder-main { display: grid; gap: 12px; min-width: 0; }
.rr-builder-stage { position: relative; height: 712px; border-radius: 12px; overflow: hidden; background: var(--color-paper); box-shadow: ${PANEL_SHADOW}; }
.rr-builder-stage .rr-map, .rr-builder-stage .rr-map-fallback { height: 100%; }
.rr-builder-host { position: absolute; inset: 0; z-index: 1; pointer-events: none; border-radius: 12px; }
.rr-builder-host:focus-visible { outline: 2px solid var(--color-olive); outline-offset: -2px; }
.rr-builder-host:focus-visible::after { content: ""; position: absolute; left: 50%; top: 50%; width: 20px; height: 20px; margin: -10px 0 0 -10px; border-radius: 50%; border: 2px solid var(--color-deep-heather); box-shadow: 0 0 0 4px #FFFFFFB3; }
.rr-builder-panels { position: absolute; top: 16px; left: 16px; right: 16px; z-index: 2; display: flex; flex-wrap: wrap; align-items: flex-start; gap: 12px; pointer-events: none; }
.rr-builder-panels > * { pointer-events: auto; }
.rr-builder-toolbar { display: flex; gap: 2px; padding: 4px; border-radius: 10px; background: var(--color-surface); box-shadow: ${PANEL_SHADOW}; max-width: 100%; box-sizing: border-box; overflow-x: auto; }
.rr-builder-toolbar button { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent; color: var(--color-ink); font: 500 12px/16px Figtree, system-ui, sans-serif; white-space: nowrap; cursor: pointer; }
.rr-builder-toolbar button:hover:not(:disabled) { background: var(--color-well); }
.rr-builder-toolbar button[aria-pressed="true"] { background: var(--color-deep-olive); color: var(--color-paper); }
.rr-builder-toolbar button:disabled { color: var(--color-tick); cursor: default; }
.rr-builder-toolbar button:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 1px; }
.rr-builder-offline { margin: 0; padding: 10px 14px; border-radius: 10px; background: var(--color-surface); box-shadow: ${PANEL_SHADOW}; font: 500 12px/16px Figtree, system-ui, sans-serif; }
.rr-builder-legend { margin-left: auto; padding: 10px 14px; border-radius: 10px; background: var(--color-surface); box-shadow: ${PANEL_SHADOW}; }
.rr-builder-legend .rr-micro { font-size: 11px; }
.rr-builder-legend ul { margin: 6px 0 0; padding: 0; list-style: none; display: grid; gap: 4px; font-size: 12px; }
.rr-builder-legend li { display: flex; align-items: center; gap: 8px; }
.rr-builder-legend i { display: inline-block; width: 18px; height: 3px; border-radius: 2px; background: var(--color-deep-olive); }
.rr-builder-legend li[data-kind="selected"] i { background: var(--color-deep-heather); }
.rr-builder-legend li[data-kind="distance"] i { width: 10px; height: 10px; border-radius: 50%; background: var(--color-ink); }
.rr-builder-legend li[data-kind="waypoint"] i { width: 10px; height: 10px; border-radius: 50%; background: var(--color-surface); border: 2px solid var(--color-deep-olive); box-sizing: border-box; }
.rr-builder-stage .rr-map-zoom { top: auto; right: 16px; bottom: 56px; }
.rr-builder-status { position: absolute; left: 50%; bottom: 16px; z-index: 2; transform: translateX(-50%); margin: 0; padding: 6px 12px; border-radius: 8px; background: var(--color-ink); color: var(--color-paper); font: 500 12px/16px Figtree, system-ui, sans-serif; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rr-builder-status:empty { opacity: 0; }
.rr-builder-status[data-state="Failed"] { background: var(--color-deep-heather); }
.rr-builder-down { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px; }
.rr-builder-down-text { display: grid; gap: 2px; font-size: 13px; }
.rr-builder-down-text span { color: var(--color-muted); }
.rr-builder-down-actions { display: flex; gap: 8px; }
.rr-builder-strip { padding: 12px 16px; }
.rr-builder-strip-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin-bottom: 6px; font-size: 13px; }
.rr-builder-strip-head b { font-weight: 600; font-variant-numeric: tabular-nums; }
.rr-builder-bands { display: flex; gap: 12px; margin: 0 0 0 auto; padding: 0; list-style: none; font-size: 11px; color: var(--color-muted); }
.rr-builder-bands li { display: flex; align-items: center; gap: 4px; }
.rr-builder-bands i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; }
.rr-builder-plot { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 8px; color: var(--color-label); font-size: 11px; line-height: 12px; font-variant-numeric: tabular-nums; }
.rr-builder-plot-y { display: flex; flex-direction: column; justify-content: space-between; text-align: right; white-space: nowrap; }
.rr-builder-plot svg { display: block; grid-column: 2; width: 100%; height: 92px; }
.rr-builder-plot-x { position: relative; grid-column: 2; height: 12px; }
.rr-builder-plot-x span { position: absolute; white-space: nowrap; transform: translateX(-50%); }
.rr-builder-inspector { display: grid; gap: 16px; padding: 20px; border-radius: 12px; background: var(--color-surface); box-shadow: ${PANEL_SHADOW}; position: sticky; top: 16px; }
.rr-builder-name { display: grid; gap: 4px; }
.rr-builder-name input { width: 100%; box-sizing: border-box; padding: 4px 0; border: 0; border-bottom: 1px solid ${CONTROL_EDGE}; background: transparent; color: var(--color-ink); font: 600 26px/32px "Source Serif 4", Georgia, serif; }
.rr-builder-name input:focus-visible { outline: none; border-bottom-color: var(--color-olive); }
.rr-builder-readouts { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 0; padding: 12px 0; border-top: 1px solid var(--color-hairline); border-bottom: 1px solid var(--color-hairline); }
.rr-builder-readout dd { margin: 0; font: 600 28px/34px "Source Serif 4", Georgia, serif; font-variant-numeric: tabular-nums; }
.rr-builder-readout dd small { font: 400 12px Figtree, system-ui, sans-serif; color: var(--color-muted); }
.rr-builder-readout .rr-builder-readout-detail { font: 400 12px/16px Figtree, system-ui, sans-serif; color: var(--color-muted); }
.rr-builder-prefer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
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
.rr-ribbon-cell[data-cell="service"] dd { color: var(--color-deep-heather); font-weight: 600; text-transform: uppercase; }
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
@media (max-width: 720px) {
  .rr-builder { grid-template-columns: minmax(0, 1fr); }
  .rr-builder-stage { height: min(60vh, 420px); }
  .rr-builder-panels { left: 8px; right: 8px; top: 8px; }
  .rr-builder-toolbar { flex: 1 1 100%; }
  .rr-builder-toolbar button { min-height: 44px; }
  .rr-builder-legend { display: none; }
  .rr-builder-stage .rr-map-zoom { right: 8px; }
  .rr-builder-stage .rr-map-zoom button { width: 44px; height: 44px; }
  .rr-builder-prefer .rr-set-seg button { min-height: 44px; }
  .rr-builder-inspector { position: static; }
  .rr-builder-row-actions button, .rr-builder-pin, .rr-builder-actions .rr-button, .rr-builder-down .rr-button, .rr-export-actions .rr-button { min-height: 44px; min-width: 44px; }
  .rr-builder-pin { width: 44px; height: 44px; line-height: 44px; }
}
`;

/**
 * The page rules of `MapCanvas` and the few MapLibre rules that a map needs.
 * The page does not load `maplibre-gl.css`: the map has no MapLibre controls,
 * so these rules cover the map box, the canvas, the markers and the
 * cooperative gesture note.
 *
 * The fallback SVG stays in the flow and sets the size of the map. The canvas
 * lies over it, and the live state hides the fallback. MapLibre puts the class
 * `maplibregl-map` on the `.rr-map-canvas` host itself, so that rule must not
 * set a position: it would move the canvas below the fallback.
 */

import { mapInsertHandle, mapRouteThemes } from "@leveret/tokens/mapTheme";
import { END_MARK_SIZE } from "./shownMarks.ts";

/** The mark colours. The pages are light only. */
const MARKS = mapRouteThemes.light;

/** The micro label on a map: 11 px, 500, upper case, 0.08 em tracking. */
const MICRO =
  "font-size: 11px; font-weight: 500; letter-spacing: 0.08em; line-height: 12px; text-transform: uppercase;";

/** The hairline ring and the soft shadow of a map button. */
const BUTTON_SHADOW = "0 0 0 1px #1F1D1A1A, 0 1px 2px #1F1D1A12";

export const mapCanvasStyle = `
.rr-map { position: relative; display: block; isolation: isolate; }
.rr-map-fallback { display: block; }
.rr-map[data-state="live"] .rr-map-fallback { visibility: hidden; }
.rr-map-canvas { position: absolute; inset: 0; overflow: hidden; }
.rr-map-canvas canvas:focus-visible { outline: 2px solid var(--color-olive); outline-offset: -2px; border-radius: inherit; }
.rr-map[data-state="failed"] .rr-map-canvas { display: none; }
.rr-map[data-state="live"] .rr-map-canvas { background: var(--color-paper); }
.rr-map[data-frame="review"] .rr-map-canvas { border-radius: 8px; }
@media (max-width: 600px) {
  .rr-map[data-frame="review"][data-state="live"]:not([data-expanded="true"]) { height: 220px; }
  .rr-map[data-frame="review"][data-state="live"] .rr-map-fallback { display: none; }
}
.rr-map-controls { position: absolute; top: 12px; right: 12px; z-index: 2; display: flex; flex-direction: column; gap: 6px; }
.rr-map-controls button { width: 34px; height: 34px; display: grid; place-items: center; padding: 0; border: 0; border-radius: 8px; background: var(--color-surface); color: var(--color-ink); box-shadow: ${BUTTON_SHADOW}; cursor: pointer; }
.rr-map-controls button:hover { background: #F7F5F0; }
.rr-map-controls button:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-map-zoom { display: flex; flex-direction: column; border-radius: 8px; background: var(--color-surface); box-shadow: ${BUTTON_SHADOW}; }
.rr-map-zoom button { box-shadow: none; }
.rr-map-zoom button:first-child { border-bottom: 1px solid var(--color-border); border-radius: 8px 8px 0 0; }
.rr-map-zoom button:last-child { border-radius: 0 0 8px 8px; }
.rr-segments { display: inline-flex; max-width: 100%; box-sizing: border-box; padding: 2px; overflow-x: auto; scrollbar-width: none; border-radius: 9px; background: var(--color-well); }
.rr-segment { position: relative; flex: none; cursor: pointer; }
.rr-segment input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
.rr-segment span { display: block; padding: 6px 11px; border-radius: 7px; color: var(--color-muted); font: 500 13px/16px Figtree, system-ui, sans-serif; white-space: nowrap; }
.rr-segment:hover span { color: var(--color-ink); }
.rr-segment input:checked + span { background: var(--color-surface); color: var(--color-ink); font-weight: 600; box-shadow: 0 0 0 1px #1F1D1A14, 0 1px 2px #1F1D1A1F; }
.rr-segment input:focus-visible + span { outline: 2px solid var(--color-olive); outline-offset: -2px; }
.rr-map-lens { position: absolute; top: 12px; left: 12px; z-index: 2; display: flex; flex-direction: column; align-items: flex-start; gap: 10px; max-width: calc(100% - 66px); pointer-events: none; }
.rr-map-lens > * { pointer-events: auto; }
.rr-map-lens .rr-segments { box-shadow: ${BUTTON_SHADOW}; }
.rr-map-legend { display: flex; align-items: center; gap: 12px; max-width: 100%; min-height: 26px; box-sizing: border-box; padding: 0 10px; overflow-x: auto; scrollbar-width: none; border-radius: 8px; background: #FFFFFFE6; color: var(--color-ink); font: 500 11px/14px Figtree, system-ui, sans-serif; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rr-map-legend span { display: inline-flex; align-items: center; gap: 5px; }
.rr-map-legend i { flex: none; width: 14px; height: 4px; border-radius: 2px; background: currentColor; }
.rr-map-legend i[data-dashed="true"] { background: repeating-linear-gradient(to right, currentColor 0 5px, transparent 5px 8px); }
.rr-map-legend b, .rr-map-legend small { font: inherit; }
.rr-map-legend[data-kind="scale"] { gap: 5px; }
.rr-map-legend[data-kind="scale"] small { margin-left: 2px; color: var(--color-muted); }
.rr-map-scale { position: absolute; left: 12px; bottom: 10px; z-index: 2; display: flex; flex-direction: column; gap: 2px; color: var(--color-muted); ${MICRO} font-variant-numeric: tabular-nums; pointer-events: none; }
.rr-map-scale span { display: block; height: 4px; border: 1.5px solid var(--color-ink); border-top: 0; }
.rr-map-attribution { position: absolute; right: 8px; bottom: 6px; z-index: 2; padding: 1px 4px; border-radius: 3px; background: #FCF7EECC; color: var(--color-muted); font: 400 11px/12px Figtree, system-ui, sans-serif; text-decoration: none; }
.rr-map[data-expanded="true"] { position: fixed; inset: 0; width: 100vw; height: 100dvh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; color: inherit; overflow: hidden; overscroll-behavior: contain; background: var(--color-paper); }
.rr-map[data-expanded="true"]:focus { outline: none; }
.rr-map[data-expanded="true"]::backdrop { overflow: hidden; overscroll-behavior: contain; }
.rr-map[data-expanded="true"] .rr-map-fallback { display: none; }
.rr-map[data-expanded="true"] .rr-map-canvas { border-radius: 0; }
.rr-map[data-expanded="true"] .rr-map-controls { top: 16px; right: 16px; }
.rr-map[data-expanded="true"] .rr-map-lens { top: 16px; left: 16px; max-width: calc(100% - 74px); }
.rr-map[data-expanded="true"] .rr-map-scale { left: 20px; bottom: 172px; }
.rr-map[data-expanded="true"] .rr-map-attribution { right: 20px; bottom: 172px; }
.rr-map-dock { position: absolute; right: 16px; bottom: 16px; left: 16px; z-index: 3; }
.rr-dock { display: grid; gap: 8px; height: 140px; box-sizing: border-box; padding: 12px 20px 10px; border-radius: 12px; background: var(--color-surface); box-shadow: 0 0 0 1px #1F1D1A0F, 0 1px 2px #1F1D1A0A, 0 4px 12px #1F1D1A14; }
.rr-dock-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-width: 0; height: 32px; }
.rr-dock-readout { flex: none; color: var(--color-muted); font: 400 13px/16px Figtree, system-ui, sans-serif; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rr-dock-readout b { color: var(--color-ink); font-weight: 600; }
.rr-dock-lane { position: relative; align-self: end; height: 64px; border-bottom: 1px solid var(--color-border); cursor: crosshair; touch-action: none; }
.rr-dock-lane:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 4px; }
.rr-dock-lane svg { display: block; width: 100%; height: 100%; }
@media (max-width: 600px) {
  .rr-dock { padding: 12px 12px 10px; }
  .rr-dock-head .rr-segment span { padding: 6px 8px; font-size: 12px; }
  .rr-dock-readout { display: none; }
}
.rr-map-puck { width: 16px; height: 16px; box-sizing: border-box; border: 3.5px solid ${MARKS.puckRing}; border-radius: 50%; background: ${MARKS.puckCore}; box-shadow: 0 0 0 7px color-mix(in srgb, ${MARKS.puckHalo.color} ${MARKS.puckHalo.opacity * 100}%, transparent); pointer-events: none; z-index: 3; }
.rr-map-readout { position: absolute; left: 50%; bottom: calc(100% + 11px); box-sizing: border-box; min-height: 46px; padding: 7px 10px; border-radius: 8px; background: var(--color-surface); box-shadow: 0 0 0 1px #1F1D1A24; color: var(--color-ink); font-family: Figtree, system-ui, sans-serif; font-variant-numeric: tabular-nums; text-align: center; white-space: nowrap; transform: translateX(calc(-50% + var(--rr-readout-shift, 0px))); }
.rr-map-puck[data-side="below"] .rr-map-readout { top: calc(100% + 11px); bottom: auto; }
.rr-map-readout-head { font-size: 12px; font-weight: 600; line-height: 16px; }
.rr-map-readout-detail { color: var(--color-muted); font-size: 11px; line-height: 16px; }
.rr-sketch-puck { position: absolute; inset: 0; pointer-events: none; }
.rr-sketch-puck .rr-map-puck { position: absolute; transform: translate(-50%, -50%); }
.rr-map-attribution:hover, .rr-map-attribution:focus-visible { color: var(--color-ink); text-decoration: underline; }
.rr-map-mark { box-sizing: border-box; border-radius: 50%; }
.rr-map-mark[data-kind="start"], .rr-map-mark[data-kind="finish"] { width: ${END_MARK_SIZE}px; height: ${END_MARK_SIZE}px; display: grid; place-items: center; }
.rr-map-mark[data-kind="start"] { background: ${MARKS.startFill}; border: 2.5px solid ${MARKS.startInk}; }
.rr-map-mark[data-kind="start"]::after { content: ""; width: 7px; height: 8.8px; background: ${MARKS.startInk}; clip-path: polygon(0 0, 100% 50%, 0 100%); transform: translateX(0.9px); }
.rr-map-mark[data-kind="finish"] { background: ${MARKS.finishFill}; border: 2.5px solid ${MARKS.finishInk}; }
.rr-map-mark[data-kind="finish"]::after { content: ""; width: 7px; height: 7px; border-radius: 1px; background: ${MARKS.finishInk}; }
.rr-map-mark[data-kind="distance"] { width: 17px; height: 17px; display: grid; place-items: center; background: ${MARKS.distanceFill}; border: 1px solid color-mix(in srgb, ${MARKS.distanceRing.color} ${MARKS.distanceRing.opacity * 100}%, transparent); color: ${MARKS.distanceNumber}; font: 600 11px/1 Figtree, system-ui, sans-serif; font-variant-numeric: tabular-nums; }
.rr-map-mark[data-kind="waypoint"] { width: 12px; height: 12px; background: var(--color-surface); border: 2.2px solid var(--color-deep-olive); cursor: grab; }
.rr-map-mark[data-kind="waypoint"][data-selected="true"] { width: 16px; height: 16px; border: 2.5px solid var(--color-deep-heather); box-shadow: 0 0 0 9px #C9A9C052; }
.rr-insert { position: absolute; inset: 0; pointer-events: none; }
.rr-insert svg { position: absolute; top: 0; left: 0; overflow: visible; }
.rr-insert-lines { width: 100%; height: 100%; }
.rr-insert-lines line { stroke: ${mapInsertHandle.ink}; stroke-width: 2; stroke-dasharray: 4 3; }
.rr-insert-handle { z-index: 4; width: 28px; height: 28px; margin: -14px 0 0 -14px; }
.rr-insert-halo { fill: ${mapInsertHandle.halo.color}; fill-opacity: ${mapInsertHandle.halo.opacity}; }
.rr-insert-disc { fill: ${mapInsertHandle.fill}; stroke: ${mapInsertHandle.ink}; stroke-width: 2; }
.rr-insert-plus { fill: none; stroke: ${mapInsertHandle.ink}; stroke-width: 1.6; stroke-linecap: round; }
.rr-sketch-ground[data-insert="hover"], [data-insert="hover"] .maplibregl-canvas-container { cursor: grab; }
.rr-sketch-ground[data-insert="drag"], [data-insert="drag"] .maplibregl-canvas-container { cursor: grabbing; }
[data-insert="hover"] .rr-map-puck { border-color: transparent; background: transparent; box-shadow: none; }
[data-insert="drag"] .rr-map-puck { visibility: hidden; }
.rr-sketch { position: relative; height: 100%; overflow: hidden; }
.rr-sketch-ground { position: absolute; inset: 0; background-color: var(--color-paper); background-image: linear-gradient(to right, #E3D8C6 1px, transparent 1px), linear-gradient(to bottom, #E3D8C6 1px, transparent 1px); cursor: crosshair; touch-action: none; user-select: none; }
.rr-sketch-ground .rr-map-mark { position: absolute; transform: translate(-50%, -50%); }
.maplibregl-map { overflow: hidden; font: 400 12px/16px Figtree, system-ui, sans-serif; -webkit-tap-highlight-color: transparent; }
.maplibregl-canvas-container { width: 100%; height: 100%; }
.maplibregl-canvas { position: absolute; left: 0; top: 0; }
.maplibregl-canvas-container.maplibregl-interactive { cursor: grab; user-select: none; }
.maplibregl-canvas-container.maplibregl-interactive:active { cursor: grabbing; }
.maplibregl-canvas-container.maplibregl-touch-zoom-rotate, .maplibregl-canvas-container.maplibregl-touch-zoom-rotate .maplibregl-canvas { touch-action: pan-x pan-y; }
.maplibregl-canvas-container.maplibregl-touch-drag-pan, .maplibregl-canvas-container.maplibregl-touch-drag-pan .maplibregl-canvas { touch-action: pinch-zoom; }
.maplibregl-canvas-container.maplibregl-touch-zoom-rotate.maplibregl-touch-drag-pan, .maplibregl-canvas-container.maplibregl-touch-zoom-rotate.maplibregl-touch-drag-pan .maplibregl-canvas { touch-action: none; }
.maplibregl-canvas-container.maplibregl-touch-drag-pan.maplibregl-cooperative-gestures, .maplibregl-canvas-container.maplibregl-touch-drag-pan.maplibregl-cooperative-gestures .maplibregl-canvas { touch-action: pan-x pan-y; }
.maplibregl-marker { position: absolute; top: 0; left: 0; will-change: transform; }
.maplibregl-cooperative-gesture-screen { position: absolute; inset: 0; z-index: 3; display: flex; align-items: center; justify-content: center; padding: 16px; background: #1F1D1A66; color: var(--color-paper); font: 500 14px/20px Figtree, system-ui, sans-serif; text-align: center; opacity: 0; pointer-events: none; transition: opacity 1s ease 1s; }
.maplibregl-cooperative-gesture-screen.maplibregl-show { opacity: 1; transition: opacity 0.05s; }
.maplibregl-cooperative-gesture-screen .maplibregl-mobile-message { display: none; }
@media (hover: none), (pointer: coarse) {
  .maplibregl-cooperative-gesture-screen .maplibregl-desktop-message { display: none; }
  .maplibregl-cooperative-gesture-screen .maplibregl-mobile-message { display: block; }
}
@media (prefers-reduced-motion: reduce) {
  .maplibregl-cooperative-gesture-screen, .maplibregl-cooperative-gesture-screen.maplibregl-show { transition: none; }
}
`;

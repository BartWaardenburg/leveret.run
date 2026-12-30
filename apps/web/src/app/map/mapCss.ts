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

import { mapRouteThemes } from "@leveret/tokens/mapTheme";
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
.rr-map[data-state="failed"] .rr-map-canvas { display: none; }
.rr-map[data-state="live"] .rr-map-canvas { background: var(--color-paper); }
.rr-map[data-frame="review"] .rr-map-canvas { border-radius: 8px; }
@media (max-width: 600px) {
  .rr-map[data-frame="review"][data-state="live"] { height: 220px; }
  .rr-map[data-frame="review"][data-state="live"] .rr-map-fallback { display: none; }
}
.rr-map-zoom { position: absolute; top: 10px; right: 10px; z-index: 2; display: flex; flex-direction: column; gap: 6px; }
.rr-map-zoom button { width: 34px; height: 34px; display: grid; place-items: center; padding: 0; border: 0; border-radius: 8px; background: var(--color-surface); color: var(--color-ink); box-shadow: ${BUTTON_SHADOW}; font: 600 16px/1 Figtree, system-ui, sans-serif; cursor: pointer; }
.rr-map-zoom button:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-map-scale { position: absolute; left: 10px; bottom: 8px; z-index: 2; display: flex; flex-direction: column; gap: 2px; color: var(--color-muted); ${MICRO} font-variant-numeric: tabular-nums; pointer-events: none; }
.rr-map-scale span { display: block; height: 4px; border: 1.5px solid var(--color-ink); border-top: 0; }
.rr-map-attribution { position: absolute; right: 8px; bottom: 6px; z-index: 2; padding: 1px 4px; border-radius: 3px; background: #FCF7EECC; color: var(--color-label); font: 400 11px/12px Figtree, system-ui, sans-serif; text-decoration: none; }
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

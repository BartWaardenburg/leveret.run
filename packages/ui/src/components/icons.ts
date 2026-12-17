/**
 * The line icons of the interface: one plain mark per metric and per page
 * (DESIGN.md: an icon and a plain name for each metric). Each icon is a
 * 24-unit stroke drawing in the current text colour, hidden from assistive
 * technology because a text label always sits next to it.
 */
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import type { Html } from "effect/ui/html";

/** The names of the icons. */
export const IconName = Schema.Literals([
  "runs",
  "import",
  "fitness",
  "watch",
  "signOut",
  "distance",
  "time",
  "power",
  "heartRate",
  "pace",
  "target",
  "load",
  "calendar",
  "form",
  "search",
  "route",
  "elevation",
  "sync",
  "check",
  "passkey",
  "signIn",
  "prepare",
  "plan",
  "settings",
  "trash",
  "edit",
  "plus",
  "download",
  "restore",
  "trim",
  "device",
]);

export type IconName = typeof IconName.Type;

/** The SVG path data of each icon, on a 24 by 24 grid. */
const ICON_PATHS: Readonly<Record<IconName, ReadonlyArray<string>>> = {
  runs: ["M8 6h12", "M8 12h12", "M8 18h12", "M4 6h.01", "M4 12h.01", "M4 18h.01"],
  import: ["M12 15V3", "M7 8l5-5 5 5", "M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"],
  fitness: ["M4 20V10", "M10 20V4", "M16 20v-7", "M22 20H2"],
  watch: [
    "M8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z",
    "M9 6l.6-3h4.8l.6 3",
    "M9 18l.6 3h4.8l.6-3",
    "M12 10v2l1.5 1",
  ],
  signOut: ["M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4", "M16 17l5-5-5-5", "M21 12H9"],
  distance: ["M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z", "M8 17h6a4 4 0 0 0 0-8H10a4 4 0 0 1 0-8h8"],
  time: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 6v6l4 2"],
  power: ["M13 2L4 14h7l-1 8 9-12h-7l1-8z"],
  heartRate: ["M19.5 13.6L12 21l-7.5-7.4A5 5 0 0 1 12 6.5a5 5 0 0 1 7.5 7.1z"],
  pace: ["M12 14l4-4", "M3.3 19a10 10 0 1 1 17.4 0"],
  target: [
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z",
    "M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z",
    "M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  ],
  load: ["M5 21v-6", "M12 21V9", "M19 21V3"],
  calendar: [
    "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z",
    "M16 3v4",
    "M8 3v4",
    "M3 11h18",
  ],
  form: ["M3 12h4l3-8 4 16 3-8h4"],
  search: ["M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z", "M20 20l-4-4"],
  route: [
    "M6 19c0-5 12-3.5 12-9S11 6 11 4",
    "M6 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    "M11 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  ],
  elevation: ["M3 19l6-9 4 5 3-4 5 8z"],
  sync: [
    "M20 11a8 8 0 0 0-14.3-4.9L4 8",
    "M4 4v4h4",
    "M4 13a8 8 0 0 0 14.3 4.9L20 16",
    "M20 20v-4h-4",
  ],
  check: ["M5 12.5l4.5 4.5L19 7.5"],
  passkey: ["M8 14a5 5 0 1 0 0-10 5 5 0 0 0 0 10z", "M12 12l8 8", "M17 17l2-2", "M15 15l1.5-1.5"],
  signIn: ["M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4", "M10 17l5-5-5-5", "M15 12H3"],
  prepare: ["M12 3l9 5-9 5-9-5 9-5z", "M3 13l9 5 9-5", "M3 17.5l9 5 9-5"],
  plan: ["M5 21V4", "M5 4h11l-2 4 2 4H5"],
  settings: [
    "M4 7h10",
    "M18 7h2",
    "M16 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    "M4 17h4",
    "M12 17h8",
    "M10 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  ],
  trash: ["M4 7h16", "M10 11v6", "M14 11v6", "M6 7l1 13h10l1-13", "M9 7V4h6v3"],
  edit: ["M4 20h4L19 9l-4-4L4 16v4z", "M13.5 6.5l4 4"],
  plus: ["M12 5v14", "M5 12h14"],
  download: ["M12 3v12", "M7 10l5 5 5-5", "M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"],
  restore: ["M3 12a9 9 0 1 0 3-6.7", "M3 4v5h5"],
  trim: ["M5 4v16", "M19 4v16", "M9 12h6", "M11 10l-2 2 2 2", "M13 10l2 2-2 2"],
  device: ["M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z", "M11 18h2"],
};

/** An SVG element of a view. */
export type Svg<M> = Html.SvgElement<M, never, SVGSVGElement, "svg">;

/** One icon at `size` pixels in the current text colour. */
export const icon = <M>(h: Html.H<M>, name: IconName, size = 16): Svg<M> =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      width: String(size),
      height: String(size),
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.9",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
      "data-icon": name,
    })
    .style({ flex: "none" })
    .children(Arr.map(ICON_PATHS[name], (d) => h.path.key(d).attr("d", d)));

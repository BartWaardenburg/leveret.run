/** The colour lenses on a review map: the picker and the legend of the chosen lens. */
import type { RouteLens } from "@leveret/tokens/mapTheme";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import type { Html } from "effect/ui/html";
import { segments } from "./segments.ts";

/** The lenses. `satisfies` keeps each one a lens of the tokens. */
export const RouteLensSchema = Schema.Literals([
  "target",
  "power",
  "pace",
  "heartRate",
  "grade",
] as const satisfies ReadonlyArray<RouteLens>);

const LENS_NAMES: Readonly<Record<RouteLens, string>> = {
  target: "Target",
  power: "Power",
  pace: "Pace",
  heartRate: "Heart rate",
  grade: "Grade",
};

/**
 * The legend of a lens. `names` has a colour with its name for each step.
 * `scale` has the colours from low to high, and the values between them.
 */
export const LensLegend = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("names"),
    steps: Schema.Array(
      Schema.Struct({ name: Schema.String, color: Schema.String, dashed: Schema.Boolean }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("scale"),
    colors: Schema.Array(Schema.String),
    values: Schema.Array(Schema.String),
    unit: Schema.String,
  }),
]);
export type LensLegend = typeof LensLegend.Type;

const swatch = <M>(h: Html.H<M>, color: string, dashed: boolean) =>
  h.i
    .key(`swatch-${color}`)
    .attrs({ "aria-hidden": "true", "data-dashed": dashed ? "true" : "false" })
    .style({ color });

const legendParts = <M>(h: Html.H<M>, legend: LensLegend) =>
  legend.kind === "names"
    ? Arr.map(legend.steps, ({ color, dashed, name }) =>
        h.span.key(name).children(swatch(h, color, dashed), name),
      )
    : [
        ...Arr.flatMap(legend.colors, (color, index) => {
          const value = legend.values[index];
          return [
            swatch(h, color, false),
            ...(value === undefined ? [] : [h.b.key(`value-${index}`).children(value)]),
          ];
        }),
        h.small.key("unit").children(legend.unit),
      ];

/** The picker, for a run with two lenses or more, and the legend of the chosen lens. */
export const lensPanel = <M>(
  h: Html.H<M>,
  {
    legend,
    lens,
    lenses,
    message,
  }: {
    readonly lens: RouteLens;
    readonly lenses: ReadonlyArray<RouteLens>;
    readonly legend: LensLegend;
    readonly message: (lens: RouteLens) => M;
  },
): Html.Element<M, never, Html.Events, HTMLDivElement, "div"> =>
  h.div
    .key("lens")
    .class("rr-map-lens")
    .children(
      lenses.length < 2
        ? null
        : segments(h, {
            label: "Route colour",
            options: Arr.map(lenses, (value) => ({ value, name: LENS_NAMES[value] })),
            chosen: lens,
            message,
          }),
      h.div
        .class("rr-map-legend")
        .attrs({
          role: "group",
          "aria-label": `${LENS_NAMES[lens]} legend`,
          "data-kind": legend.kind,
        })
        .children(legendParts(h, legend)),
    );

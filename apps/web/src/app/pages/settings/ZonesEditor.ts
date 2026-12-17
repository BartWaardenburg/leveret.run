import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { numberText } from "../../format.ts";
import { ariaFlag, cardHeading, headCell, numberCell } from "../../view.ts";
import {
  type BoundaryUnit,
  boundaryPct,
  boundaryProblems,
  boundaryText,
  type CustomZone,
  customZones,
  DEFAULT_BOUNDARIES,
} from "../../zoneEditor.ts";

const Unit = Schema.Literals(["pct", "watts"]);

const ZonesMessage = UiSchema.TaggedEnum({
  ChoseUnit: { unit: Unit },
  EditedBoundary: { index: Schema.Int, text: Schema.String },
  ResetDefaults: {},
  Discarded: {},
  Saved: {},
});

type ZonesMessage = typeof ZonesMessage.Type;

/** The fields of the boundaries in `unit`. */
const draftOf = (
  boundaries: ReadonlyArray<number>,
  unit: BoundaryUnit,
  cpWatts: number,
): ReadonlyArray<string> => Arr.map(boundaries, (pct) => boundaryText(pct, unit, cpWatts));

/** The boundaries of the fields in percent of CP, `null` for a field that is not a number. */
const parsed = (
  draft: ReadonlyArray<string>,
  unit: BoundaryUnit,
  cpWatts: number,
): ReadonlyArray<number | null> => Arr.map(draft, (text) => boundaryPct(text, unit, cpWatts));

/** The boundaries of the fields when all are valid, else `null`. */
const validBoundaries = (
  draft: ReadonlyArray<string>,
  unit: BoundaryUnit,
  cpWatts: number,
): ReadonlyArray<number> | null => {
  const values = parsed(draft, unit, cpWatts);
  return Arr.every(boundaryProblems(values), (problem) => problem === null)
    ? Arr.map(values, (value) => value ?? 0)
    : null;
};

/**
 * `true` when the fields differ from the saved boundaries, both written in
 * the unit of the fields, so a change of the unit alone changes nothing.
 */
const draftChanged = (
  draft: ReadonlyArray<string>,
  saved: ReadonlyArray<number>,
  unit: BoundaryUnit,
  cpWatts: number,
): boolean => {
  const savedDraft = draftOf(saved, unit, cpWatts);
  return Arr.some(draft, (text, index) => {
    const value = boundaryPct(text, unit, cpWatts);
    const before = boundaryPct(savedDraft[index] ?? "", unit, cpWatts);
    return value === null || before === null || value !== before;
  });
};

/** The name of the boundary between zone `index` and the zone above it, such as `Z1 to Z2`. */
const boundaryName = (index: number): string => `Z${index + 1} to Z${index + 2}`;

/** The other unit of a boundary, such as `206 W` beside a field in percent of CP. */
const otherUnit = (pct: number | null, unit: BoundaryUnit, cpWatts: number | null): string => {
  if (pct === null) {
    return "-";
  }
  if (unit === "watts") {
    return `${numberText(pct, 1)}% CP`;
  }
  return cpWatts === null ? "-" : `${numberText((pct / 100) * cpWatts)} W`;
};

/** One boundary field with its other unit and its problem. */
const boundaryField = (
  h: Html.H<ZonesMessage>,
  index: number,
  text: string,
  pct: number | null,
  problem: string | null,
  unit: BoundaryUnit,
  cpWatts: number | null,
) => {
  const id = `zone-boundary-${index}`;
  return h.div
    .key(String(index))
    .class("rr-zone-field")
    .children(
      h.label.attr("for", id).children(boundaryName(index)),
      h.div.class("rr-zone-input").children(
        h.input
          .class("rr-input")
          .attrs({
            id,
            type: "number",
            inputmode: "decimal",
            min: "0",
            step: unit === "pct" ? "0.5" : "1",
            "aria-invalid": ariaFlag(problem !== null),
            "aria-describedby": `${id}-unit${problem === null ? "" : ` ${id}-problem`}`,
          })
          .value(text)
          .on("input", ({ value }) => ZonesMessage.EditedBoundary({ index, text: value })),
        h.span.class("rr-zone-unit").children(unit === "pct" ? "% CP" : "W"),
      ),
      h.span
        .class("rr-muted", "rr-zone-other")
        .attr("id", `${id}-unit`)
        .children(otherUnit(pct, unit, cpWatts)),
      problem === null
        ? null
        : h.span.class("rr-alert", "rr-zone-problem").attr("id", `${id}-problem`).children(problem),
    );
};

/** The zone table of custom boundaries: each zone in percent of CP and in watts. */
const zoneTable = (h: Html.H<ZonesMessage>, zones: ReadonlyArray<CustomZone>, hasCp: boolean) =>
  h.div.class("rr-table-wrap").children(
    h.table
      .class("rr-table")
      .attr("aria-label", "Power zones")
      .children(
        h.thead(
          h.tr(
            headCell(h, "Zone", false),
            headCell(h, "Name", false),
            headCell(h, "% CP", true),
            headCell(h, "Watts", true),
          ),
        ),
        h.tbody(
          Arr.map(zones, (zone) =>
            h.tr
              .key(zone.id)
              .children(
                h.td.class("rr-strong").children(zone.id),
                h.td(zone.name),
                numberCell(
                  h,
                  zone.maxPct === null
                    ? `> ${numberText(zone.minPct, 1)}`
                    : `${numberText(zone.minPct, 1)} to ${numberText(zone.maxPct, 1)}`,
                ),
                numberCell(
                  h,
                  !hasCp
                    ? "-"
                    : zone.maxWatts === null
                      ? `> ${numberText(zone.minWatts)}`
                      : `${numberText(zone.minWatts)} to ${numberText(zone.maxWatts)}`,
                  true,
                ),
              ),
          ),
        ),
      ),
  );

/**
 * The power zones with an editor of the four boundaries between them. The
 * runner types each boundary in percent of CP or in watts and sees the
 * other unit beside it. The editor checks that the boundaries ascend and
 * that each zone is at least 5% CP wide. The API stores no custom zones,
 * so a save keeps the boundaries for this visit of the settings.
 */
export const ZonesEditor = Html.component({
  name: "ZonesEditor",
  props: Schema.Struct({ cpWatts: Schema.NullOr(Schema.Finite) }),
  model: Schema.Struct({
    saved: Schema.Array(Schema.Finite),
    draft: Schema.Array(Schema.String),
    unit: Unit,
    status: Schema.NullOr(Schema.String),
  }),
  message: ZonesMessage,
}).make({
  init: () => ({
    saved: DEFAULT_BOUNDARIES,
    draft: draftOf(DEFAULT_BOUNDARIES, "pct", 0),
    unit: "pct",
    status: null,
  }),
  update: {
    ChoseUnit: ($, { unit }) => {
      const cp = $.props.cpWatts ?? 0;
      if (unit === $.model.unit || (unit === "watts" && cp <= 0)) {
        return $.evolve({});
      }
      const draft = Arr.map($.model.draft, (text) => {
        const pct = boundaryPct(text, $.model.unit, cp);
        return pct === null ? text : boundaryText(pct, unit, cp);
      });
      return $.evolve({ unit, draft });
    },
    EditedBoundary: ($, { index, text }) =>
      $.evolve({
        draft: Arr.map($.model.draft, (value, at) => (at === index ? text : value)),
        status: null,
      }),
    ResetDefaults: ($) =>
      $.evolve({
        draft: draftOf(DEFAULT_BOUNDARIES, $.model.unit, $.props.cpWatts ?? 0),
        status: null,
      }),
    Discarded: ($) =>
      $.evolve({
        draft: draftOf($.model.saved, $.model.unit, $.props.cpWatts ?? 0),
        status: null,
      }),
    Saved: ($) => {
      const boundaries = validBoundaries($.model.draft, $.model.unit, $.props.cpWatts ?? 0);
      return boundaries === null
        ? $.evolve({})
        : $.evolve({ saved: boundaries, status: "Zones saved for this session." });
    },
  },
  view: (h, model) => {
    const cp = h.props.cpWatts;
    const cpWatts = cp ?? 0;
    const values = parsed(model.draft, model.unit, cpWatts);
    const problems = boundaryProblems(values);
    const valid = validBoundaries(model.draft, model.unit, cpWatts);
    const changed = draftChanged(model.draft, model.saved, model.unit, cpWatts);
    const zones = customZones(valid ?? model.saved, cpWatts);
    return h.section
      .class("rr-card", "rr-card-pad")
      .attr("aria-label", "Power zones")
      .children(
        h.div
          .class("rr-card-head")
          .children(
            cardHeading(h, "Power zones"),
            h.span.class("rr-muted").children(cp === null ? "No CP" : `CP ${numberText(cp)} W`),
          ),
        zoneTable(h, zones, cp !== null),
        h.form
          .class("rr-zone-editor")
          .attrs({ "aria-label": "Zone boundaries", novalidate: "" })
          .on("submit", () => ZonesMessage.Saved())
          .children(
            h.div.class("rr-zone-head").children(
              h.h3("Boundaries"),
              h.div
                .class("rr-tabs")
                .attrs({ role: "group", "aria-label": "Boundary unit" })
                .children(
                  Arr.map(
                    [
                      ["pct", "% CP"],
                      ["watts", "W"],
                    ] as const,
                    ([unit, label]) =>
                      h.button
                        .key(unit)
                        .class("rr-tab")
                        .attrs({ type: "button", "aria-pressed": ariaFlag(model.unit === unit) })
                        .disabled(unit === "watts" && cp === null)
                        .on("click", ZonesMessage.ChoseUnit({ unit }))
                        .children(label),
                  ),
                ),
            ),
            h.div
              .class("rr-zone-fields")
              .children(
                Arr.map(model.draft, (text, index) =>
                  boundaryField(
                    h,
                    index,
                    text,
                    values[index] ?? null,
                    problems[index] ?? null,
                    model.unit,
                    cp,
                  ),
                ),
              ),
            h.div.class("rr-form-actions").children(
              h.button
                .attr("type", "submit")
                .class("rr-button")
                .disabled(valid === null || !changed)
                .children("Save"),
              h.button
                .attr("type", "button")
                .class("rr-button", "rr-button-quiet")
                .disabled(!changed)
                .on("click", ZonesMessage.Discarded())
                .children("Discard"),
              h.button
                .attr("type", "button")
                .class("rr-button", "rr-button-quiet")
                .on("click", ZonesMessage.ResetDefaults())
                .children("Reset to defaults"),
            ),
            h.p
              .class("rr-muted")
              .attr("data-zone-policy", "")
              .style({ margin: "0" })
              .children("Applies to this session only. Past reviews keep their zones."),
            model.status === null
              ? null
              : h.p
                  .attr("role", "status")
                  .class("rr-status")
                  .style({ margin: "0" })
                  .children(model.status),
          ),
      );
  },
});

import * as Arr from "effect/Array";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { UiAtom, UiSchema } from "effect/ui";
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

/**
 * The saved boundaries of each user in percent of CP. The App holds the
 * registry, so the boundaries stay while the runner moves between pages and
 * end with the browser session.
 */
const savedZonesAtom = Atom.family((_userId: string) =>
  Atom.make<ReadonlyArray<number>>(DEFAULT_BOUNDARIES).pipe(Atom.keepAlive),
);

const SavedZones = UiAtom.family(savedZonesAtom, {
  name: "SavedZones",
  schema: Schema.Array(Schema.Finite),
});

/** No typed text: each field shows its boundary in the unit of the fields. */
const NO_TEXTS: ReadonlyArray<string | null> = Arr.map(DEFAULT_BOUNDARIES, () => null);

/**
 * The boundaries of the fields in percent of CP: the draft, or the saved
 * boundaries while the runner changed nothing. `null` for a field whose
 * text is not a number.
 */
const draftBoundaries = (
  draft: ReadonlyArray<number | null> | null,
  saved: ReadonlyArray<number>,
): ReadonlyArray<number | null> => draft ?? saved;

/** The boundaries when all are valid, else `null`. */
const validBoundaries = (values: ReadonlyArray<number | null>): ReadonlyArray<number> | null =>
  Arr.every(boundaryProblems(values), (problem) => problem === null)
    ? Arr.map(values, (value) => value ?? 0)
    : null;

/** `true` when a boundary of the draft differs from the saved boundary. */
const draftChanged = (
  draft: ReadonlyArray<number | null> | null,
  saved: ReadonlyArray<number>,
): boolean =>
  draft !== null && Arr.some(draft, (value, index) => value === null || value !== saved[index]);

/**
 * The text of a field: the text that the runner typed in the current unit,
 * else the boundary written in that unit.
 */
const fieldText = (
  typed: string | null | undefined,
  pct: number | null | undefined,
  unit: BoundaryUnit,
  cpWatts: number,
): string => typed ?? (pct === null || pct === undefined ? "" : boundaryText(pct, unit, cpWatts));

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
  h.div
    .class("rr-table-wrap")
    .attrs({ tabindex: "0", role: "region", "aria-label": "Power zones" })
    .children(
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
 * that each zone is at least 5% CP wide. The draft keeps each boundary in
 * percent of CP, so a change of the unit changes no boundary. The API
 * stores no custom zones, so a save keeps the boundaries for the browser
 * session.
 */
export const ZonesEditor = Html.component({
  name: "ZonesEditor",
  props: Schema.Struct({ userId: Schema.String, cpWatts: Schema.NullOr(Schema.Finite) }),
  model: Schema.Struct({
    draft: Schema.NullOr(Schema.Array(Schema.NullOr(Schema.Finite))),
    texts: Schema.Array(Schema.NullOr(Schema.String)),
    unit: Unit,
    status: Schema.NullOr(Schema.String),
  }),
  message: ZonesMessage,
  reads: { saved: { owner: SavedZones, select: (_model, props) => props.userId } },
}).make({
  init: () => ({ draft: null, texts: NO_TEXTS, unit: "pct", status: null }),
  update: {
    ChoseUnit: ($, { unit }) => {
      const cp = $.props.cpWatts ?? 0;
      if (unit === $.model.unit || (unit === "watts" && cp <= 0)) {
        return $.evolve({});
      }
      const values = draftBoundaries($.model.draft, $.reads.saved);
      return $.evolve({
        unit,
        texts: Arr.map($.model.texts, (text, index) =>
          values[index] === null || values[index] === undefined ? text : null,
        ),
      });
    },
    EditedBoundary: ($, { index, text }) => {
      const pct = boundaryPct(text, $.model.unit, $.props.cpWatts ?? 0);
      return $.evolve({
        draft: Arr.map(draftBoundaries($.model.draft, $.reads.saved), (value, at) =>
          at === index ? pct : value,
        ),
        texts: Arr.map($.model.texts, (value, at) => (at === index ? text : value)),
        status: null,
      });
    },
    ResetDefaults: ($) => $.evolve({ draft: DEFAULT_BOUNDARIES, texts: NO_TEXTS, status: null }),
    Discarded: ($) => $.evolve({ draft: null, texts: NO_TEXTS, status: null }),
    Saved: ($) => {
      const boundaries = validBoundaries(draftBoundaries($.model.draft, $.reads.saved));
      return boundaries === null
        ? $.evolve({})
        : $.evolve({
            draft: null,
            texts: NO_TEXTS,
            status: "Zones saved for this session.",
          }).run(SavedZones.set($.props.userId, boundaries));
    },
  },
  view: (h, model) => {
    const cp = h.props.cpWatts;
    const cpWatts = cp ?? 0;
    const saved = h.reads.saved;
    const values = draftBoundaries(model.draft, saved);
    const problems = boundaryProblems(values);
    const valid = validBoundaries(values);
    const changed = draftChanged(model.draft, saved);
    const zones = customZones(valid ?? saved, cpWatts);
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
                Arr.map(values, (pct, index) =>
                  boundaryField(
                    h,
                    index,
                    fieldText(model.texts[index], pct, model.unit, cpWatts),
                    pct,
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

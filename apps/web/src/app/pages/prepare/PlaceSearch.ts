/**
 * The place search of the route builder, as Paper M1-03 draws it: a combobox
 * at the top left of the live map. A choice moves the camera and adds no
 * waypoint. The search starts 200 ms after the last key. Coordinates such as
 * `52.12, 5.87` need no request.
 */
import { MapPlace } from "@leveret/contract/Maps";
import { icon } from "@leveret/ui/components/icons";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { LeveretClient, withAnswerLimit } from "../../leveret.ts";
import {
  coordinateOption,
  nearText,
  placeOption,
  type PlaceOption,
  placeQuery,
} from "./placeText.ts";

/** The wait after the last key before the request. */
const SEARCH_DELAY = "200 millis";

/** The highest number of rows. */
const MAX_ROWS = 6;

const LIST_ID = "rr-place-list";

const optionId = (index: number): string => `rr-place-option-${index}`;

const INPUT_REF = Html.ref("PlaceSearchInput", "input");

const ACTIVE_REF = Html.ref("PlaceSearchActive", "div");

/** The last answer of the API for the text. */
const Answer = UiSchema.TaggedEnum({
  None: {},
  Found: { places: Schema.Array(MapPlace) },
  Failed: {},
});

/** The list under the field. `active` is the row that Enter chooses, or `null` while an answer is due. */
const List = UiSchema.TaggedEnum({
  Closed: {},
  Open: { active: Schema.NullOr(Schema.Int) },
});

const PlaceSearchModel = Schema.Struct({
  text: Schema.String,
  /** The number of the last text. An answer for an earlier text does not count. */
  seq: Schema.Int,
  answer: Answer,
  list: List,
});
type PlaceSearchModel = typeof PlaceSearchModel.Type;

const PlaceSearchMessage = UiSchema.TaggedEnum({
  Typed: { text: Schema.String },
  Answered: { seq: Schema.Int, answer: Answer },
  Moved: { by: Schema.Literals([-1, 1]) },
  /** A press on a row. It exists to keep the focus in the field. */
  PressedRow: {},
  Chose: { index: Schema.Int, touch: Schema.Boolean },
  Escaped: {},
  Left: {},
});
type PlaceSearchMessage = typeof PlaceSearchMessage.Type;

const PlaceSearchEvents = UiSchema.TaggedEnum({
  /** The runner chose a place or coordinates. */
  PlaceChosen: { lon: Schema.Finite, lat: Schema.Finite, zoom: Schema.Finite },
});

/** Waits `SEARCH_DELAY`, then asks `GET /map/places`. A new search stops the one before it. */
class SearchPlaces extends Command.Service<SearchPlaces>()("leveret/SearchPlaces", {
  args: { seq: Schema.Int, query: Schema.String, near: Schema.NullOr(Schema.String) },
  success: PlaceSearchMessage,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ seq, query, near }) =>
        client.map
          .places({ query: { q: query, limit: MAX_ROWS, ...(near === null ? {} : { near }) } })
          .pipe(
            withAnswerLimit(),
            Effect.map(({ places }) => Answer.Found({ places: Arr.take(places, MAX_ROWS) })),
            Effect.orElseSucceed(() => Answer.Failed()),
            Effect.map((answer) => PlaceSearchMessage.Answered({ seq, answer })),
            Effect.delay(SEARCH_DELAY),
          );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The rows for the text: its coordinates, or the places of the last answer. */
const optionsOf = ({ answer, text }: PlaceSearchModel): ReadonlyArray<PlaceOption> => {
  const coordinates = coordinateOption(text);
  return coordinates === null
    ? answer._tag === "Found"
      ? Arr.map(answer.places, placeOption)
      : []
    : [coordinates];
};

/** The text under the field when an open list has no rows, or `""`. */
const noteOf = (model: PlaceSearchModel): string => {
  if (model.list._tag === "Closed" || optionsOf(model).length > 0) {
    return "";
  }
  switch (model.answer._tag) {
    case "Found":
      return "No place found";
    case "Failed":
      return "Search unavailable";
    case "None":
      return "";
  }
};

/** The row that Enter chooses, or `null`. Coordinates need no open list. */
const enterIndex = (model: PlaceSearchModel): number | null =>
  model.list._tag === "Open" ? model.list.active : coordinateOption(model.text) === null ? null : 0;

/** The message of a key in the field, or `undefined` for a key that the field handles. */
const fieldKey =
  (model: PlaceSearchModel) =>
  ({ composing, key }: { readonly composing: boolean; readonly key: string }) => {
    if (composing) {
      return undefined;
    }
    switch (key) {
      case "ArrowDown":
        return PlaceSearchMessage.Moved({ by: 1 });
      case "ArrowUp":
        return PlaceSearchMessage.Moved({ by: -1 });
      case "Enter": {
        const index = enterIndex(model);
        return index === null ? undefined : PlaceSearchMessage.Chose({ index, touch: false });
      }
      case "Escape":
        return model.text === "" ? undefined : PlaceSearchMessage.Escaped();
      default:
        return undefined;
    }
  };

/** The row after a step from `active`. The ends of the list join. */
const stepRow = (active: number | null, by: -1 | 1, count: number): number =>
  active === null ? (by === 1 ? 0 : count - 1) : (active + by + count) % count;

/** One row of the list. A press on it leaves the focus in the field. */
const optionRow = (
  h: Html.H<PlaceSearchMessage>,
  { detail, name }: PlaceOption,
  index: number,
  active: boolean,
) => {
  const row = h.div
    .key(optionId(index))
    .class("rr-place-option")
    .attrs({ id: optionId(index), role: "option", "aria-selected": active ? "true" : "false" })
    .on("mousedown", PlaceSearchMessage.PressedRow(), { preventDefault: true })
    .on("click", ({ pointerType }) =>
      PlaceSearchMessage.Chose({ index, touch: pointerType === "touch" }),
    )
    .children(h.b(name), h.span(detail));
  return active ? row.ref(ACTIVE_REF) : row;
};

/** The search field over the live map with its list of places. `near` puts the places near the camera first. */
export const PlaceSearch = Html.component({
  name: "PlaceSearch",
  props: Schema.Struct({
    near: Schema.Struct({ lat: Schema.Finite, lon: Schema.Finite }),
  }),
  model: PlaceSearchModel,
  message: PlaceSearchMessage,
  events: PlaceSearchEvents,
  restore: (model) => ({ ...model, list: List.Closed() }),
})
  .make({
    init: () => ({ text: "", seq: 0, answer: Answer.None(), list: List.Closed() }),
    update: {
      Typed: ($, { text }) => {
        const { answer } = $.model;
        const seq = $.model.seq + 1;
        const query = placeQuery(text);
        if (query === null) {
          const list = coordinateOption(text) === null ? List.Closed() : List.Open({ active: 0 });
          return $.evolve({
            text,
            seq,
            answer: () => Answer.None(),
            list: () => list,
          }).run(Command.interrupt(SearchPlaces));
        }
        // The earlier rows stay until the new answer, so the list does not flicker.
        const hasRows = answer._tag === "Found" && answer.places.length > 0;
        return $.evolve({
          text,
          seq,
          answer: () => (hasRows ? answer : Answer.None()),
          list: () => List.Open({ active: null }),
        }).run(SearchPlaces.make({ seq, query, near: nearText($.props.near) }));
      },
      Answered: ($, { answer, seq }) => {
        if (seq !== $.model.seq) {
          return $.evolve({});
        }
        const active = answer._tag === "Found" && answer.places.length > 0 ? 0 : null;
        const { list } = $.model;
        return $.evolve({
          answer: () => answer,
          list: () => (list._tag === "Open" ? List.Open({ active }) : list),
        });
      },
      Moved: ($, { by }) => {
        const count = optionsOf($.model).length;
        if (count === 0) {
          return $.evolve({});
        }
        const { list } = $.model;
        const active = stepRow(list._tag === "Open" ? list.active : null, by, count);
        return $.evolve({ list: () => List.Open({ active }) }).run(
          HtmlCommand.scrollIntoView(ACTIVE_REF, () => Component.noop, { block: "nearest" }),
        );
      },
      PressedRow: ($) => $.evolve({}),
      Chose: ($, { index, touch }) => {
        const option = optionsOf($.model)[index];
        if (option === undefined) {
          return $.evolve({});
        }
        const { lat, lon, name, zoom } = option;
        return $.evolve({ text: name, seq: $.model.seq + 1, list: () => List.Closed() })
          .emit(PlaceSearchEvents.PlaceChosen({ lon, lat, zoom }))
          .run(
            Command.interrupt(SearchPlaces),
            // The keyboard of a phone covers the map. With a mouse or keys, the next text replaces the name.
            touch
              ? HtmlCommand.blur(INPUT_REF, () => Component.noop)
              : HtmlCommand.select(INPUT_REF, () => Component.noop),
          );
      },
      Escaped: ($) =>
        $.model.list._tag === "Open" && (optionsOf($.model).length > 0 || noteOf($.model) !== "")
          ? $.evolve({ list: () => List.Closed() })
          : $.evolve({
              text: "",
              seq: $.model.seq + 1,
              answer: () => Answer.None(),
              list: () => List.Closed(),
            }).run(Command.interrupt(SearchPlaces)),
      Left: ($) => $.evolve({ list: () => List.Closed() }),
    },
    view: (h, model) => {
      const options = optionsOf(model);
      const active = model.list._tag === "Open" ? model.list.active : null;
      const open = model.list._tag === "Open" && options.length > 0;
      return h.div.class("rr-place-search").children(
        h.label.class("rr-place-field").children(
          icon(h, "search", 14),
          h.span.class("rr-visually-hidden").children("Search places"),
          h.input
            .ref(INPUT_REF)
            .attrs({
              type: "text",
              role: "combobox",
              placeholder: "Search places...",
              autocomplete: "off",
              autocapitalize: "off",
              spellcheck: "false",
              enterkeyhint: "search",
              "aria-autocomplete": "list",
              "aria-expanded": open ? "true" : "false",
              "aria-controls": LIST_ID,
              "aria-activedescendant": open && active !== null ? optionId(active) : undefined,
            })
            .value(model.text)
            .on("input", ({ value }) => PlaceSearchMessage.Typed({ text: value }))
            .on("keydown", fieldKey(model), { preventDefault: true })
            .on("blur", PlaceSearchMessage.Left()),
        ),
        h.div
          .class("rr-place-list")
          .attrs({
            id: LIST_ID,
            role: "listbox",
            "aria-label": "Places",
            hidden: open ? undefined : "",
          })
          .children(
            open
              ? Arr.map(options, (option, index) => optionRow(h, option, index, index === active))
              : [],
          ),
        h.p.class("rr-place-note").attr("aria-live", "polite").children(noteOf(model)),
      );
    },
  })
  .pipe(Component.provide(SearchPlaces.layer));

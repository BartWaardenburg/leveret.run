import { CreateShoeRequest, type Shoe } from "@leveret/contract/Shoes";
import { icon } from "@leveret/ui/components/icons";
import { shoeGlyph } from "@leveret/ui/components/InstrumentMarks";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  type Checked,
  FormState,
  formActions,
  formInput,
  submitForm,
  typedNumber,
} from "../../forms.ts";
import { numberText } from "../../format.ts";
import {
  LeveretClient,
  ListShoes,
  ShoesTag,
  writeFailureText,
  userQueryArgs,
} from "../../leveret.ts";
import { cardHeading, loading, readFailure } from "../../view.ts";

/** The text fields of the new shoe form. */
const ShoeForm = Schema.Struct({
  brand: Schema.String,
  model: Schema.String,
  customName: Schema.String,
  startingKm: Schema.String,
  limitKm: Schema.String,
});

type ShoeForm = typeof ShoeForm.Type;

const ShoeField = Schema.Literals(["brand", "model", "customName", "startingKm", "limitKm"]);

const EMPTY_FORM: ShoeForm = {
  brand: "",
  model: "",
  customName: "",
  startingKm: "",
  limitKm: "700",
};

const ShoesMessage = UiSchema.TaggedEnum({
  OpenedForm: {},
  ClosedForm: {},
  UpdatedField: { field: ShoeField, text: Schema.String },
  SubmittedForm: {},
  SavedShoe: {},
  FailedShoe: { reason: Schema.String },
  ToggledRetired: { shoeId: Schema.String, retire: Schema.Boolean },
  ChangedShoe: {},
  FailedChange: { reason: Schema.String },
});

type ShoesMessage = typeof ShoesMessage.Type;

/** Adds one shoe with `POST /shoes`. */
class CreateShoe extends Command.Service<CreateShoe>()("leveret/CreateShoe", {
  args: CreateShoeRequest,
  success: ShoesMessage,
  invalidates: () => [ShoesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return (payload) =>
        client.shoes.create({ payload }).pipe(
          Effect.match({
            onSuccess: () => ShoesMessage.SavedShoe(),
            onFailure: (error) => ShoesMessage.FailedShoe({ reason: writeFailureText(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Retires a shoe at the current time, or puts it back in use, with `PATCH /shoes/:shoeId`. */
class SetShoeRetired extends Command.Service<SetShoeRetired>()("leveret/SetShoeRetired", {
  args: { shoeId: Schema.String, retire: Schema.Boolean },
  success: ShoesMessage,
  invalidates: () => [ShoesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ shoeId, retire }) =>
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) =>
            client.shoes.update({
              params: { shoeId },
              payload: { retiredAt: retire ? now : null },
            }),
          ),
          Effect.match({
            onSuccess: () => ShoesMessage.ChangedShoe(),
            onFailure: (error) => ShoesMessage.FailedChange({ reason: writeFailureText(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The reason that the values of a shoe are not complete, or `null` when they are. */
const shoeProblem = (request: CreateShoeRequest): string | null => {
  if (request.brand === "" || request.model === "") {
    return "Enter a brand and a model.";
  }
  const startingKm = request.startingKm ?? 0;
  if (!Number.isFinite(startingKm) || startingKm < 0) {
    return "Starting km cannot be negative.";
  }
  const limitKm = request.limitKm ?? 1;
  return Number.isFinite(limitKm) && limitKm > 0 ? null : "Limit must be a positive number of km.";
};

/** The request of a filled form, or the reason that the form is not complete. */
export const shoeRequest = (form: ShoeForm): Checked<CreateShoeRequest> => {
  const customName = Str.trim(form.customName);
  const request: CreateShoeRequest = {
    brand: Str.trim(form.brand),
    model: Str.trim(form.model),
    customName: customName === "" ? null : customName,
    startingKm: typedNumber(form.startingKm) ?? 0,
    limitKm: typedNumber(form.limitKm),
  };
  const reason = shoeProblem(request);
  return reason === null ? { ok: true, request } : { ok: false, reason };
};

/** The share of the mileage limit at which a shoe nears its end. */
const NEAR_LIMIT = 0.85;

/** The total distance of a shoe, in km: the starting distance and the logged runs. */
const totalKm = (shoe: Shoe): number => shoe.startingKm + shoe.loggedKm;

/** The tone of the mileage bar: in use, near the limit, or over it. */
const mileageTone = (share: number): "ok" | "near" | "over" => {
  if (share >= 1) {
    return "over";
  }
  return share >= NEAR_LIMIT ? "near" : "ok";
};

/** The name of a shoe: the custom name, or the brand and the model. */
const shoeName = (shoe: Shoe): string =>
  shoe.customName === null || Str.trim(shoe.customName) === ""
    ? `${shoe.brand} ${shoe.model}`
    : shoe.customName;

/** The mileage meter of a shoe: the distance against the limit. */
const mileage = <M>(h: Html.H<M>, shoe: Shoe) => {
  const total = totalKm(shoe);
  const limit = shoe.limitKm;
  return h.div.class("rr-meter").children(
    h.span.children(
      h.b.style({ color: "var(--color-ink)", fontWeight: "600" }).children(numberText(total)),
      limit === null ? " km" : ` / ${numberText(limit)} km`,
    ),
    limit === null
      ? null
      : h.div
          .class("rr-meter-track")
          .attrs({
            role: "meter",
            "aria-label": `${shoeName(shoe)} mileage`,
            "aria-valuemin": "0",
            "aria-valuemax": String(limit),
            "aria-valuenow": String(Math.round(Math.min(total, limit))),
            "aria-valuetext": `${numberText(total)} of ${numberText(limit)} km`,
          })
          .children(
            h.span
              .attr("data-tone", mileageTone(total / limit))
              .style({ width: `${Math.round(Math.min(1, total / limit) * 100)}%` }),
          ),
  );
};

/** One shoe row: the glyph, the name and the mileage, and the retire action. */
const shoeRow = (h: Html.H<ShoesMessage>, shoe: Shoe) => {
  const retired = shoe.retiredAt !== null;
  return h.li
    .key(shoe.id)
    .class("rr-shoe")
    .attr("data-retired", String(retired))
    .children(
      shoeGlyph(h, retired),
      h.div
        .style({ minWidth: "0" })
        .children(
          h.p.class("rr-shoe-name").children(shoeName(shoe)),
          h.div
            .class("rr-run-detail")
            .children(
              shoe.customName === null
                ? retired
                  ? "Retired"
                  : "In use"
                : `${shoe.brand} ${shoe.model}${retired ? " · Retired" : ""}`,
            ),
          mileage(h, shoe),
        ),
      h.button
        .attrs({
          type: "button",
          "aria-label": `${retired ? "Restore" : "Retire"} ${shoeName(shoe)}`,
        })
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .on("click", ShoesMessage.ToggledRetired({ shoeId: shoe.id, retire: !retired }))
        .children(retired ? "Restore" : "Retire"),
    );
};

/** The new shoe form. */
const shoeForm = (h: Html.H<ShoesMessage>, form: ShoeForm, state: FormState) =>
  h.form
    .class("rr-form")
    .attrs({ "aria-label": "Add shoe", novalidate: "" })
    .style({ marginTop: "12px" })
    .on("submit", () => ShoesMessage.SubmittedForm())
    .children(
      formInput(h, { name: "brand", label: "Brand", numeric: false }, form.brand, (text) =>
        ShoesMessage.UpdatedField({ field: "brand", text }),
      ),
      formInput(h, { name: "model", label: "Model", numeric: false }, form.model, (text) =>
        ShoesMessage.UpdatedField({ field: "model", text }),
      ),
      formInput(h, { name: "customName", label: "Name", numeric: false }, form.customName, (text) =>
        ShoesMessage.UpdatedField({ field: "customName", text }),
      ),
      formInput(
        h,
        { name: "startingKm", label: "Starting km", numeric: true },
        form.startingKm,
        (text) => ShoesMessage.UpdatedField({ field: "startingKm", text }),
      ),
      formInput(h, { name: "limitKm", label: "Limit km", numeric: true }, form.limitKm, (text) =>
        ShoesMessage.UpdatedField({ field: "limitKm", text }),
      ),
      formActions(h, state, "Save shoe", ShoesMessage.ClosedForm()),
    );

/** Shoes in use first, then retired shoes, each by name. */
const ordered = (shoes: ReadonlyArray<Shoe>): ReadonlyArray<Shoe> => [
  ...Arr.filter(shoes, (shoe) => shoe.retiredAt === null),
  ...Arr.filter(shoes, (shoe) => shoe.retiredAt !== null),
];

/**
 * The shoes of the runner: each shoe with its side view, its mileage
 * against its limit, and a retire or restore action. A form adds a shoe.
 */
export const ShoesCard = Html.component({
  name: "ShoesCard",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({
    form: ShoeForm,
    state: FormState,
    failure: Schema.NullOr(Schema.String),
  }),
  message: ShoesMessage,
  queries: { shoes: { query: ListShoes, args: userQueryArgs } },
})
  .make({
    init: () => ({ form: EMPTY_FORM, state: FormState.Closed(), failure: null }),
    update: {
      OpenedForm: ($) => $.evolve({ state: FormState.Open() }),
      ClosedForm: ($) => $.evolve({ state: FormState.Closed(), form: EMPTY_FORM, failure: null }),
      UpdatedField: ($, { field, text }) =>
        $.evolve({ form: (form) => ({ ...form, [field]: text }) }),
      SubmittedForm: ($) =>
        submitForm($.model.state, shoeRequest($.model.form), {
          ignore: () => $.evolve({}),
          send: (request) => $.evolve({ state: FormState.Saving() }).run(CreateShoe.make(request)),
          fail: (reason) => $.evolve({ state: FormState.Failed({ reason }) }),
        }),
      SavedShoe: ($) => $.evolve({ state: FormState.Closed(), form: EMPTY_FORM }),
      FailedShoe: ($, { reason }) => $.evolve({ state: FormState.Failed({ reason }) }),
      ToggledRetired: ($, args) => $.evolve({ failure: null }).run(SetShoeRetired.make(args)),
      ChangedShoe: ($) => $.evolve({ failure: null }),
      FailedChange: ($, { reason }) => $.evolve({ failure: reason }),
    },
    view: (h, model) =>
      h.section
        .class("rr-card", "rr-card-pad")
        .attr("aria-label", "Shoes")
        .children(
          h.div.class("rr-card-head").children(
            cardHeading(h, "Shoes"),
            model.state._tag === "Closed"
              ? h.button
                  .attr("type", "button")
                  .class("rr-button", "rr-button-quiet", "rr-button-sm")
                  .on("click", ShoesMessage.OpenedForm())
                  .children(icon(h, "plus", 14), "Add shoe")
              : null,
          ),
          model.failure === null
            ? null
            : h.p.attr("role", "alert").class("rr-alert").children(model.failure),
          AsyncResult.match(h.queries.shoes, {
            onInitial: () => loading(h),
            onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
            onSuccess: ({ value }) =>
              value.shoes.length === 0
                ? h.p.class("rr-muted").style({ margin: "0" }).children("No shoes.")
                : h.ul
                    .class("rr-shoes")
                    .attr("aria-label", "Shoes")
                    .children(Arr.map(ordered(value.shoes), (shoe) => shoeRow(h, shoe))),
          }),
          model.state._tag === "Closed" ? null : shoeForm(h, model.form, model.state),
        ),
  })
  .pipe(Component.provide(Layer.mergeAll(ListShoes.layer, CreateShoe.layer, SetShoeRetired.layer)));

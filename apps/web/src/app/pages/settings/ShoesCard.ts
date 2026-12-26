import type { RunSummary } from "@leveret/contract/Runs";
import { CreateShoeRequest, type Shoe } from "@leveret/contract/Shoes";
import { DistanceUnit as DistanceUnitSchema } from "@leveret/contract/Settings";
import { WorkoutFamily } from "@leveret/contract/Workout";
import { icon } from "@leveret/ui/components/icons";
import { type DistanceUnit, METRES_PER_UNIT } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { focusWhenLost } from "../../focus.ts";
import { answeredForm, type Checked, FormState, keptForm, submitForm } from "../../forms.ts";
import { compareTable } from "../../compareTable.ts";
import { numberText, signedWhole } from "../../format.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import {
  GetSettings,
  isOld,
  keptResult,
  LeveretClient,
  ListRuns,
  ListShoes,
  ShoesTag,
  shownRuns,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import { attemptOf, isRepeat, MakeId, send, writerOf } from "../../write.ts";
import { FAMILY_NAMES } from "../../runStats.ts";
import { distanceNumber, UNIT_HEADS, unitOf, typedMetres } from "../../units.ts";
import { ariaFlag, loading, oldBanner, readFailure, unreadableNotice } from "../../view.ts";
import { settingsTitle } from "./settingsView.ts";

/**
 * The fields of the new shoe form: the texts, the unit of its two distances
 * and the default run families. The form keeps the unit that it opened with,
 * so a change of the setting never changes the meaning of a typed number.
 */
const ShoeForm = Schema.Struct({
  brand: Schema.String,
  model: Schema.String,
  customName: Schema.String,
  starting: Schema.String,
  limit: Schema.String,
  unit: DistanceUnitSchema,
  families: Schema.Array(WorkoutFamily),
});

type ShoeForm = typeof ShoeForm.Type;

const ShoeField = Schema.Literals(["brand", "model", "customName", "starting", "limit"]);

/** The retirement limit that an empty form offers, in each unit. */
const DEFAULT_LIMITS: Readonly<Record<DistanceUnit, string>> = { km: "650", mi: "400" };

/** An empty form with its distances in `unit`. */
const emptyForm = (unit: DistanceUnit): ShoeForm => ({
  brand: "",
  model: "",
  customName: "",
  starting: "0",
  limit: DEFAULT_LIMITS[unit],
  unit,
  families: [],
});

const ShoesMessage = UiSchema.TaggedEnum({
  OpenedForm: {},
  ClosedForm: {},
  UpdatedField: { field: ShoeField, text: Schema.String },
  ToggledFamily: { family: WorkoutFamily },
  SubmittedForm: {},
  /** The identifier is for a shoe that has none. */
  NamedShoe: { id: Schema.String, content: CreateShoeRequest },
  /** The answers to the create `seq`. */
  SavedShoe: { seq: Schema.Int },
  FailedShoe: { seq: Schema.Int, reason: Schema.String },
  AskedRetire: { shoeId: Schema.String },
  KeptShoe: {},
  ToggledRetired: { shoeId: Schema.String, retire: Schema.Boolean },
  ChangedShoe: {},
  FailedChange: { reason: Schema.String },
});

type ShoesMessage = typeof ShoesMessage.Type;

/** A new shoe that the runner sent. */
const ShoeAttempt = attemptOf(CreateShoeRequest);

/** Adds one shoe with `POST /shoes`. */
class CreateShoe extends Command.Service<CreateShoe>()("leveret/CreateShoe", {
  args: { writer: Writer, seq: Schema.Int, attempt: ShoeAttempt },
  success: ShoesMessage,
  invalidates: () => [ShoesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, seq, attempt: { id, content } }) =>
        send(writer, client.shoes.create({ payload: { ...content, id } }), {
          stored: () => ShoesMessage.SavedShoe({ seq }),
          refused: (reason) => ShoesMessage.FailedShoe({ seq, reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Retires a shoe at the current time, or puts it back in use, with `PATCH /shoes/:shoeId`. */
class SetShoeRetired extends Command.Service<SetShoeRetired>()("leveret/SetShoeRetired", {
  args: { writer: Writer, shoeId: Schema.String, retire: Schema.Boolean },
  success: ShoesMessage,
  invalidates: () => [ShoesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, shoeId, retire }) =>
        send(
          writer,
          Effect.flatMap(Clock.currentTimeMillis, (now) =>
            client.shoes.update({
              params: { shoeId },
              payload: { retiredAt: retire ? now : null },
            }),
          ),
          {
            stored: () => ShoesMessage.ChangedShoe(),
            refused: (reason) => ShoesMessage.FailedChange({ reason }),
          },
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The reason that the values of a shoe are not complete, or `null` when they are. */
const shoeProblem = (request: CreateShoeRequest, unit: DistanceUnit): string | null => {
  if (request.brand === "" || request.model === "") {
    return "Enter a brand and a model.";
  }
  const startingKm = request.startingKm ?? 0;
  if (!Number.isFinite(startingKm) || startingKm < 0) {
    return `Starting ${unit} cannot be negative.`;
  }
  const limitKm = request.limitKm ?? 1;
  return Number.isFinite(limitKm) && limitKm > 0
    ? null
    : `Limit must be a positive number of ${unit}.`;
};

/** A typed distance in kilometres to the metre, as the API stores it, or `null` without a number. */
const typedKm = (text: string, unit: DistanceUnit): number | null => {
  const metres = typedMetres(text, unit);
  return metres === null ? null : metres / METRES_PER_UNIT.km;
};

/** The request of a filled form, or the reason that the form is not complete. */
export const shoeRequest = (form: ShoeForm): Checked<CreateShoeRequest> => {
  const customName = Str.trim(form.customName);
  const request: CreateShoeRequest = {
    brand: Str.trim(form.brand),
    model: Str.trim(form.model),
    customName: customName === "" ? null : customName,
    startingKm: typedKm(form.starting, form.unit) ?? 0,
    limitKm: typedKm(form.limit, form.unit),
    defaultFamilies: Arr.filter(WorkoutFamily.literals, (family) =>
      Arr.contains(form.families, family),
    ),
  };
  const reason = shoeProblem(request, form.unit);
  return reason === null ? { ok: true, request } : { ok: false, reason };
};

/** The share of the mileage limit at which a shoe nears its end. */
const NEAR_LIMIT = 0.85;

/** The total distance of a shoe, in km: the starting distance and the logged runs. */
const totalKm = (shoe: Shoe): number => shoe.startingKm + shoe.loggedKm;

/** A shoe distance as a whole number in the unit, or `-`. The API stores shoe distances in km. */
const shoeDistance = (km: number | null, unit: DistanceUnit): string =>
  distanceNumber(km === null ? null : km * METRES_PER_UNIT.km, unit, 0);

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

/** The outline of the shoe in side view, from the shoe of the Paper design. */
const SHOE_BODY =
  "M12 45C10 37 12 24 18 19C23 16 29 20 34 24L56 17C62 15 68 18 72 25C85 29 100 33 108 39C114 43 113 49 107 49L16 49C13 49 12 47 12 45Z";

/**
 * The shoe in side view: an olive upper with wheat laces for a shoe in use,
 * and a pale upper with deep olive laces for a retired shoe.
 */
const shoeArt = <M>(h: Html.H<M>, retired: boolean) =>
  h.svg
    .attrs({ viewBox: "0 0 120 56", width: "112", height: "52", "aria-hidden": "true" })
    .children(
      h.path.attrs({ d: SHOE_BODY, fill: retired ? "var(--color-tick)" : "var(--color-olive)" }),
      h.path.attrs({ d: "M12 44L111 44", fill: "none", stroke: "#FFFFFFB3", "stroke-width": "2" }),
      h.path.attrs({
        d: "M10 49L110 49",
        fill: "none",
        stroke: "#1F1D1A40",
        "stroke-width": "3",
        "stroke-linecap": "round",
      }),
      Arr.map(["M44 26L52 32M50 23L58 29", "M74 34C84 35 94 37 102 41"], (d) =>
        h.path.key(d).attrs({
          d,
          fill: "none",
          stroke: retired ? "var(--color-deep-olive)" : "var(--color-wheat)",
          "stroke-width": "2.2",
          "stroke-linecap": "round",
        }),
      ),
    );

/** The mileage of a shoe: the distance against the limit, and the meter of the limit. */
const mileage = <M>(h: Html.H<M>, shoe: Shoe, unit: DistanceUnit) => {
  const total = totalKm(shoe);
  const limit = shoe.limitKm;
  return [
    limit === null
      ? null
      : h.div
          .class("rr-set-shoe-track")
          .attrs({
            role: "meter",
            "aria-label": `${shoeName(shoe)} mileage`,
            "aria-valuemin": "0",
            "aria-valuemax": shoeDistance(limit, unit),
            "aria-valuenow": shoeDistance(Math.min(total, limit), unit),
            "aria-valuetext": `${shoeDistance(total, unit)} of ${shoeDistance(limit, unit)} ${unit}`,
          })
          .children(
            h.span
              .attr("data-tone", mileageTone(total / limit))
              .style({ width: `${Math.round(Math.min(1, total / limit) * 100)}%` }),
          ),
  ];
};

/**
 * The distance that is left as the runner reads it: the difference between
 * the shown limit and the shown distance, so the three numbers agree. It has
 * a true minus sign for a shoe over its limit.
 */
const leftText = (limit: number, total: number, unit: DistanceUnit): string => {
  const left = Number(shoeDistance(limit, unit)) - Number(shoeDistance(total, unit));
  return left < 0 ? signedWhole(left) : numberText(left);
};

/** The state of a shoe that its distance does not say: retired, without a limit, or over the limit. */
const limitNote = (shoe: Shoe): string | undefined => {
  if (shoe.retiredAt !== null) {
    return "Retired";
  }
  if (shoe.limitKm === null) {
    return "No limit";
  }
  return totalKm(shoe) >= shoe.limitKm ? "Over limit" : undefined;
};

/** The distance of each shoe against its limit. The rows have the order of the tiles. */
const limitTable = <M>(h: Html.H<M>, shoes: ReadonlyArray<Shoe>, unit: DistanceUnit) =>
  compareTable(h, {
    label: "Shoe limits",
    columns: ["Shoe", UNIT_HEADS[unit], `Limit ${unit}`, `Left ${unit}`],
    strong: [0, 2],
    rows: Arr.map(shoes, (shoe) => {
      const total = totalKm(shoe);
      return {
        key: shoe.id,
        name: shoeName(shoe),
        note: limitNote(shoe),
        cells: [
          shoeDistance(total, unit),
          shoeDistance(shoe.limitKm, unit),
          shoe.limitKm === null ? "-" : leftText(shoe.limitKm, total, unit),
        ],
        tone: shoe.limitKm === null ? undefined : mileageTone(total / shoe.limitKm),
      };
    }),
  });

/** The default run families of a shoe, as one tag. */
const defaultsLine = <M>(h: Html.H<M>, shoe: Shoe) =>
  shoe.defaultFamilies.length === 0
    ? null
    : h.p.class("rr-set-shoe-defaults").children(
        h.span("Default"),
        h.b(
          Arr.join(
            Arr.map(shoe.defaultFamilies, (family) => FAMILY_NAMES[family]),
            ", ",
          ),
        ),
      );

/** The number of runs of a shoe. */
const runCount = (shoe: Shoe, runs: ReadonlyArray<RunSummary>): number =>
  Arr.filter(runs, (run) => run.shoeId === shoe.id).length;

/**
 * The second step of a retire: the total distance and the run count of the
 * shoe, and the retire and keep buttons.
 */
const retireConfirmation = (
  h: Html.H<ShoesMessage>,
  shoe: Shoe,
  runs: number | null,
  unit: DistanceUnit,
  old: boolean,
) =>
  h.section
    .class("rr-set-card", "rr-set-retire")
    .attrs({ role: "group", "aria-label": `Retire ${shoeName(shoe)}` })
    .children(
      h.div
        .class("rr-set-retire-head")
        .children(
          h.h3(`Retire ${shoeName(shoe)}`),
          h.span(
            `${shoeDistance(totalKm(shoe), unit)} ${unit}`,
            runs === null ? null : `, ${runs} ${runs === 1 ? "run" : "runs"}`,
          ),
        ),
      h.div.class("rr-set-retire-foot").children(
        h.span("Past runs keep this shoe"),
        h.div.class("rr-set-actions-end").children(
          h.button
            .attr("type", "button")
            .class("rr-set-btn")
            .on("click", ShoesMessage.KeptShoe())
            .children("Keep shoe"),
          h.button
            .attr("type", "button")
            .class("rr-set-btn", "rr-set-btn-danger")
            .disabled(old)
            .on("click", ShoesMessage.ToggledRetired({ shoeId: shoe.id, retire: true }))
            .children("Retire"),
        ),
      ),
    );

/** The tile action: Retire opens the confirmation, Restore puts the shoe back in use at once. */
const shoeAction = (h: Html.H<ShoesMessage>, shoe: Shoe, confirming: boolean, old: boolean) => {
  const retired = shoe.retiredAt !== null;
  const verb = retired ? "Restore" : "Retire";
  return h.button
    .attrs({ type: "button", "aria-label": `${verb} ${shoeName(shoe)}` })
    .class("rr-set-textbtn", "rr-set-shoe-action")
    .disabled(old)
    .attr("data-verb", retired ? "restore" : "retire")
    .attr("aria-expanded", retired ? undefined : ariaFlag(confirming))
    .on(
      "click",
      retired
        ? ShoesMessage.ToggledRetired({ shoeId: shoe.id, retire: false })
        : ShoesMessage.AskedRetire({ shoeId: shoe.id }),
    )
    .children(verb);
};

/** One shoe tile: the side view, the name, the mileage, the state, the defaults and the action. */
const shoeTile = (
  h: Html.H<ShoesMessage>,
  shoe: Shoe,
  confirming: boolean,
  unit: DistanceUnit,
  old: boolean,
) => {
  const retired = shoe.retiredAt !== null;
  return h.li
    .key(shoe.id)
    .class("rr-set-shoe")
    .attr("data-retired", String(retired))
    .children(
      h.div.class("rr-set-shoe-art").children(shoeArt(h, retired)),
      h.p.class("rr-set-shoe-name").children(shoeName(shoe)),
      shoe.customName === null
        ? null
        : h.p.class("rr-set-shoe-model").children(`${shoe.brand} ${shoe.model}`),
      mileage(h, shoe, unit),
      defaultsLine(h, shoe),
      shoeAction(h, shoe, confirming, old),
    );
};

/** The brand field, which takes the focus when the form opens. */
const BRAND_FIELD = Html.ref("ShoeFormBrand", "input");

/** The button that opens the form, which takes the focus back when the form closes. */
const ADD_BUTTON = Html.ref("ShoeAddButton", "button");

/** The id of a field of the new shoe form. */
const fieldId = (field: string): string => `shoe-field-${field}`;

/** One field of the new shoe form: the name above a well input, with a unit when it has one. */
const shoeField = (
  h: Html.H<ShoesMessage>,
  field: typeof ShoeField.Type,
  label: string,
  value: string,
  unit: string | null,
) =>
  h.div.class("rr-set-field").children(
    h.label.class("rr-set-field-name").attr("for", fieldId(field)).children(label),
    h.span.class("rr-set-well").children(
      (field === "brand" ? h.input.ref(BRAND_FIELD) : h.input)
        .attrs({
          id: fieldId(field),
          name: field,
          ...(unit === null
            ? { type: "text", autocomplete: "off" }
            : { type: "number", inputmode: "decimal", min: "0", step: "any" }),
        })
        .value(value)
        .on("input", ({ value: text }) => ShoesMessage.UpdatedField({ field, text })),
      unit === null ? null : h.span.attr("aria-hidden", "true").children(unit),
    ),
  );

/** The default run families of the shoe, as toggle chips. */
const familyChips = (h: Html.H<ShoesMessage>, families: ReadonlyArray<WorkoutFamily>) =>
  h.div.class("rr-set-field").children(
    h.span
      .class("rr-set-field-name")
      .attr("id", "shoe-families-name")
      .children("Default for run family"),
    h.div
      .class("rr-set-chips")
      .attrs({ role: "group", "aria-labelledby": "shoe-families-name" })
      .children(
        Arr.map(WorkoutFamily.literals, (family) =>
          h.button
            .key(family)
            .attrs({ type: "button", "aria-pressed": ariaFlag(Arr.contains(families, family)) })
            .on("click", ShoesMessage.ToggledFamily({ family }))
            .children(FAMILY_NAMES[family]),
        ),
      ),
  );

/** The new shoe form, in a drawer card above the shoes. */
const shoeForm = (h: Html.H<ShoesMessage>, form: ShoeForm, state: FormState) =>
  h.form
    .class("rr-set-card", "rr-set-drawer")
    .attrs({ "aria-label": "Add shoe", novalidate: "" })
    .on("submit", () => ShoesMessage.SubmittedForm())
    .children(
      h.div
        .class("rr-set-card-head")
        .children(
          settingsTitle(h, "Add shoe"),
          h.button
            .attrs({ type: "button", "aria-label": "Close" })
            .class("rr-set-close")
            .on("click", ShoesMessage.ClosedForm())
            .children(closeGlyph(h)),
        ),
      h.div.class("rr-set-fields").children(
        h.div
          .class("rr-set-pair")
          .children(
            shoeField(h, "brand", "Brand", form.brand, null),
            shoeField(h, "model", "Model", form.model, null),
          ),
        shoeField(h, "customName", "Name", form.customName, null),
        h.div
          .class("rr-set-pair")
          .children(
            shoeField(h, "starting", `Starting ${form.unit}`, form.starting, form.unit),
            shoeField(h, "limit", "Retirement limit", form.limit, form.unit),
          ),
        familyChips(h, form.families),
        state._tag === "Failed"
          ? h.p.attr("role", "alert").class("rr-alert", "rr-set-flush").children(state.reason)
          : null,
        h.div.class("rr-set-actions", "rr-set-actions-rule").children(
          h.span(),
          h.div.class("rr-set-actions-end").children(
            h.button
              .attr("type", "button")
              .class("rr-set-btn")
              .on("click", ShoesMessage.ClosedForm())
              .children("Cancel"),
            h.button
              .attr("type", "submit")
              .class("rr-set-btn", "rr-set-btn-solid")
              .disabled(state._tag === "Saving")
              .children(state._tag === "Saving" ? "Saving" : "Add shoe"),
          ),
        ),
      ),
    );

/** The close glyph of the drawer. */
const closeGlyph = <M>(h: Html.H<M>) =>
  h.svg.attrs({ viewBox: "0 0 20 20", width: "12", height: "12", "aria-hidden": "true" }).children(
    h.path.attrs({
      d: "M5 5l10 10M15 5 5 15",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
    }),
  );

/** Shoes in use first, then retired shoes, each by name. */
const ordered = (shoes: ReadonlyArray<Shoe>): ReadonlyArray<Shoe> => [
  ...Arr.filter(shoes, (shoe) => shoe.retiredAt === null),
  ...Arr.filter(shoes, (shoe) => shoe.retiredAt !== null),
];

/** A shoe in use near its limit, with its limit and the km that are left. */
interface NearLimit {
  readonly shoe: Shoe;
  readonly limit: number;
  readonly left: number;
}

/** The shoe in use that is nearest to its limit, when it is near it, with the km that are left. */
const nearestLimit = (shoes: ReadonlyArray<Shoe>): NearLimit | null => {
  const near = Arr.filterMap(shoes, (shoe) =>
    shoe.retiredAt === null &&
    shoe.limitKm !== null &&
    mileageTone(totalKm(shoe) / shoe.limitKm) === "near"
      ? Result.succeed({ shoe, limit: shoe.limitKm, left: shoe.limitKm - totalKm(shoe) })
      : Result.failVoid,
  );
  return Arr.reduce(near, null, (best: NearLimit | null, entry: NearLimit) =>
    best === null || entry.left < best.left ? entry : best,
  );
};

/** The foot of the shoes card: the counts, and the shoe that nears its limit. */
const shoesFoot = <M>(h: Html.H<M>, shoes: ReadonlyArray<Shoe>, unit: DistanceUnit) => {
  const active = Arr.filter(shoes, (shoe) => shoe.retiredAt === null).length;
  const near = nearestLimit(shoes);
  return h.div
    .class("rr-set-shoes-foot")
    .children(
      h.span(h.span(`${active} active`), " ", h.span(`${shoes.length - active} retired`)),
      near === null
        ? null
        : h.b(
            `${shoeName(near.shoe)}: ${leftText(near.limit, totalKm(near.shoe), unit)} ${unit} to retirement`,
          ),
    );
};

/**
 * The shoes of the runner: each shoe with its side view, its mileage
 * against its limit, and a retire with a confirmation or a restore. A form
 * adds a shoe with its starting distance, a limit preset, and its default run
 * families.
 */
export const ShoesCard = Html.component({
  name: "ShoesCard",
  props: Schema.Struct({ userId: Schema.String, shown: Schema.Boolean }),
  model: Schema.Struct({
    form: ShoeForm,
    state: FormState,
    failure: Schema.NullOr(Schema.String),
    confirming: Schema.NullOr(Schema.String),
    /** The number of the last create, and its shoe. */
    seq: Schema.Int,
    attempt: Schema.NullOr(ShoeAttempt),
  }),
  message: ShoesMessage,
  restore: (model) => ({ ...model, state: keptForm(model.state) }),
  queries: {
    shoes: { query: ListShoes, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
  },
})
  .make({
    init: () => ({
      form: emptyForm("km"),
      state: FormState.Closed(),
      failure: null,
      confirming: null,
      seq: 0,
      attempt: null,
    }),
    update: {
      OpenedForm: ($) =>
        $.evolve({ state: FormState.Open(), form: emptyForm(unitOf($.queries.settings)) }).run(
          HtmlCommand.focus(BRAND_FIELD, () => Component.noop),
        ),
      ClosedForm: ($) =>
        $.evolve({ state: FormState.Closed(), failure: null }).run(
          HtmlCommand.focus(ADD_BUTTON, () => Component.noop),
        ),
      UpdatedField: ($, { field, text }) =>
        $.model.state._tag === "Saving"
          ? $.evolve({})
          : $.evolve({ form: (form) => ({ ...form, [field]: text }) }),
      ToggledFamily: ($, { family }) =>
        $.model.state._tag === "Saving"
          ? $.evolve({})
          : $.evolve({
              form: (form) => ({
                ...form,
                families: Arr.contains(form.families, family)
                  ? Arr.filter(form.families, (value) => value !== family)
                  : [...form.families, family],
              }),
            }),
      SubmittedForm: ($) =>
        submitForm($.model.state, shoeRequest($.model.form), {
          ignore: () => $.evolve({}),
          send: (content) => {
            const { attempt } = $.model;
            const seq = $.model.seq + 1;
            const next = $.evolve({ state: FormState.Saving(), seq });
            return isRepeat(attempt, content)
              ? next.run(CreateShoe.make({ writer: writerOf($.props.userId), seq, attempt }))
              : next.run(
                  MakeId.make().pipe(Command.map((id) => ShoesMessage.NamedShoe({ id, content }))),
                );
          },
          fail: (reason) => $.evolve({ state: FormState.Failed({ reason }) }),
        }),
      NamedShoe: ($, { id, content }) =>
        $.evolve({ attempt: () => ({ id, content }) }).run(
          CreateShoe.make({
            writer: writerOf($.props.userId),
            seq: $.model.seq,
            attempt: { id, content },
          }),
        ),
      SavedShoe: ($, { seq }) => {
        const { state, attempt } = answeredForm($.model, seq, null);
        const next = $.evolve({ state, attempt: () => attempt });
        return state === $.model.state ? next : next.run(focusWhenLost(ADD_BUTTON));
      },
      FailedShoe: ($, { seq, reason }) => {
        const { state, attempt } = answeredForm($.model, seq, reason);
        return $.evolve({ state, attempt: () => attempt });
      },
      AskedRetire: ($, { shoeId }) =>
        $.evolve({ confirming: $.model.confirming === shoeId ? null : shoeId, failure: null }),
      KeptShoe: ($) => $.evolve({ confirming: null }),
      ToggledRetired: ($, args) =>
        $.evolve({ failure: null, confirming: null }).run(
          SetShoeRetired.make({ writer: writerOf($.props.userId), ...args }),
        ),
      ChangedShoe: ($) => $.evolve({ failure: null }),
      FailedChange: ($, { reason }) => $.evolve({ failure: reason }),
    },
    view: (h, model) => {
      const unit = unitOf(h.queries.settings);
      const shoes = shownValue(h.queries.shoes)?.shoes ?? [];
      const confirming = Arr.findFirst(shoes, (shoe) => shoe.id === model.confirming);
      const runs = shownRuns(h.queries.runs);
      const old = isOld(h.queries.shoes);
      return h.div.class("rr-set-stack").children(
        model.state._tag === "Closed" ? null : shoeForm(h, model.form, model.state),
        h.section
          .class("rr-set-card", "rr-set-catalog")
          .attr("aria-label", "Shoes")
          .children(
            h.div.class("rr-set-card-head").children(
              h.h2.class("rr-set-micro").children("Shoe catalog"),
              model.state._tag === "Closed"
                ? h.button
                    .ref(ADD_BUTTON)
                    .attr("type", "button")
                    .class("rr-set-textbtn", "rr-set-textbtn-olive")
                    .on("click", ShoesMessage.OpenedForm())
                    .children(icon(h, "plus", 14), "Add shoe")
                : null,
            ),
            model.failure === null
              ? null
              : h.p.attr("role", "alert").class("rr-alert", "rr-set-flush").children(model.failure),
            oldBanner(h, [h.queries.shoes]),
            unreadableNotice(h, "shoe", shownValue(h.queries.shoes)?.unreadableIds),
            AsyncResult.match(keptResult(h.queries.shoes), {
              onInitial: () => loading(h),
              onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
              onSuccess: ({ value }) =>
                value.shoes.length === 0
                  ? h.p.class("rr-set-empty").children("No shoes yet.")
                  : [
                      h.ul
                        .class("rr-set-shoes")
                        .attr("aria-label", "Shoes")
                        .children(
                          Arr.map(ordered(value.shoes), (shoe) =>
                            shoeTile(h, shoe, model.confirming === shoe.id, unit, old),
                          ),
                        ),
                      limitTable(h, ordered(value.shoes), unit),
                      shoesFoot(h, value.shoes, unit),
                    ],
            }),
          ),
        Option.match(confirming, {
          onNone: () => null,
          onSome: (shoe) =>
            shoe.retiredAt === null
              ? retireConfirmation(h, shoe, runs === null ? null : runCount(shoe, runs), unit, old)
              : null,
        }),
        unsavedChanges(
          h,
          h.props.shown &&
            model.state._tag !== "Closed" &&
            !Equal.equals(model.form, emptyForm(model.form.unit)),
        ),
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        ListShoes.layer,
        ListRuns.layer,
        GetSettings.layer,
        CreateShoe.layer,
        SetShoeRetired.layer,
      ),
    ),
  );

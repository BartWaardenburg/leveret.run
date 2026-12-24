import { DistanceUnit as DistanceUnitSchema } from "@leveret/contract/Settings";
import { CreateStretchRequest } from "@leveret/contract/Stretches";
import type { SavedRoute } from "@leveret/contract/Routes";
import type { PersonalStretch, StretchAttempt, StretchMatching } from "@leveret/contract/Stretches";
import { stretchTerrain } from "@leveret/models/StretchProfile";
import { palette } from "@leveret/tokens/tokens";
import { heartRateMicroBar, type ResultTone, resultPill } from "@leveret/ui/components/EffortView";
import { icon } from "@leveret/ui/components/icons";
import { heartRateBar } from "@leveret/ui/geometry/effort";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { focusWhenLost } from "../../focus.ts";
import {
  answeredForm,
  type Checked,
  FormState,
  formActions,
  formInput,
  keptForm,
  submitForm,
} from "../../forms.ts";
import { clockText, numberText, signedTenths, signedWhole, typedNumber } from "../../format.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import {
  distanceNumber,
  distanceText,
  paceNumber,
  typedMetres,
  UNIT_HEADS,
  unitOf,
} from "../../units.ts";
import {
  GetSettings,
  isOld,
  keptResult,
  LeveretClient,
  ListRoutes,
  ListStretches,
  shownValue,
  StretchesTag,
  userQueryArgs,
} from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import { attemptOf, isRepeat, MakeId, NO_ANSWER, send, writerOf } from "../../write.ts";
import { climbGradePct, NO_GAIN } from "../../rangeInspector.ts";
import {
  ariaFlag,
  loading,
  oldBanner,
  readFailure,
  rowHead,
  unreadableNotice,
} from "../../view.ts";
import { RenameForm, StoredName, withStoredNames } from "./RenameForm.ts";
import { gradeText, hasGround, stretchGround, terrainIcon } from "./StretchGround.ts";

/** The text fields of the new stretch form, and the unit of the distance. */
const StretchForm = Schema.Struct({
  unit: DistanceUnitSchema,
  name: Schema.String,
  distance: Schema.String,
  elevationGainM: Schema.String,
  avgGradePct: Schema.String,
});

type StretchForm = typeof StretchForm.Type;

/** The field names of the form. */
const FormField = Schema.Literals(["name", "distance", "elevationGainM", "avgGradePct"]);

/** An empty form. It keeps its unit, so a change of the settings does not change a typed distance. */
const emptyForm = (unit: DistanceUnit): StretchForm => ({
  unit,
  name: "",
  distance: "",
  elevationGainM: "",
  avgGradePct: "",
});

/** The part of the list that shows: each stretch, the climbs, or the flat ones. */
const TerrainFilter = Schema.Literals(["all", "climb", "flat"]);

type TerrainFilter = typeof TerrainFilter.Type;

/** The name of each choice, and the text of a list without a stretch of that kind. */
const TERRAIN_CHOICES: Readonly<
  Record<TerrainFilter, { readonly name: string; readonly none: string }>
> = {
  all: { name: "All", none: "All stretches are archived." },
  climb: { name: "Climbs", none: "No climbs." },
  flat: { name: "Flat", none: "No flat stretches." },
};

const StretchesMessage = UiSchema.TaggedEnum({
  OpenedForm: {},
  ClosedForm: {},
  UpdatedField: { field: FormField, text: Schema.String },
  SubmittedForm: {},
  NamedStretch: { id: Schema.String, content: CreateStretchRequest },
  /** The answers to the create `seq`. */
  SavedStretch: { seq: Schema.Int, name: Schema.String },
  ChoseStretch: { stretchId: Schema.String },
  FailedStretch: { seq: Schema.Int, reason: Schema.String },
  AskedRename: { stretchId: Schema.String },
  /** `stored` is the new name, or `null` when the stretch keeps its name. */
  ClosedRename: { stretchId: Schema.String, stored: Schema.NullOr(StoredName) },
  AskedDelete: { stretchId: Schema.String },
  CancelledDelete: { stretchId: Schema.String },
  ConfirmedDelete: { stretchId: Schema.String, baseChangeSeq: Schema.Int },
  DeletedStretch: { stretchId: Schema.String },
  FailedDelete: { stretchId: Schema.String, reason: Schema.String },
  ChoseTerrain: { terrain: TerrainFilter },
  ToggledArchive: {},
  AskedArchive: { stretchId: Schema.String, archived: Schema.Boolean, baseChangeSeq: Schema.Int },
  ArchivedStretch: { stretchId: Schema.String, archived: Schema.Boolean },
  FailedArchive: { stretchId: Schema.String, archived: Schema.Boolean, reason: Schema.String },
});

type StretchesMessage = typeof StretchesMessage.Type;

/** What the runner does with a saved stretch: one action on one stretch at a time. */
const StretchAction = UiSchema.TaggedEnum({
  None: {},
  Renaming: { stretchId: Schema.String },
  /** The question before a delete, with the reason when the last delete failed. */
  Confirming: { stretchId: Schema.String, failure: Schema.NullOr(Schema.String) },
  Deleting: { stretchId: Schema.String },
  /** The archive of a stretch, or its way back. */
  Archiving: { stretchId: Schema.String },
});

type StretchAction = typeof StretchAction.Type;

/** The action after a delete that failed: the question again, with the reason. */
const failedDelete = (action: StretchAction, reason: string): StretchAction =>
  action._tag === "Deleting"
    ? StretchAction.Confirming({ stretchId: action.stretchId, failure: reason })
    : action;

/** The stretch of an action, or `null` without one. */
const actionStretch = (action: StretchAction): string | null =>
  action._tag === "None" ? null : action.stretchId;

/** The action after the one on `stretchId` ended. The runner can be in an action on another stretch. */
const endedAction = (action: StretchAction, stretchId: string): StretchAction =>
  actionStretch(action) === stretchId ? StretchAction.None() : action;

/** The action after Back or Forward, when no command waits for an answer. */
const restoredAction = (action: StretchAction): StretchAction =>
  action._tag === "Archiving" ? StretchAction.None() : failedDelete(action, NO_ANSWER);

/** The buttons that take the focus when an action opens or ends. */
const NEW_STRETCH_BUTTON = Html.ref("StretchNew", "button");
const STRETCH_NAME_FIELD = Html.ref("StretchName", "input");
const RENAME_STRETCH_BUTTON = Html.ref("StretchRename", "button");
const DELETE_STRETCH_BUTTON = Html.ref("StretchDelete", "button");
const ARCHIVE_STRETCH_BUTTON = Html.ref("StretchArchive", "button");
const KEEP_STRETCH_BUTTON = Html.ref("StretchKeep", "button");

/** The control to focus when no stretch is left: the first field of the open form, or its button. */
const emptyListFocus = (state: FormState) =>
  state._tag === "Closed" ? focusWhenLost(NEW_STRETCH_BUTTON) : focusWhenLost(STRETCH_NAME_FIELD);

/** A new stretch that the runner sent. */
const StretchCreate = attemptOf(CreateStretchRequest);

/** Saves one Personal Stretch with `POST /stretches`. */
class CreateStretch extends Command.Service<CreateStretch>()("leveret/CreateStretch", {
  args: { writer: Writer, seq: Schema.Int, attempt: StretchCreate },
  success: StretchesMessage,
  invalidates: () => [StretchesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, seq, attempt: { id, content } }) =>
        send(writer, client.stretches.create({ payload: { ...content, id } }), {
          stored: ({ stretch }) => StretchesMessage.SavedStretch({ seq, name: stretch.name }),
          refused: (reason) => StretchesMessage.FailedStretch({ seq, reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Deletes one Personal Stretch with `DELETE /stretches/:stretchId`. */
class DeleteStretch extends Command.Service<DeleteStretch>()("leveret/DeleteStretch", {
  args: { writer: Writer, stretchId: Schema.String, baseChangeSeq: Schema.Int },
  success: StretchesMessage,
  invalidates: () => [StretchesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, stretchId, baseChangeSeq }) =>
        send(writer, client.stretches.remove({ params: { stretchId }, query: { baseChangeSeq } }), {
          stored: () => StretchesMessage.DeletedStretch({ stretchId }),
          missing: () => StretchesMessage.DeletedStretch({ stretchId }),
          refused: (reason) => StretchesMessage.FailedDelete({ stretchId, reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Archives one Personal Stretch or takes it back, with `PATCH /stretches/:stretchId`. */
class ArchiveStretch extends Command.Service<ArchiveStretch>()("leveret/ArchiveStretch", {
  args: {
    writer: Writer,
    stretchId: Schema.String,
    archived: Schema.Boolean,
    baseChangeSeq: Schema.Int,
  },
  success: StretchesMessage,
  invalidates: () => [StretchesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, stretchId, archived, baseChangeSeq }) =>
        send(
          writer,
          client.stretches.update({ params: { stretchId }, payload: { archived, baseChangeSeq } }),
          {
            stored: () => StretchesMessage.ArchivedStretch({ stretchId, archived }),
            refused: (reason) => StretchesMessage.FailedArchive({ stretchId, archived, reason }),
          },
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The grade from the gain and the distance of a form, or `null` until both are known. */
const formGrade = (form: StretchForm): number | null => {
  const distanceM = typedMetres(form.distance, form.unit);
  const gain = typedNumber(form.elevationGainM);
  return distanceM === null || distanceM <= 0 || gain === null || gain < 0
    ? null
    : climbGradePct(gain, distanceM);
};

/**
 * The request of a filled form, or the reason that the form is not complete.
 * An empty grade takes the grade of the gain and the distance.
 */
export const stretchRequest = (form: StretchForm): Checked<CreateStretchRequest> => {
  const name = Str.trim(form.name);
  const distanceM = typedMetres(form.distance, form.unit);
  const elevationGainM = typedNumber(form.elevationGainM);
  if (name === "") {
    return { ok: false, reason: "Enter a name." };
  }
  if (distanceM === null || distanceM <= 0) {
    return { ok: false, reason: `Distance must be a positive number of ${form.unit}.` };
  }
  if (elevationGainM === null) {
    return { ok: false, reason: NO_GAIN };
  }
  if (elevationGainM < 0) {
    return { ok: false, reason: "Gain cannot be negative." };
  }
  const avgGradePct = typedNumber(form.avgGradePct) ?? climbGradePct(elevationGainM, distanceM);
  return { ok: true, request: { name, distanceM, elevationGainM, avgGradePct } };
};

/** The later attempt first. The start decides between two attempts of one run. */
const laterFirst = Order.flip(
  Order.combine(
    Order.mapInput(Order.String, ({ date }: StretchAttempt) => date),
    Order.mapInput(Order.Number, ({ startSec }: StretchAttempt) => startSec ?? 0),
  ),
);

/** The attempts of a stretch, newest first. */
const newestFirst = (attempts: ReadonlyArray<StretchAttempt>): ReadonlyArray<StretchAttempt> =>
  Arr.sort(attempts, laterFirst);

/** The fastest time of a stretch, in seconds, or `null` without attempts. */
const bestSeconds = (attempts: ReadonlyArray<StretchAttempt>): number | null =>
  attempts.length === 0
    ? null
    : Arr.reduce(attempts, Infinity, (best, attempt) => Math.min(best, attempt.elapsedSeconds));

/** The highest value of a field over the attempts, or `null`. */
const highest = (
  attempts: ReadonlyArray<StretchAttempt>,
  field: (attempt: StretchAttempt) => number | null,
): number | null => {
  let high: number | null = null;
  for (const attempt of attempts) {
    const value = field(attempt);
    if (value !== null) {
      high = high === null ? value : Math.max(high, value);
    }
  }
  return high;
};

/** The short names of the months, for dates such as `14 Dec`. */
const MONTH_NAMES: ReadonlyArray<string> = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** The day of an ISO date, such as `2026-12-14`, as `14 Dec`. */
const shortDate = (date: string): string => {
  const [, month, day] = Str.split(date, "-");
  return `${Number(day)} ${MONTH_NAMES[Number(month) - 1] ?? ""}`;
};

/** Tells if some attempts are from more than one year, so their dates need the year. */
const spansYears = (attempts: ReadonlyArray<StretchAttempt>): boolean =>
  Arr.dedupe(Arr.map(attempts, ({ date }) => Str.slice(0, 4)(date))).length > 1;

/** The month of an ISO date, such as `2026-12`, as a key. */
const monthKey = (date: string): string => Str.slice(0, 7)(date);

/** The days of the window that the averages of a stretch use. */
const WINDOW_DAYS = 90;

/** The milliseconds of one day. */
const DAY_MS = 86_400_000;

/**
 * The attempts of the last 90 days, newest first. The window ends at the
 * newest attempt, so a stretch that the runner did not run for a while
 * still shows its own history.
 */
const windowAttempts = (attempts: ReadonlyArray<StretchAttempt>): ReadonlyArray<StretchAttempt> => {
  const sorted = newestFirst(attempts);
  const newest = sorted[0];
  if (newest === undefined) {
    return [];
  }
  const from = Date.parse(newest.date) - WINDOW_DAYS * DAY_MS;
  return Arr.filter(sorted, (attempt) => Date.parse(attempt.date) >= from);
};

/** The mean of some numbers, or `null` without numbers. */
const mean = (values: ReadonlyArray<number>): number | null =>
  values.length === 0 ? null : Arr.reduce(values, 0, (sum, value) => sum + value) / values.length;

/** The efficiencies of some attempts that have one. */
const efficiencies = (attempts: ReadonlyArray<StretchAttempt>): ReadonlyArray<number> =>
  Arr.flatMap(attempts, (attempt) =>
    attempt.efficiencyWPerBpm === null ? [] : [attempt.efficiencyWPerBpm],
  );

/** The numbers of one stretch: every attempt, the all-time best, and the means of the 90-day window. */
interface StretchSummary {
  readonly all: ReadonlyArray<StretchAttempt>;
  readonly recent: ReadonlyArray<StretchAttempt>;
  readonly best: number | null;
  readonly averageSeconds: number | null;
  readonly averageEfficiency: number | null;
}

/**
 * The summary of a stretch. The best time is the fastest attempt of all
 * time. The mean time and the mean efficiency use the 90-day window only.
 */
const summaryOf = (stretch: PersonalStretch): StretchSummary => {
  const recent = windowAttempts(stretch.attempts);
  return {
    all: newestFirst(stretch.attempts),
    recent,
    best: bestSeconds(stretch.attempts),
    averageSeconds: mean(Arr.map(recent, (attempt) => attempt.elapsedSeconds)),
    averageEfficiency: mean(efficiencies(recent)),
  };
};

/** A gap in seconds with its sign, such as `-12 s` or `+3 s`. */
const gapText = (seconds: number): string => `${signedWhole(seconds)} s`;

/** The gap of the best time to the mean time, or `null` without attempts. */
const bestGap = (summary: StretchSummary): number | null =>
  summary.best === null || summary.averageSeconds === null
    ? null
    : summary.best - summary.averageSeconds;

/** The tone of a gap to the mean: at or under it, up to 2.5 % over it, or more. */
const gapTone = (gap: number, average: number): ResultTone =>
  gap <= 0 ? "in" : gap / average <= 0.025 ? "under" : "over";

/** A value of a stretch row: the number in its column, with words for a screen reader around it. */
const rowValue = <M>(h: Html.H<M>, before: string, value: string, after: string) =>
  h.span
    .key(`${before}${after}`)
    .children(
      h.span.class("rr-visually-hidden").children(`, ${before}`),
      value,
      h.span.class("rr-visually-hidden").children(after),
    );

/** The column heads of the stretch list. Each row names its values for a screen reader. */
const stretchColumns = <M>(h: Html.H<M>, unit: DistanceUnit) =>
  h.div
    .class("rr-prep-stretch-cols")
    .attr("aria-hidden", "true")
    .children(
      h.span(UNIT_HEADS[unit]),
      h.span("Grade %"),
      h.span("Attempts"),
      h.span("Last"),
      h.span("Change s"),
    );

/** One row of the stretch list: a button that shows the stretch in the detail card. */
const stretchRow = (
  h: Html.H<StretchesMessage>,
  stretch: PersonalStretch,
  chosen: boolean,
  unit: DistanceUnit,
) => {
  const summary = summaryOf(stretch);
  const gap = bestGap(summary);
  const newest = summary.all[0];
  return h.li.key(stretch.id).children(
    h.button
      .class("rr-prep-stretch-row")
      .attrs({ type: "button", "aria-pressed": ariaFlag(chosen) })
      .on("click", StretchesMessage.ChoseStretch({ stretchId: stretch.id }))
      .children(
        h.span.class("rr-prep-stretch-icon").children(terrainIcon(h, stretch)),
        h.b.class("rr-prep-stretch-name").children(stretch.name),
        h.span
          .class("rr-prep-stretch-values")
          .children(
            rowValue(h, "", distanceNumber(stretch.distanceM, unit, 1), ` ${unit}`),
            rowValue(h, "grade ", gradeText(stretch), "%"),
            rowValue(
              h,
              "",
              String(stretch.attempts.length),
              stretch.attempts.length === 1 ? " attempt" : " attempts",
            ),
            rowValue(h, "last ", newest === undefined ? "-" : shortDate(newest.date), ""),
            h.b
              .attr("data-better", String(gap !== null && gap <= 0))
              .children(
                h.span.class("rr-visually-hidden").children(", best against 90-day average "),
                gap === null ? "-" : signedWhole(gap),
                h.span.class("rr-visually-hidden").children(" seconds"),
              ),
          ),
      ),
  );
};

/** The calculated grade, which the empty field shows. */
const gradePlaceholder = (form: StretchForm): string => {
  const grade = formGrade(form);
  return grade === null ? "" : numberText(grade, 1);
};

/** The new stretch form. */
const stretchForm = (h: Html.H<StretchesMessage>, form: StretchForm, state: FormState) =>
  h.form
    .class("rr-form", "rr-prep-stretch-form")
    .attrs({ "aria-label": "New stretch", novalidate: "" })
    .on("submit", () => StretchesMessage.SubmittedForm())
    .children(
      formInput(
        h,
        { name: "name", label: "Name", numeric: false },
        form.name,
        (text) => StretchesMessage.UpdatedField({ field: "name", text }),
        STRETCH_NAME_FIELD,
      ),
      formInput(
        h,
        { name: "distance", label: `Distance (${form.unit})`, numeric: true },
        form.distance,
        (text) => StretchesMessage.UpdatedField({ field: "distance", text }),
      ),
      formInput(
        h,
        { name: "elevationGainM", label: "Gain (m)", numeric: true },
        form.elevationGainM,
        (text) => StretchesMessage.UpdatedField({ field: "elevationGainM", text }),
      ),
      formInput(
        h,
        { name: "avgGradePct", label: "Grade (%)", numeric: true },
        form.avgGradePct,
        (text) => StretchesMessage.UpdatedField({ field: "avgGradePct", text }),
        undefined,
        undefined,
        gradePlaceholder(form),
      ),
      formActions(h, state, "Save stretch", StretchesMessage.ClosedForm()),
    );

/** What the list shows of the stretches: the filter, the archive, and the stretches that pass. */
interface StretchView {
  readonly terrain: TerrainFilter;
  readonly showsArchive: boolean;
  /** The number of all stretches, before the filter. */
  readonly total: number;
  readonly used: ReadonlyArray<PersonalStretch>;
  readonly archived: ReadonlyArray<PersonalStretch>;
}

/** The stretches of a view. The filter holds for the archive too. */
const viewOf = (
  stretches: ReadonlyArray<PersonalStretch>,
  { terrain, showsArchive }: Pick<StretchView, "terrain" | "showsArchive">,
): StretchView => {
  const passing = Arr.filter(
    stretches,
    (stretch) => terrain === "all" || stretchTerrain(stretch) === terrain,
  );
  return {
    terrain,
    showsArchive,
    total: stretches.length,
    used: Arr.filter(passing, ({ archivedAt }) => archivedAt === undefined),
    archived: Arr.filter(passing, ({ archivedAt }) => archivedAt !== undefined),
  };
};

/** The stretches with a row, in the order of the list. */
const listedStretches = (view: StretchView): ReadonlyArray<PersonalStretch> =>
  view.showsArchive ? [...view.used, ...view.archived] : view.used;

/** The filter of the terrain. */
const terrainTabs = (h: Html.H<StretchesMessage>, terrain: TerrainFilter) =>
  h.div.class("rr-prep-stretch-filter").children(
    h.div
      .class("rr-tabs")
      .attrs({ role: "group", "aria-label": "Terrain" })
      .children(
        Arr.map(TerrainFilter.literals, (choice) =>
          h.button
            .key(choice)
            .attrs({ type: "button", "aria-pressed": ariaFlag(terrain === choice) })
            .class("rr-tab")
            .on("click", StretchesMessage.ChoseTerrain({ terrain: choice }))
            .children(TERRAIN_CHOICES[choice].name),
        ),
      ),
  );

/** The count of the archived stretches, with the name when it is one. */
const archiveText = (archived: ReadonlyArray<PersonalStretch>): string =>
  archived.length === 1 ? `1 archived: ${archived[0]?.name ?? ""}` : `${archived.length} archived`;

/** The rows of some stretches. */
const stretchRows = (
  h: Html.H<StretchesMessage>,
  stretches: ReadonlyArray<PersonalStretch>,
  chosen: string | null,
  unit: DistanceUnit,
) => Arr.map(stretches, (stretch) => stretchRow(h, stretch, stretch.id === chosen, unit));

/** The foot of the list: the count of the archived stretches, and their rows when they show. */
const archiveBlock = (
  h: Html.H<StretchesMessage>,
  { archived, showsArchive }: StretchView,
  chosen: string | null,
  unit: DistanceUnit,
) =>
  h.div
    .key("archive")
    .class("rr-prep-stretch-archive")
    .children(
      h.p(
        h.span(archiveText(archived)),
        h.button
          .attrs({
            type: "button",
            "aria-expanded": ariaFlag(showsArchive),
            "aria-label": `${showsArchive ? "Hide" : "Show"} archived stretches`,
          })
          .on("click", StretchesMessage.ToggledArchive())
          .children(showsArchive ? "Hide" : "Show"),
      ),
      showsArchive
        ? h.ul
            .attr("aria-label", "Archived stretches")
            .children(stretchRows(h, archived, chosen, unit))
        : null,
    );

/** The rows of the list with their column heads, or the text of an empty list. */
const listBody = (
  h: Html.H<StretchesMessage>,
  view: StretchView,
  chosen: string | null,
  unit: DistanceUnit,
) => [
  terrainTabs(h, view.terrain),
  listedStretches(view).length === 0 ? null : stretchColumns(h, unit),
  view.used.length === 0
    ? h.p
        .class("rr-muted", "rr-prep-stretch-empty")
        .children(
          view.terrain === "all" || view.archived.length === 0
            ? TERRAIN_CHOICES[view.terrain].none
            : "None in use.",
        )
    : h.ul.key("list").children(stretchRows(h, view.used, chosen, unit)),
  view.archived.length === 0 ? null : archiveBlock(h, view, chosen, unit),
];

/** The list card: the head with the new stretch button, the form, the filter, and a row per stretch. */
const listCard = (
  h: Html.H<StretchesMessage>,
  view: StretchView,
  chosen: string | null,
  form: StretchForm,
  state: FormState,
  unit: DistanceUnit,
) =>
  h.section
    .class("rr-card", "rr-prep-stretch-list")
    .attr("aria-label", "Personal stretches")
    .children(
      h.div.class("rr-prep-stretch-list-head").children(
        h.div(h.h2.class("rr-micro").children("Personal stretches"), h.p("Best vs 90-day average")),
        state._tag === "Closed"
          ? h.button
              .ref(NEW_STRETCH_BUTTON)
              .attr("type", "button")
              .class("rr-button")
              .on("click", StretchesMessage.OpenedForm())
              .children(icon(h, "plus", 14), "New stretch")
          : null,
      ),
      state._tag === "Closed" ? null : stretchForm(h, form, state),
      view.total === 0
        ? h.p.class("rr-muted", "rr-prep-stretch-empty").children("No stretches yet.")
        : listBody(h, view, chosen, unit),
    );

/** One number of the detail head: a micro label and a large value. */
const headStat = <M>(h: Html.H<M>, label: string, value: string) =>
  h.div.key(label).children(h.dt(label), h.dd(value));

/** The Rename, Archive and Delete buttons of a stretch. */
const stretchButtons = (
  h: Html.H<StretchesMessage>,
  { id: stretchId, name, changeSeq, archivedAt }: PersonalStretch,
  isArchiveBlocked: boolean,
) => {
  const isArchived = archivedAt !== undefined;
  const archiveLabel = isArchived ? "Unarchive" : "Archive";
  return h.div.class("rr-prep-stretch-actions").children(
    h.button
      .ref(RENAME_STRETCH_BUTTON)
      .attrs({ type: "button", "aria-label": `Rename ${name}` })
      .class("rr-button", "rr-button-quiet")
      .on("click", StretchesMessage.AskedRename({ stretchId }))
      .children("Rename"),
    h.button
      .ref(ARCHIVE_STRETCH_BUTTON)
      .attrs({ type: "button", "aria-label": `${archiveLabel} ${name}` })
      .class("rr-button", "rr-button-quiet")
      .disabled(isArchiveBlocked)
      .on(
        "click",
        StretchesMessage.AskedArchive({
          stretchId,
          archived: !isArchived,
          baseChangeSeq: changeSeq,
        }),
      )
      .children(archiveLabel),
    h.button
      .ref(DELETE_STRETCH_BUTTON)
      .attrs({ type: "button", "aria-label": `Delete ${name}` })
      .class("rr-button", "rr-button-quiet")
      .on("click", StretchesMessage.AskedDelete({ stretchId }))
      .children(icon(h, "trash", 14), "Delete"),
  );
};

/** The buttons of a stretch, or the question before a delete. */
const stretchActions = (
  h: Html.H<StretchesMessage>,
  stretch: PersonalStretch,
  action: StretchAction,
  old: boolean,
) => {
  const { id: stretchId, name, changeSeq } = stretch;
  if (
    (action._tag !== "Confirming" && action._tag !== "Deleting") ||
    action.stretchId !== stretchId
  ) {
    return stretchButtons(h, stretch, old || action._tag === "Archiving");
  }
  const deleting = action._tag === "Deleting";
  return h.div
    .class("rr-prep-stretch-actions")
    .attrs({ role: "group", "aria-label": `Delete ${name}` })
    .children(
      h.b(`Delete ${name}?`),
      h.button
        .attr("type", "button")
        .class("rr-button", "rr-button-danger")
        .disabled(old || deleting)
        .on("click", StretchesMessage.ConfirmedDelete({ stretchId, baseChangeSeq: changeSeq }))
        .children(deleting ? "Deleting" : "Delete stretch"),
      h.button
        .ref(KEEP_STRETCH_BUTTON)
        .attr("type", "button")
        .class("rr-button", "rr-button-quiet")
        .on("click", StretchesMessage.CancelledDelete({ stretchId }))
        .children("Keep"),
      deleting || action.failure === null
        ? null
        : h.p.attr("role", "alert").class("rr-alert").children(action.failure),
    );
};

/** The rename form of a stretch. */
const stretchRename = (
  h: Html.H<StretchesMessage>,
  { id, name, changeSeq }: PersonalStretch,
  { userId, shown }: { readonly userId: string; readonly shown: boolean },
) =>
  RenameForm(h, {
    key: `rename-${id}`,
    props: { userId, kind: "stretch", id, name, changeSeq, shown },
    onEmit: ({ stored }) => StretchesMessage.ClosedRename({ stretchId: id, stored }),
  });

/** The actions of a stretch, or its rename form in their place. */
type StretchControls = ReturnType<typeof stretchActions> | ReturnType<typeof stretchRename>;

/** The head of the detail card: the name, the shape of the stretch, its actions and the three times. */
const detailHead = (
  h: Html.H<StretchesMessage>,
  stretch: PersonalStretch,
  summary: StretchSummary,
  unit: DistanceUnit,
  controls: StretchControls,
) => {
  const gap = bestGap(summary);
  return h.div
    .class("rr-prep-stretch-head")
    .children(
      h.div(
        h.h2(stretch.name),
        h.p(
          `${distanceText(stretch.distanceM, unit)}, ${signedWhole(stretch.elevationGainM)} m, ${signedTenths(stretch.avgGradePct)}% avg`,
        ),
        controls,
      ),
      h.dl.children(
        headStat(h, "Best", clockText(summary.best)),
        headStat(h, "90-day avg", clockText(summary.averageSeconds)),
        headStat(h, "Vs avg", gap === null ? "-" : gapText(gap)),
      ),
    );
};

/** The size of the efficiency chart, in pixels. CSS scales it to the card. */
const EFF = { height: 150, left: 34, right: 10, top: 10, bottom: 128 };

/** The width of the drawing of the value axis. The rest is for the dot of the first attempt. */
const AXIS_WIDTH = EFF.left - 6;

/** The width of the efficiency chart: the full card, or the right half next to the route map. */
const EFF_WIDTH = { full: 880, split: 426 };

/** The step between the efficiency grid lines, for a range of values. */
const efficiencyStep = (range: number): number =>
  Option.getOrElse(
    Arr.findFirst([0.05, 0.1, 0.25, 0.5, 1], (step) => range / step <= 5),
    () => 2,
  );

/** The scale of the efficiency chart: the grid values and the map from a value to y. */
const efficiencyScale = (
  values: ReadonlyArray<number>,
): { readonly ticks: ReadonlyArray<number>; readonly y: (value: number) => number } => {
  const low = Arr.reduce(values, Infinity, (low, value) => Math.min(low, value));
  const high = Arr.reduce(values, -Infinity, (high, value) => Math.max(high, value));
  const step = efficiencyStep(Math.max(high - low, 0.05));
  const from = Math.floor(low / step) * step;
  const to = Math.max(Math.ceil(high / step) * step, from + step);
  const ticks = Arr.map(
    Arr.range(0, Math.round((to - from) / step)),
    (index) => from + index * step,
  );
  return {
    ticks,
    y: (value) => EFF.bottom - ((value - from) / (to - from)) * (EFF.bottom - EFF.top),
  };
};

/** The months of a date range, from the first to the last, as ISO dates of their first day. */
const monthStarts = (first: string, last: string): ReadonlyArray<string> => {
  const [startYear, startMonth] = Arr.map(Str.split(first, "-"), Number);
  const [endYear, endMonth] = Arr.map(Str.split(last, "-"), Number);
  if (
    startYear === undefined ||
    startMonth === undefined ||
    endYear === undefined ||
    endMonth === undefined
  ) {
    return [];
  }
  const count = (endYear - startYear) * 12 + endMonth - startMonth + 1;
  return Arr.map(Arr.range(0, Math.max(0, count - 1)), (offset) => {
    const index = startMonth - 1 + offset;
    const year = startYear + Math.floor(index / 12);
    return `${year}-${Str.padStart(2, "0")(String((index % 12) + 1))}-01`;
  });
};

/** The mean efficiency of the attempts of one month. */
const monthEfficiency = (attempts: ReadonlyArray<StretchAttempt>, month: string): number | null =>
  mean(efficiencies(Arr.filter(attempts, (attempt) => monthKey(attempt.date) === month)));

/** The change of the mean efficiency from the first to the last month, in percent. */
const efficiencyChange = (
  points: ReadonlyArray<StretchAttempt>,
): { readonly pct: number; readonly from: string; readonly to: string } | null => {
  const first = points[0];
  const last = points[points.length - 1];
  if (first === undefined || last === undefined || monthKey(first.date) === monthKey(last.date)) {
    return null;
  }
  const before = monthEfficiency(points, monthKey(first.date));
  const after = monthEfficiency(points, monthKey(last.date));
  return before === null || after === null || before <= 0
    ? null
    : {
        pct: ((after - before) / before) * 100,
        from: MONTH_NAMES[Number(Str.slice(5, 7)(first.date)) - 1] ?? "",
        to: MONTH_NAMES[Number(Str.slice(5, 7)(last.date)) - 1] ?? "",
      };
};

/** The x position of a date in an efficiency chart of `width`, between the first and the last date. */
const dateX = (date: string, first: string, last: string, width: number): number => {
  const start = Date.parse(first);
  const span = Date.parse(last) - start;
  const usable = width - EFF.left - EFF.right;
  return EFF.left + (span <= 0 ? usable / 2 : ((Date.parse(date) - start) / span) * usable);
};

/** The attempts of a chart: the oldest first, with an efficiency each. */
type ChartAttempt = StretchAttempt & { readonly efficiencyWPerBpm: number };

/** The attempts that have an efficiency, the oldest first. */
const chartAttempts = (recent: ReadonlyArray<StretchAttempt>): ReadonlyArray<ChartAttempt> =>
  Arr.reverse(
    Arr.flatMap(recent, (attempt): ReadonlyArray<ChartAttempt> =>
      attempt.efficiencyWPerBpm === null
        ? []
        : [{ ...attempt, efficiencyWPerBpm: attempt.efficiencyWPerBpm }],
    ),
  );

/** The shaded columns of the first and the last month that the change chip compares. */
const monthShades = <M>(
  h: Html.H<M>,
  points: ReadonlyArray<ChartAttempt>,
  first: string,
  last: string,
  width: number,
) => {
  const months = monthStarts(first, last);
  if (months.length < 2) {
    return [];
  }
  const lastMonth = months[months.length - 1] ?? last;
  const firstEnd = Option.getOrElse(Arr.get(months, 1), () => last);
  const shade = (key: string, from: number, to: number) =>
    h.rect.key(key).attrs({
      x: from.toFixed(1),
      y: String(EFF.top),
      width: Math.max(0, to - from).toFixed(1),
      height: String(EFF.bottom - EFF.top),
      fill: palette.well,
      opacity: ".6",
    });
  return points.length < 2
    ? []
    : [
        shade("first", EFF.left, Math.min(dateX(firstEnd, first, last, width), width - EFF.right)),
        shade("last", Math.max(dateX(lastMonth, first, last, width), EFF.left), width - EFF.right),
      ];
};

/**
 * The efficiency chart: the W/bpm of each attempt over time, the grid,
 * the dashed 90-day mean, which the head names, and the first and the last month shaded. The value
 * axis is a drawing of its own, so it stays in view while the attempts scroll.
 */
const efficiencyChart = <M>(
  h: Html.H<M>,
  points: ReadonlyArray<ChartAttempt>,
  average: number | null,
  width: number,
) => {
  const first = points[0]?.date ?? "";
  const last = points[points.length - 1]?.date ?? "";
  const values = Arr.map(points, (point) => point.efficiencyWPerBpm);
  const scale = efficiencyScale(average === null ? values : [...values, average]);
  const xy = Arr.map(points, (point) => ({
    x: dateX(point.date, first, last, width),
    y: scale.y(point.efficiencyWPerBpm),
    point,
  }));
  const line = Arr.join(
    Arr.map(xy, ({ x, y }, index) => `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`),
    " ",
  );
  const months = monthStarts(first, last);
  const axis = h.svg
    .class("rr-prep-eff-axis")
    .attrs({ viewBox: `0 0 ${AXIS_WIDTH} ${EFF.height}`, "aria-hidden": "true" })
    .style({ flexGrow: String(AXIS_WIDTH) })
    .children(
      Arr.map(scale.ticks, (tick) =>
        h.svgText
          .key(`l${tick}`)
          .attrs({
            x: String(EFF.left - 8),
            y: (scale.y(tick) + 3).toFixed(1),
            "text-anchor": "end",
          })
          .children(numberText(tick, 2)),
      ),
    );
  const plot = h.svg
    .attrs({
      viewBox: `${AXIS_WIDTH} 0 ${width - AXIS_WIDTH} ${EFF.height}`,
      "aria-hidden": "true",
    })
    .style({ flexGrow: String(width - AXIS_WIDTH) })
    .children(
      ...monthShades(h, points, first, last, width),
      ...Arr.map(scale.ticks, (tick) =>
        h.line.key(`g${tick}`).attrs({
          x1: String(EFF.left),
          x2: String(width - EFF.right),
          y1: scale.y(tick).toFixed(1),
          y2: scale.y(tick).toFixed(1),
          stroke: palette.border,
        }),
      ),
      average === null
        ? null
        : h.line.attrs({
            x1: String(EFF.left),
            x2: String(width - EFF.right),
            y1: scale.y(average).toFixed(1),
            y2: scale.y(average).toFixed(1),
            stroke: palette.tick,
            "stroke-dasharray": "3 3",
          }),
      h.path.attrs({ d: line, fill: "none", stroke: palette.deepOlive, "stroke-width": "1.6" }),
      ...Arr.map(xy, ({ x, y, point }, index) =>
        h.circle.key(point.id).attrs({
          cx: x.toFixed(1),
          cy: y.toFixed(1),
          r: index === xy.length - 1 ? "3.5" : "3",
          fill: palette.surface,
          stroke: index === xy.length - 1 ? palette.ink : palette.deepOlive,
          "stroke-width": index === xy.length - 1 ? "1.8" : "1.2",
        }),
      ),
      ...Arr.map(months, (month) =>
        h.svgText
          .key(`m${month}`)
          .attrs({
            x: Math.max(EFF.left, dateX(month, first, last, width)).toFixed(1),
            y: String(EFF.height - 4),
          })
          .children(MONTH_NAMES[Number(Str.slice(5, 7)(month)) - 1] ?? ""),
      ),
    );
  return h.div
    .class("rr-prep-eff-chart")
    .attrs({
      role: "img",
      "aria-label": `Efficiency of the last ${points.length} attempts in W per bpm`,
    })
    .children(axis, plot);
};

/** The efficiency block of the detail card, or `null` with fewer than two efficiencies. */
const efficiencyBlock = <M>(h: Html.H<M>, summary: StretchSummary, width: number) => {
  const points = chartAttempts(summary.recent);
  const newest = points[points.length - 1];
  const oldest = points[0];
  if (points.length < 2 || newest === undefined || oldest === undefined) {
    return null;
  }
  const change = efficiencyChange(points);
  return h.div.class("rr-prep-eff").children(
    h.div.class("rr-prep-eff-head").children(
      h.div(
        h.h3.class("rr-micro").children("Efficiency (W/bpm)"),
        h.p(
          `Last ${points.length} attempts (${shortDate(oldest.date)} to ${shortDate(newest.date)})`,
        ),
        summary.averageEfficiency === null
          ? null
          : h.p
              .class("rr-prep-eff-avg")
              .children(`90-day avg ${numberText(summary.averageEfficiency, 2)}`),
      ),
      h.div.class("rr-prep-eff-value").children(
        h.p(h.b(numberText(newest.efficiencyWPerBpm, 2))),
        change === null
          ? null
          : h.span
              .class("rr-prep-eff-chip")
              .attr("data-up", String(change.pct >= 0))
              .children(`${signedTenths(change.pct)}% ${change.to} vs ${change.from}`),
      ),
    ),
    h.div
      .class("rr-prep-chart-scroll")
      .attrs({
        tabindex: "0",
        role: "region",
        "aria-label": "Efficiency chart",
        "data-open": "newest",
      })
      .children(efficiencyChart(h, points, summary.averageEfficiency, width)),
  );
};

/** The efficiency bar of an attempt: the value against the 90-day mean, which sits at the middle tick. */
const efficiencyBar = <M>(
  h: Html.H<M>,
  value: number | null,
  average: number | null,
  spread: number,
) => {
  if (value === null || average === null || spread <= 0) {
    return null;
  }
  const share = Math.min(1, Math.max(0.04, 0.5 + (value - average) / (2 * spread)));
  return h.span
    .class("rr-prep-eff-bar")
    .attrs({ "aria-hidden": "true", "data-better": String(value >= average) })
    .children(h.span.style({ width: `${Math.round(share * 100)}%` }), h.i);
};

/** The widest distance of an efficiency from the mean, with a margin, so every bar fits. */
const efficiencySpread = (
  attempts: ReadonlyArray<StretchAttempt>,
  average: number | null,
): number =>
  average === null
    ? 0
    : Arr.reduce(efficiencies(attempts), 0, (wide, value) =>
        Math.max(wide, Math.abs(value - average)),
      ) * 1.25;

/** The chip of a row: the newest attempt, the best time, or both. */
const rowChip = <M>(h: Html.H<M>, latest: boolean, best: boolean) =>
  latest || best
    ? h.span
        .class("rr-prep-row-chip")
        .children(latest && best ? "Latest and best" : latest ? "Latest" : "Best")
    : null;

/** The context that every row of the attempts table shares. */
interface RowContext {
  readonly stretch: PersonalStretch;
  readonly summary: StretchSummary;
  readonly highestBpm: number | null;
  readonly spread: number;
  readonly unit: DistanceUnit;
  readonly withYear: boolean;
}

/** One row of the attempts table. */
const attemptRow = <M>(
  h: Html.H<M>,
  attempt: StretchAttempt,
  index: number,
  context: RowContext,
) => {
  const { stretch, summary } = context;
  const gap =
    summary.averageSeconds === null ? null : attempt.elapsedSeconds - summary.averageSeconds;
  const bar = heartRateBar(attempt.averageHeartRateBpm, context.highestBpm);
  const pace = stretch.distanceM > 0 ? attempt.elapsedSeconds / (stretch.distanceM / 1000) : null;
  return h.tr
    .key(attempt.id)
    .attr("data-latest", index === 0 ? "true" : undefined)
    .children(
      rowHead(h).children(
        h.span
          .class("rr-prep-date")
          .children(
            context.withYear
              ? `${shortDate(attempt.date)} ${Str.slice(0, 4)(attempt.date)}`
              : shortDate(attempt.date),
            rowChip(h, index === 0, attempt.elapsedSeconds === summary.best),
          ),
      ),
      h.td.class("rr-num", "rr-prep-time-cell").children(clockText(attempt.elapsedSeconds)),
      h.td.class("rr-num").children(paceNumber(pace, context.unit)),
      h.td.class("rr-num").children(numberText(attempt.averagePowerW)),
      h.td
        .class("rr-num")
        .children(
          h.span
            .class("rr-prep-hr")
            .children(
              numberText(attempt.averageHeartRateBpm),
              bar === null ? null : heartRateMicroBar(h, bar),
            ),
        ),
      h.td
        .class("rr-num")
        .children(
          h.span
            .class("rr-prep-eff-cell")
            .children(
              efficiencyBar(
                h,
                attempt.efficiencyWPerBpm,
                summary.averageEfficiency,
                context.spread,
              ),
              h.span(numberText(attempt.efficiencyWPerBpm, 2)),
            ),
        ),
      h.td
        .class("rr-num")
        .children(
          gap === null || summary.averageSeconds === null
            ? null
            : resultPill(h, gapTone(gap, summary.averageSeconds), signedWhole(gap), ""),
        ),
    );
};

const attemptColumns = (unit: DistanceUnit): ReadonlyArray<readonly [string, boolean]> => [
  ["Date", false],
  ["Time", true],
  [`Pace /${unit}`, true],
  ["Power W", true],
  ["HR bpm", true],
  ["Efficiency W/bpm", true],
  ["Vs 90-day avg s", true],
];

/** The count of attempts in the head of the table, such as `8 in 90 days` or `12, 8 in 90 days`. */
const attemptCount = (summary: StretchSummary): string =>
  summary.all.length === summary.recent.length
    ? `${summary.recent.length} in 90 days`
    : `${summary.all.length}, ${summary.recent.length} in 90 days`;

/** The words for how far the search for attempts is. */
const MATCHING_TEXTS: Readonly<Record<StretchMatching, string>> = {
  none: "No GPS line",
  pending: "Searching runs",
  done: "",
};

/**
 * How far the search for attempts is. The region stays in the page after the
 * search, so a screen reader hears each change.
 */
const matchingStatus = <M>(h: Html.H<M>, matching: StretchMatching) =>
  h.span
    .class("rr-prep-matching")
    .attrs({ role: "status", "data-matching": matching })
    .children(MATCHING_TEXTS[matching]);

/** The attempts block: the head and the table of every attempt, newest first. */
const attemptsBlock = <M>(
  h: Html.H<M>,
  stretch: PersonalStretch,
  summary: StretchSummary,
  unit: DistanceUnit,
) => {
  const context: RowContext = {
    stretch,
    summary,
    highestBpm: highest(summary.all, (attempt) => attempt.averageHeartRateBpm),
    spread: efficiencySpread(summary.all, summary.averageEfficiency),
    unit,
    withYear: spansYears(summary.all),
  };
  return h.div.class("rr-prep-attempts").children(
    h.div
      .class("rr-prep-attempts-head")
      .children(
        h.h3.class("rr-micro").children(`Attempts (${attemptCount(summary)})`),
        stretch.matching === undefined ? null : matchingStatus(h, stretch.matching),
        summary.averageEfficiency === null ? null : h.p("Newest first"),
      ),
    summary.all.length === 0
      ? h.p.class("rr-muted").children("No attempts.")
      : h.div
          .class("rr-table-wrap")
          .attrs({ tabindex: "0", role: "region", "aria-label": `${stretch.name} attempts` })
          .children(
            h.table
              .class("rr-prep-attempt-table")
              .attr("aria-label", `${stretch.name} attempts`)
              .children(
                h.thead(
                  h.tr(
                    Arr.map(attemptColumns(unit), ([label, numeric]) =>
                      h.th
                        .key(label)
                        .attr("scope", "col")
                        .class(numeric ? "rr-num" : "")
                        .children(label),
                    ),
                  ),
                ),
                h.tbody(
                  Arr.map(summary.all, (attempt, index) => attemptRow(h, attempt, index, context)),
                ),
              ),
          ),
  );
};

/**
 * The middle of the detail card. With a map or a profile, the ground sits on
 * the left and the efficiency chart on the right. Without them, the efficiency
 * chart takes the full width.
 */
const detailMiddle = <M>(
  h: Html.H<M>,
  stretch: PersonalStretch,
  summary: StretchSummary,
  route: SavedRoute | undefined,
  unit: DistanceUnit,
) =>
  hasGround(stretch, route)
    ? h.div
        .class("rr-prep-stretch-split")
        .children(
          stretchGround(h, stretch, route, unit),
          efficiencyBlock(h, summary, EFF_WIDTH.split),
        )
    : [stretchGround(h, stretch, route, unit), efficiencyBlock(h, summary, EFF_WIDTH.full)];

/** The detail card of the chosen stretch: the head, the ground and efficiency split, and the attempts. */
const detailCard = (
  h: Html.H<StretchesMessage>,
  stretch: PersonalStretch,
  route: SavedRoute | undefined,
  unit: DistanceUnit,
  controls: StretchControls,
) => {
  const summary = summaryOf(stretch);
  return h.article
    .key(stretch.id)
    .class("rr-card", "rr-prep-stretch-detail")
    .attr("aria-label", stretch.name)
    .children(
      detailHead(h, stretch, summary, unit, controls),
      detailMiddle(h, stretch, summary, route, unit),
      attemptsBlock(h, stretch, summary, unit),
    );
};

/** The saved route of a stretch, when the stretch has one and the routes are loaded. */
const stretchRoute = (
  routes: ReadonlyArray<SavedRoute>,
  stretch: PersonalStretch,
): SavedRoute | undefined =>
  stretch.routeId === null
    ? undefined
    : Option.getOrUndefined(Arr.findFirst(routes, (route) => route.id === stretch.routeId));

/** The chosen stretch, or the first one. */
const chosenStretch = (
  stretches: ReadonlyArray<PersonalStretch>,
  chosen: string | null,
): PersonalStretch | undefined =>
  Option.getOrElse(
    Arr.findFirst(stretches, (stretch) => stretch.id === chosen),
    () => stretches[0],
  );

/** The stretch that takes the place of a deleted one: the next in the list, else the one before it. */
const nextStretchId = (
  stretches: ReadonlyArray<PersonalStretch>,
  stretchId: string,
): string | null =>
  Option.match(
    Arr.findFirstIndex(stretches, ({ id }) => id === stretchId),
    {
      onNone: () => stretches[0]?.id ?? null,
      onSome: (index) => (stretches[index + 1] ?? stretches[index - 1])?.id ?? null,
    },
  );

/**
 * The stretch to show after the archive of `stretchId`, or its way back. A
 * stretch that leaves the list gives its place to the next one.
 */
const chosenAfterArchive = (
  stretches: ReadonlyArray<PersonalStretch>,
  model: Pick<StretchView, "terrain" | "showsArchive"> & { readonly chosen: string | null },
  stretchId: string,
  archived: boolean,
): string | null => {
  const listed = listedStretches(viewOf(stretches, model));
  const shown = chosenStretch(listed, model.chosen)?.id ?? null;
  const isHidden = archived && !model.showsArchive && shown === stretchId;
  return isHidden ? nextStretchId(listed, stretchId) : shown;
};

/**
 * The Personal Stretches: a list of the stretches with the gap of the best
 * time to the 90-day mean, and a detail card for the chosen stretch with
 * its times, its line on a map, its elevation profile, the efficiency over
 * its attempts, and every attempt with pace, power, heart rate, efficiency
 * and the gap to the mean. A filter shows the climbs or the flat stretches.
 * The runner can rename, archive and delete the chosen stretch. A form in the
 * list card adds a new stretch.
 */
export const StretchesLibrary = Html.component({
  name: "StretchesLibrary",
  props: Schema.Struct({ userId: Schema.String, shown: Schema.Boolean }),
  model: Schema.Struct({
    form: StretchForm,
    state: FormState,
    /** The outcome of the last write. */
    notice: Schema.NullOr(Schema.String),
    action: StretchAction,
    chosen: Schema.NullOr(Schema.String),
    terrain: TerrainFilter,
    showsArchive: Schema.Boolean,
    /** The number of the last create, and its stretch. */
    seq: Schema.Int,
    attempt: Schema.NullOr(StretchCreate),
    /** The names that the runner stored on this page, the last one at the end. */
    names: Schema.Array(StoredName),
  }),
  message: StretchesMessage,
  // After Back or Forward, no command waits for the answer of a write.
  restore: (model) => ({
    ...model,
    state: keptForm(model.state),
    action: restoredAction(model.action),
  }),
  queries: {
    stretches: { query: ListStretches, args: userQueryArgs },
    routes: { query: ListRoutes, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
  },
})
  .make({
    init: () => ({
      form: emptyForm("km"),
      state: FormState.Closed(),
      notice: null,
      action: StretchAction.None(),
      chosen: null,
      terrain: "all",
      showsArchive: false,
      seq: 0,
      attempt: null,
      names: [],
    }),
    update: {
      OpenedForm: ($) =>
        $.evolve({
          state: FormState.Open(),
          form: emptyForm(unitOf($.queries.settings)),
          notice: null,
        }).run(HtmlCommand.focus(STRETCH_NAME_FIELD, () => Component.noop)),
      UpdatedField: ($, { field, text }) =>
        $.model.state._tag === "Saving"
          ? $.evolve({})
          : $.evolve({ form: (form) => ({ ...form, [field]: text }) }),
      ClosedForm: ($) =>
        $.evolve({ state: FormState.Closed() }).run(
          HtmlCommand.focus(NEW_STRETCH_BUTTON, () => Component.noop),
        ),
      SubmittedForm: ($) =>
        submitForm($.model.state, stretchRequest($.model.form), {
          ignore: () => $.evolve({}),
          send: (content) => {
            const { attempt } = $.model;
            const seq = $.model.seq + 1;
            const next = $.evolve({ state: FormState.Saving(), seq });
            return isRepeat(attempt, content)
              ? next.run(CreateStretch.make({ writer: writerOf($.props.userId), seq, attempt }))
              : next.run(
                  MakeId.make().pipe(
                    Command.map((id) => StretchesMessage.NamedStretch({ id, content })),
                  ),
                );
          },
          fail: (reason) => $.evolve({ state: FormState.Failed({ reason }) }),
        }),
      NamedStretch: ($, { id, content }) =>
        $.evolve({ attempt: () => ({ id, content }) }).run(
          CreateStretch.make({
            writer: writerOf($.props.userId),
            seq: $.model.seq,
            attempt: { id, content },
          }),
        ),
      SavedStretch: ($, { seq, name }) => {
        const { state, attempt } = answeredForm($.model, seq, null);
        const next = $.evolve({ state, attempt: () => attempt, notice: `Saved: ${name}` });
        return state === $.model.state ? next : next.run(focusWhenLost(NEW_STRETCH_BUTTON));
      },
      FailedStretch: ($, { seq, reason }) => {
        const { state, attempt } = answeredForm($.model, seq, reason);
        const next = $.evolve({ state, attempt: () => attempt });
        return state === $.model.state ? next : next.run(focusWhenLost(STRETCH_NAME_FIELD));
      },
      ChoseStretch: ($, { stretchId }) => $.evolve({ chosen: stretchId }),
      AskedRename: ($, { stretchId }) =>
        $.evolve({ action: () => StretchAction.Renaming({ stretchId }), notice: null }),
      ClosedRename: ($, { stretchId, stored }) =>
        $.evolve({
          action: (action) => endedAction(action, stretchId),
          names: (names) => (stored === null ? names : [...names, stored]),
        }).run(focusWhenLost(RENAME_STRETCH_BUTTON)),
      AskedDelete: ($, { stretchId }) =>
        $.evolve({
          action: () => StretchAction.Confirming({ stretchId, failure: null }),
          notice: null,
        }).run(HtmlCommand.focus(KEEP_STRETCH_BUTTON, () => Component.noop)),
      CancelledDelete: ($) =>
        $.evolve({ action: () => StretchAction.None() }).run(
          HtmlCommand.focus(DELETE_STRETCH_BUTTON, () => Component.noop),
        ),
      ConfirmedDelete: ($, { stretchId, baseChangeSeq }) =>
        $.model.action._tag === "Deleting"
          ? $.evolve({})
          : $.evolve({ action: () => StretchAction.Deleting({ stretchId }) }).run(
              DeleteStretch.make({ writer: writerOf($.props.userId), stretchId, baseChangeSeq }),
            ),
      DeletedStretch: ($, { stretchId }) => {
        const stretches = listedStretches(
          viewOf(shownValue($.queries.stretches)?.stretches ?? [], $.model),
        );
        const shown = chosenStretch(stretches, $.model.chosen)?.id ?? null;
        const next = nextStretchId(stretches, stretchId);
        return $.evolve({
          action: (action) => endedAction(action, stretchId),
          notice: "Stretch deleted.",
          chosen: () => (shown === stretchId ? next : shown),
        }).run(
          next === null ? emptyListFocus($.model.state) : focusWhenLost(DELETE_STRETCH_BUTTON),
        );
      },
      FailedDelete: ($, { stretchId, reason }) =>
        actionStretch($.model.action) === stretchId
          ? $.evolve({ action: (action) => failedDelete(action, reason) }).run(
              focusWhenLost(KEEP_STRETCH_BUTTON),
            )
          : $.evolve({ notice: `Stretch not deleted: ${reason}` }),
      ChoseTerrain: ($, { terrain }) => $.evolve({ terrain: () => terrain }),
      ToggledArchive: ($) => $.evolve({ showsArchive: !$.model.showsArchive }),
      AskedArchive: ($, { stretchId, archived, baseChangeSeq }) =>
        $.model.action._tag === "Archiving"
          ? $.evolve({})
          : $.evolve({ action: () => StretchAction.Archiving({ stretchId }), notice: null }).run(
              ArchiveStretch.make({
                writer: writerOf($.props.userId),
                stretchId,
                archived,
                baseChangeSeq,
              }),
            ),
      ArchivedStretch: ($, { stretchId, archived }) => {
        const stretches = shownValue($.queries.stretches)?.stretches ?? [];
        const next = chosenAfterArchive(stretches, $.model, stretchId, archived);
        return $.evolve({
          action: (action) => endedAction(action, stretchId),
          notice: archived ? "Stretch archived." : "Stretch unarchived.",
          chosen: () => next,
        }).run(
          next === null ? emptyListFocus($.model.state) : focusWhenLost(ARCHIVE_STRETCH_BUTTON),
        );
      },
      FailedArchive: ($, { stretchId, archived, reason }) =>
        $.evolve({
          action: (action) => endedAction(action, stretchId),
          notice: `Stretch not ${archived ? "archived" : "unarchived"}: ${reason}`,
        }).run(focusWhenLost(ARCHIVE_STRETCH_BUTTON)),
    },
    view: (h, model) =>
      h.section
        .class("rr-prep-stretches")
        .attr("aria-label", "Stretches")
        .children(
          model.notice === null
            ? null
            : h.p.attr("role", "status").class("rr-status").children(model.notice),
          oldBanner(h, [h.queries.stretches, h.queries.routes, h.queries.settings]),
          unreadableNotice(h, "stretch", shownValue(h.queries.stretches)?.unreadableIds),
          unreadableNotice(h, "attempt", shownValue(h.queries.stretches)?.incompleteIds),
          unsavedChanges(
            h,
            h.props.shown &&
              model.state._tag !== "Closed" &&
              !Equal.equals(model.form, emptyForm(model.form.unit)),
          ),
          AsyncResult.match(keptResult(h.queries.stretches), {
            onInitial: () => loading(h),
            onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
            onSuccess: ({ value }) => {
              const unit = unitOf(h.queries.settings);
              const view = viewOf(withStoredNames(value.stretches, model.names), model);
              const chosen = chosenStretch(listedStretches(view), model.chosen);
              return h.div
                .class("rr-prep-stretch-body")
                .children(
                  listCard(h, view, chosen?.id ?? null, model.form, model.state, unit),
                  chosen === undefined
                    ? null
                    : detailCard(
                        h,
                        chosen,
                        stretchRoute(shownValue(h.queries.routes)?.routes ?? [], chosen),
                        unit,
                        model.action._tag === "Renaming" && model.action.stretchId === chosen.id
                          ? stretchRename(h, chosen, h.props)
                          : stretchActions(h, chosen, model.action, isOld(h.queries.stretches)),
                      ),
                );
            },
          }),
        ),
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        ListStretches.layer,
        ListRoutes.layer,
        GetSettings.layer,
        CreateStretch.layer,
        DeleteStretch.layer,
        ArchiveStretch.layer,
      ),
    ),
  );

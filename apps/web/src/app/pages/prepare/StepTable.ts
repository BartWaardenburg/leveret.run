/**
 * The steps of the workout builder: a row per step with its kind, its length
 * and its target, a group for each repeat, and the buttons that add, copy,
 * move and remove them. Each control names its step, and the focus follows
 * the step that the runner changed.
 */
import type { WorkoutStep, WorkoutStepKind } from "@leveret/contract/Workout";
import { icon, type IconName } from "@leveret/ui/components/icons";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { Component } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { clockText, MISSING, numberText } from "../../format.ts";
import { blockColor } from "../../miniStrip.ts";
import type { PowerDisplay } from "../../units.ts";
import { rowHead } from "../../view.ts";
import { bandPct } from "../../workoutCatalogue.ts";
import {
  type EndType,
  fieldText,
  type FieldValue,
  type RowField,
  type TargetType,
  targetUnit,
} from "./stepFields.ts";
import { BuilderMessage } from "./workoutCommands.ts";
import {
  draftOf,
  fieldAt,
  fieldProblem,
  type FieldPlace,
  type saveProblem,
  type WorkoutEdit,
} from "./workoutEdit.ts";
import {
  KIND_NAMES,
  type MoveBy,
  nameInText,
  neighbourOf,
  nodeNames,
  placeOf,
  type RepeatNode,
  type StepNode,
  type WorkoutTree,
} from "./workoutTree.ts";

/** An input of a row, by the number of its node and its field. */
const FIELD_REF = Html.ref("WorkoutField", "input");

/** A button of a row, by the number of its node and its action. */
const ACTION_REF = Html.ref("WorkoutRowAction", "button");

/** The first button that adds a step, by the number of the repeat, or 0 for the workout. */
const ADD_REF = Html.ref("WorkoutAdd", "button");

/** A button of a row. */
type RowAction = "up" | "down" | "copy" | "remove";

const fieldKey = ({ id, field }: FieldPlace): string => `${id}-${field}`;
const actionKey = (id: number, action: RowAction): string => `${id}-${action}`;

const focusField = (place: FieldPlace) =>
  HtmlCommand.focus(FIELD_REF.at(fieldKey(place)), () => Component.noop);
const focusAction = (id: number, action: RowAction) =>
  HtmlCommand.focus(ACTION_REF.at(actionKey(id, action)), () => Component.noop);
type FocusCommand = ReturnType<typeof focusField>;

/** Focuses the first button that adds a step to a repeat, or to the workout with `null`. */
export const focusAdd = (repeatId: number | null): FocusCommand =>
  HtmlCommand.focus(ADD_REF.at(repeatId ?? 0), () => Component.noop);

/** Focuses the first field of a new row, or its first button for a step that ends with the lap button. */
export const focusRow = (tree: WorkoutTree, id: number): FocusCommand => {
  const node = placeOf(tree, id)?.node;
  if (node?.type === "step" && node.step.end.type === "button") {
    return focusAction(id, "copy");
  }
  return focusField({ id, field: node?.type === "repeat" ? "count" : "length" });
};

/** Focuses the button of a move again, or the other one when the row is at an end. */
export const focusMoved = (tree: WorkoutTree, id: number, by: MoveBy): FocusCommand => {
  const place = placeOf(tree, id);
  const isFirst = place?.index === 0;
  const isLast = place !== null && place.index === place.count - 1;
  return focusAction(id, (by === -1 && !isFirst) || isLast ? "up" : "down");
};

/** Focuses the row that takes the place of a removed one, or the button that adds a step. */
export const focusAfterRemoval = (before: WorkoutTree, id: number): FocusCommand => {
  const neighbour = neighbourOf(before, id);
  return neighbour === null
    ? focusAdd(placeOf(before, id)?.repeat?.id ?? null)
    : focusAction(neighbour, "remove");
};

/** Focuses the control that repairs the reason of a refused save. */
export const focusProblem = (
  problem: NonNullable<ReturnType<typeof saveProblem>>,
): FocusCommand | null => {
  switch (problem._tag) {
    case "NoSteps":
      return focusAdd(null);
    case "EmptyRepeat":
      return focusAdd(problem.id);
    case "Field":
      return focusField(problem);
    case "Extent":
      return null;
  }
};

/** What the rows of the table share. */
export interface StepTableContext {
  readonly edit: WorkoutEdit;
  readonly unit: DistanceUnit;
  readonly cpWatts: number;
  readonly display: PowerDisplay;
  /** The step that the chart marks. */
  readonly activeId: number | null;
}

/** The names of the rows, which the labels of the controls use. */
interface RowContext extends StepTableContext {
  readonly names: ReadonlyMap<number, string>;
}

/** A line under the control that must change before a save. */
const problemLine = <M>(h: Html.H<M>, key: string, id: string, text: string) =>
  h.p.key(`problem-${key}`).class("rr-prep-problem").attrs({ id, role: "alert" }).children(text);

/** The label of a field: the name of the row and the unit. */
const fieldLabel = (name: string, field: RowField, { unit }: FieldValue): string => {
  switch (field) {
    case "count":
      return Str.replace("Repeat", "Repeats")(name);
    case "high":
      return `${name} up to (${unit})`;
    case "length":
    case "low":
      return `${name} (${unit})`;
  }
};

/** The attributes of the input of a field. A time is text, because it has a colon. */
const inputAttrs = ({ form, min, max, digits }: FieldValue) =>
  form === "clock"
    ? { type: "text" }
    : {
        type: "number",
        inputmode: digits === 0 ? "numeric" : "decimal",
        min: String(min),
        max: String(max),
        step: digits === 0 ? "1" : "any",
      };

const problemId = (place: FieldPlace): string => `workout-problem-${fieldKey(place)}`;

/** An input of a row. It shows the text of the runner, and commits it on blur or Enter. */
const fieldInput = (h: Html.H<BuilderMessage>, context: RowContext, place: FieldPlace) => {
  const { edit, unit, names } = context;
  const shown = fieldAt(edit, place, unit);
  if (shown === null) {
    return null;
  }
  const wrong = fieldProblem(edit, place, unit) !== null;
  return h.span
    .key(place.field)
    .class("rr-prep-field")
    .attrs({ "data-field": place.field, "data-wrong": wrong ? "true" : undefined })
    .children(
      h.input
        .ref(FIELD_REF.at(fieldKey(place)))
        .attrs({
          ...inputAttrs(shown),
          name: fieldKey(place),
          autocomplete: "off",
          "aria-label": fieldLabel(names.get(place.id) ?? "", place.field, shown),
          "aria-invalid": wrong ? "true" : undefined,
          "aria-describedby": wrong ? problemId(place) : undefined,
        })
        .value(draftOf(edit, place)?.text ?? fieldText(shown))
        .on("input", ({ value: text }) => BuilderMessage.TypedField({ place, text }))
        .on("change", ({ value: text }) => BuilderMessage.CommittedField({ place, text }))
        .on("keydown", ({ key }) =>
          key === "Enter" ? BuilderMessage.CommittedDraft({ place }) : undefined,
        ),
      place.field === "count" ? h.span.attr("aria-hidden", "true").children("x") : null,
    );
};

/** The limits of the wrong fields of a cell. */
const fieldProblems = (
  h: Html.H<BuilderMessage>,
  { edit, unit }: RowContext,
  id: number,
  fields: ReadonlyArray<RowField>,
) =>
  Arr.flatMap(fields, (field) => {
    const place = { id, field };
    const text = fieldProblem(edit, place, unit);
    return text === null ? [] : [problemLine(h, field, problemId(place), text)];
  });

/** The attributes of a select, and the line under it when the step cannot take its last choice. */
const refusalOf = (
  h: Html.H<BuilderMessage>,
  { edit: { refused } }: RowContext,
  id: number,
  select: "end" | "target",
) => {
  const lineId = `workout-refusal-${id}-${select}`;
  return refused?.id === id && refused.select === select
    ? { describedBy: lineId, line: problemLine(h, "refused", lineId, refused.text) }
    : { describedBy: undefined, line: null };
};

/** A select of a row. The browser gives one of the option values back. */
const rowSelect = <Value extends string>(
  h: Html.H<BuilderMessage>,
  label: string,
  value: Value,
  options: ReadonlyArray<readonly [Value, string]>,
  chose: (value: Value) => BuilderMessage,
  describedBy?: string,
) =>
  h.select
    .class("rr-select", "rr-prep-select")
    .attrs({ "aria-label": label, "aria-describedby": describedBy })
    .value(value)
    .on("change", ({ value: text }) => {
      const chosen = Arr.findFirst(options, ([option]) => option === text);
      return chosen._tag === "Some" ? chose(chosen.value[0]) : undefined;
    })
    .children(
      Arr.map(options, ([option, name]) =>
        h.option
          .key(option)
          .attr("value", option)
          .selected(option === value)
          .children(name),
      ),
    );

const KINDS: ReadonlyArray<WorkoutStepKind> = ["warm-up", "work", "recovery", "cool-down"];

/** The kind of a step with its colour, and the name of a step that has its own. */
const kindCell = (
  h: Html.H<BuilderMessage>,
  id: number,
  step: WorkoutStep,
  name: string,
  cpWatts: number,
) => {
  const { kind } = step;
  return h.div.class("rr-prep-kind").children(
    h.i.style({ background: blockColor({ kind, ...bandPct(step, cpWatts) }) }),
    rowSelect(
      h,
      `${name} kind`,
      kind,
      Arr.map(KINDS, (option) => [option, KIND_NAMES[option]] as const),
      (chosen) => BuilderMessage.ChoseKind({ id, kind: chosen }),
    ),
    step.name === KIND_NAMES[kind] ? null : h.small(step.name),
  );
};

/** The length of a step and its unit, or the lap button. */
const lengthCell = (h: Html.H<BuilderMessage>, context: RowContext, node: StepNode) => {
  const { id, step } = node;
  const options: ReadonlyArray<readonly [EndType, string]> = [
    ["seconds", "min"],
    ["meters", context.unit],
    ["button", "Lap"],
  ];
  const refusal = refusalOf(h, context, id, "end");
  return h.div.class("rr-prep-length").children(
    fieldInput(h, context, { id, field: "length" }),
    rowSelect(
      h,
      `${context.names.get(id) ?? ""} ends on`,
      step.end.type,
      options,
      (end) => BuilderMessage.ChoseEnd({ id, end }),
      refusal.describedBy,
    ),
    ...fieldProblems(h, context, id, ["length"]),
    refusal.line,
  );
};

/** The low and the high edge of a target and its unit, or no target. */
const targetCell = (h: Html.H<BuilderMessage>, context: RowContext, node: StepNode) => {
  const { id, step } = node;
  const powers = ["percentCp", "watts", "paceSecPerKm", "heartRateBpm"] as const;
  const options: ReadonlyArray<readonly [TargetType, string]> = [
    ...Arr.map(powers, (type) => [type, targetUnit(type, context.unit)] as const),
    ["none", "Open"],
  ];
  const refusal = refusalOf(h, context, id, "target");
  return h.div.class("rr-prep-target").children(
    fieldInput(h, context, { id, field: "low" }),
    step.target.type === "none" ? null : h.span.key("to").children("to"),
    fieldInput(h, context, { id, field: "high" }),
    rowSelect(
      h,
      `${context.names.get(id) ?? ""} target`,
      step.target.type,
      options,
      (target) => BuilderMessage.ChoseTarget({ id, target }),
      refusal.describedBy,
    ),
    ...fieldProblems(h, context, id, ["low", "high"]),
    refusal.line,
  );
};

/** The low and the high watts of a target at the CP, or `-` without a power target. */
const bandWatts = ({ target }: WorkoutStep, cpWatts: number): readonly [string, string] => {
  switch (target.type) {
    case "percentCp":
      return [
        numberText((cpWatts * target.lowPct) / 100),
        numberText((cpWatts * target.highPct) / 100),
      ];
    case "watts":
      return [numberText(target.minWatts), numberText(target.maxWatts)];
    case "paceSecPerKm":
    case "heartRateBpm":
    case "none":
      return [MISSING, MISSING];
  }
};

/** The buttons of a row: up, down, copy and remove. */
const rowActions = (h: Html.H<BuilderMessage>, { edit, names }: RowContext, id: number) => {
  const place = placeOf(edit.tree, id);
  const name = nameInText(names, id);
  const action = (
    kind: RowAction,
    glyph: IconName,
    label: string,
    message: BuilderMessage,
    disabled = false,
  ) =>
    h.button
      .key(kind)
      .ref(ACTION_REF.at(actionKey(id, kind)))
      .class("rr-prep-act")
      .attrs({ type: "button", "aria-label": label, title: label })
      .disabled(disabled)
      .on("click", message)
      .children(icon(h, glyph, 14));
  return h.div
    .class("rr-prep-acts")
    .children(
      action(
        "up",
        "up",
        `Move ${name} up`,
        BuilderMessage.MovedNode({ id, by: -1 }),
        place?.index === 0,
      ),
      action(
        "down",
        "down",
        `Move ${name} down`,
        BuilderMessage.MovedNode({ id, by: 1 }),
        place !== null && place.index === place.count - 1,
      ),
      action("copy", "copy", `Copy ${name}`, BuilderMessage.CopiedNode({ id })),
      action("remove", "trash", `Remove ${name}`, BuilderMessage.RemovedNode({ id })),
    );
};

/** One row of the step table. */
const stepRow = (h: Html.H<BuilderMessage>, context: RowContext, node: StepNode) => {
  const { id, step } = node;
  return h.tr
    .key(`n${id}`)
    .class("rr-prep-row")
    .attrs({
      role: "row",
      "data-kind": step.kind,
      "data-edited": context.activeId === id ? "true" : undefined,
    })
    .on("focusin", BuilderMessage.FocusedRow({ id }))
    .children(
      rowHead(h)
        .attr("role", "rowheader")
        .children(kindCell(h, id, step, context.names.get(id) ?? "", context.cpWatts)),
      h.td
        .key("length")
        .attr("role", "cell")
        .children(lengthCell(h, context, node)),
      h.td
        .key("target")
        .attr("role", "cell")
        .children(targetCell(h, context, node)),
      context.display.unit === "W"
        ? Arr.map(bandWatts(step, context.cpWatts), (watts, index) =>
            h.td
              .key(index === 0 ? "from" : "to")
              .class("rr-prep-watts")
              .attrs({ role: "cell", "data-edge": index === 0 ? "from" : "to" })
              .children(watts),
          )
        : null,
      h.td
        .key("actions")
        .attr("role", "cell")
        .children(rowActions(h, context, id)),
    );
};

/** The time of a repeat block as text, or `null` when a step of the block has no time. */
const repeatText = ({ steps, count }: RepeatNode): string | null =>
  steps.length > 0 && Arr.every(steps, ({ step }) => step.end.type === "seconds")
    ? `${clockText(
        count *
          Arr.reduce(
            steps,
            0,
            (sum, { step }) => sum + (step.end.type === "seconds" ? step.end.seconds : 0),
          ),
      )} in the block`
    : null;

/** A button that adds a step or a repeat. Its label starts with the name on the button. */
const addButton = (
  h: Html.H<BuilderMessage>,
  text: string,
  label: string,
  message: BuilderMessage,
) =>
  h.button
    .key(text)
    .class("rr-button", "rr-button-quiet", "rr-prep-add-button")
    .attrs({ type: "button", "aria-label": label })
    .on("click", message)
    .children(icon(h, "plus", 12), text);

/** The buttons that add a step to a repeat, and the reason why an empty repeat is not saved. */
const repeatAdd = (h: Html.H<BuilderMessage>, context: RowContext, node: RepeatNode) => {
  const name = nameInText(context.names, node.id);
  return h.div.class("rr-prep-add").children(
    Arr.map(["work", "recovery"] as const, (kind, index) => {
      const button = addButton(
        h,
        KIND_NAMES[kind],
        `Add ${kind} to ${name}`,
        BuilderMessage.AddedStep({ kind, repeatId: node.id }),
      );
      return index === 0 ? button.ref(ADD_REF.at(node.id)) : button;
    }),
    node.steps.length === 0 && context.edit.checked
      ? problemLine(h, "empty", `workout-problem-${node.id}`, "Add a step")
      : null,
  );
};

/** A repeat: its count, the time of the block, its buttons, its steps, and the buttons that add one. */
const repeatGroup = (h: Html.H<BuilderMessage>, context: RowContext, node: RepeatNode) => {
  const { id } = node;
  const columns = context.display.unit === "W" ? "6" : "4";
  return h.tbody
    .key(`n${id}`)
    .class("rr-prep-repeat")
    .attr("role", "rowgroup")
    .children(
      h.tr
        .key("head")
        .class("rr-prep-repeat-head")
        .attr("role", "row")
        .on("focusin", BuilderMessage.FocusedRow({ id }))
        .children(
          h.td
            .attrs({ role: "cell", colspan: columns })
            .children(
              h.div
                .class("rr-prep-repeat-bar")
                .children(
                  h.span.class("rr-prep-repeat-chip").children("Repeat"),
                  fieldInput(h, context, { id, field: "count" }),
                  h.span.class("rr-muted").children(repeatText(node)),
                  ...fieldProblems(h, context, id, ["count"]),
                  h.span.class("rr-prep-grow"),
                  rowActions(h, context, id),
                ),
            ),
        ),
      ...Arr.map(node.steps, (inner) => stepRow(h, context, inner)),
      h.tr
        .key("add")
        .class("rr-prep-repeat-foot")
        .attr("role", "row")
        .children(
          h.td.attrs({ role: "cell", colspan: columns }).children(repeatAdd(h, context, node)),
        ),
    );
};

/** The buttons that add a step or a repeat at the end of the workout. */
export const addBar = (
  h: Html.H<BuilderMessage>,
  edit: WorkoutEdit,
): Html.Element<BuilderMessage, never, Html.Events, HTMLDivElement, "div"> => {
  const isEmpty = edit.tree.nodes.length === 0;
  return h.div
    .class("rr-prep-add")
    .attrs({ role: "group", "aria-label": "Add" })
    .children(
      Arr.map(KINDS, (kind, index) => {
        const button = addButton(
          h,
          KIND_NAMES[kind],
          `Add ${kind}`,
          BuilderMessage.AddedStep({ kind, repeatId: null }),
        );
        return index === 0 ? button.ref(ADD_REF.at(0)) : button;
      }),
      addButton(h, "Repeat", "Add repeat", BuilderMessage.AddedRepeat()),
      isEmpty && edit.checked ? problemLine(h, "empty", "workout-problem", "Add a step") : null,
    );
};

/**
 * The step table of the builder. The roles are explicit, because the rows
 * are cards on a narrow screen and a browser then drops the roles of a table.
 */
export const stepTable = (
  h: Html.H<BuilderMessage>,
  shared: StepTableContext,
): Html.Element<BuilderMessage, never, Html.Events, HTMLTableElement, "table"> => {
  const context: RowContext = { ...shared, names: nodeNames(shared.edit.tree) };
  const head = (label: string, className?: string) =>
    h.th
      .key(label)
      .class(className ?? false)
      .attrs({ scope: "col", role: "columnheader" })
      .children(label);
  return h.table
    .class("rr-prep-step-table")
    .attrs({ role: "table", "aria-label": "Workout steps" })
    .children(
      h.thead
        .attr("role", "rowgroup")
        .children(
          h.tr
            .attr("role", "row")
            .children(
              head("Kind"),
              head("Length"),
              head("Target"),
              context.display.unit === "W"
                ? Arr.map(["From W", "To W"], (label) => head(label, "rr-prep-watts"))
                : null,
              h.th
                .key("actions")
                .attrs({ scope: "col", role: "columnheader" })
                .children(h.span.class("rr-visually-hidden").children("Actions")),
            ),
        ),
      ...Arr.map(shared.edit.tree.nodes, (node) =>
        node.type === "repeat"
          ? repeatGroup(h, context, node)
          : h.tbody
              .key(`n${node.id}`)
              .attr("role", "rowgroup")
              .children(stepRow(h, context, node)),
      ),
    );
};

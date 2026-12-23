/**
 * The steps of a workout while the runner edits them. Each step and each
 * repeat has a number, so a row of the builder keeps its identity when it
 * moves. The functions are pure. A change that is not possible gives back
 * the same tree.
 */
import { type WorkoutElement, WorkoutStep, WorkoutStepKind } from "@leveret/contract/Workout";
import { COOL_DOWN, pctCp, timed, WARM_UP } from "@leveret/workouts/catalogue/template";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

/** The name of each kind of step. */
export const KIND_NAMES: Readonly<Record<WorkoutStepKind, string>> = {
  "warm-up": "Warm-up",
  work: "Work",
  recovery: "Recovery",
  "cool-down": "Cool-down",
};

/** The first form of a new step of each kind. */
export const NEW_STEPS: Readonly<Record<WorkoutStepKind, WorkoutStep>> = {
  "warm-up": WARM_UP,
  work: timed("work", KIND_NAMES.work, 240, pctCp(98, 102)),
  recovery: timed("recovery", KIND_NAMES.recovery, 120, pctCp(65, 75)),
  "cool-down": COOL_DOWN,
};

/** The first count of a new repeat. */
const NEW_REPEAT_COUNT = 5;

const StepNode = Schema.Struct({
  type: Schema.Literal("step"),
  id: Schema.Int,
  step: WorkoutStep,
});

export type StepNode = typeof StepNode.Type;

const RepeatNode = Schema.Struct({
  type: Schema.Literal("repeat"),
  id: Schema.Int,
  count: Schema.Int,
  steps: Schema.Array(StepNode),
});

export type RepeatNode = typeof RepeatNode.Type;

type WorkoutNode = StepNode | RepeatNode;

export const WorkoutTree = Schema.Struct({
  nodes: Schema.Array(Schema.Union([StepNode, RepeatNode])),
  /** The number of the next node. */
  nextId: Schema.Int,
});

export type WorkoutTree = typeof WorkoutTree.Type;

/** Numbers the steps from `firstId`. */
const stepNodes = (steps: ReadonlyArray<WorkoutStep>, firstId: number): ReadonlyArray<StepNode> =>
  Arr.map(steps, (step, index) => ({ type: "step", id: firstId + index, step }));

/** The node of an element. A repeat takes `id`, and its steps take the numbers after it. */
const nodeOf = (element: WorkoutElement, id: number): WorkoutNode =>
  element.type === "step"
    ? { type: "step", id, step: element }
    : { type: "repeat", id, count: element.count, steps: stepNodes(element.steps, id + 1) };

/** The number of nodes of an element: the element and the steps inside it. */
const sizeOf = (element: WorkoutElement): number =>
  element.type === "step" ? 1 : 1 + element.steps.length;

/** The element of a node. */
const elementOf = (node: WorkoutNode): WorkoutElement =>
  node.type === "step"
    ? node.step
    : { type: "repeat", count: node.count, steps: Arr.map(node.steps, ({ step }) => step) };

/** The tree with an element at `index` of the top level. */
const inserted = (
  { nodes, nextId }: WorkoutTree,
  index: number,
  element: WorkoutElement,
): WorkoutTree => ({
  nodes: [...nodes.slice(0, index), nodeOf(element, nextId), ...nodes.slice(index)],
  nextId: nextId + sizeOf(element),
});

/** The tree of the elements of a workout. */
export const treeOf = (elements: ReadonlyArray<WorkoutElement>): WorkoutTree => {
  const empty: WorkoutTree = { nodes: [], nextId: 1 };
  return Arr.reduce(elements, empty, (tree, element) => inserted(tree, tree.nodes.length, element));
};

/** The elements of a workout as the contract has them. */
export const elementsOf = ({ nodes }: WorkoutTree): ReadonlyArray<WorkoutElement> =>
  Arr.map(nodes, elementOf);

/** Where a node is: its repeat, or `null` at the top level, its index there, and the number of nodes there. */
interface NodePlace {
  readonly node: WorkoutNode;
  readonly repeat: RepeatNode | null;
  readonly index: number;
  readonly count: number;
}

/** The place of each node, in the order of the rows of the builder. */
export const placesOf = ({ nodes }: WorkoutTree): ReadonlyArray<NodePlace> =>
  Arr.flatMap(nodes, (node, index): ReadonlyArray<NodePlace> => [
    { node, repeat: null, index, count: nodes.length },
    ...(node.type === "step"
      ? []
      : Arr.map(node.steps, (inner, at) => ({
          node: inner,
          repeat: node,
          index: at,
          count: node.steps.length,
        }))),
  ]);

/** The place of the node with a number, or `null` without one. */
export const placeOf = (tree: WorkoutTree, id: number): NodePlace | null =>
  Option.getOrNull(Arr.findFirst(placesOf(tree), ({ node }) => node.id === id));

/** The node that stands at the place of `id` when it goes: the next one, or the last one before it. */
export const neighbourOf = (tree: WorkoutTree, id: number): number | null => {
  const place = placeOf(tree, id);
  if (place === null) {
    return null;
  }
  const siblings = place.repeat === null ? tree.nodes : place.repeat.steps;
  return (siblings[place.index + 1] ?? siblings[place.index - 1])?.id ?? null;
};

/** The tree with other steps in one repeat. */
const withSteps = (
  tree: WorkoutTree,
  repeatId: number,
  change: (steps: ReadonlyArray<StepNode>) => ReadonlyArray<StepNode>,
): WorkoutTree => ({
  ...tree,
  nodes: Arr.map(tree.nodes, (node) =>
    node.type === "repeat" && node.id === repeatId ? { ...node, steps: change(node.steps) } : node,
  ),
});

/** The tree with a step at `index` of a repeat. */
const insertedInside = (
  tree: WorkoutTree,
  repeatId: number,
  index: number,
  step: WorkoutStep,
): WorkoutTree => ({
  ...withSteps(tree, repeatId, (steps) => [
    ...steps.slice(0, index),
    { type: "step", id: tree.nextId, step },
    ...steps.slice(index),
  ]),
  nextId: tree.nextId + 1,
});

/** Adds a new step at the end of the workout, or at the end of a repeat. */
export const addStep = (
  tree: WorkoutTree,
  kind: WorkoutStepKind,
  repeatId: number | null,
): WorkoutTree =>
  repeatId === null
    ? inserted(tree, tree.nodes.length, NEW_STEPS[kind])
    : insertedInside(tree, repeatId, Infinity, NEW_STEPS[kind]);

/** Adds a repeat of a work step and a recovery at the end of the workout. */
export const addRepeat = (tree: WorkoutTree): WorkoutTree =>
  inserted(tree, tree.nodes.length, {
    type: "repeat",
    count: NEW_REPEAT_COUNT,
    steps: [NEW_STEPS.work, NEW_STEPS.recovery],
  });

/** Puts a copy of a node after it. The copy has the number `nextId` of the tree before the copy. */
export const copyNode = (tree: WorkoutTree, id: number): WorkoutTree => {
  const place = placeOf(tree, id);
  if (place === null) {
    return tree;
  }
  const { node, repeat, index } = place;
  return repeat === null || node.type === "repeat"
    ? inserted(tree, index + 1, elementOf(node))
    : insertedInside(tree, repeat.id, index + 1, node.step);
};

/** The items with the item at `from` at the place of its neighbour `to`. */
const swapped = <A>(items: ReadonlyArray<A>, from: number, to: number): ReadonlyArray<A> =>
  Arr.map(items, (item, index) =>
    index === from ? (items[to] ?? item) : index === to ? (items[from] ?? item) : item,
  );

/** The two directions of a move: up and down. */
export const MoveBy = Schema.Literals([-1, 1]);

export type MoveBy = typeof MoveBy.Type;

/** Moves a node one place up or down between its siblings. A step stays in its repeat. */
export const moveNode = (tree: WorkoutTree, id: number, by: MoveBy): WorkoutTree => {
  const place = placeOf(tree, id);
  if (place === null || place.index + by < 0 || place.index + by >= place.count) {
    return tree;
  }
  const { repeat, index } = place;
  return repeat === null
    ? { ...tree, nodes: swapped(tree.nodes, index, index + by) }
    : withSteps(tree, repeat.id, (steps) => swapped(steps, index, index + by));
};

/** Removes a step, or a repeat with its steps. */
export const removeNode = (tree: WorkoutTree, id: number): WorkoutTree => ({
  ...tree,
  nodes: Arr.map(
    Arr.filter(tree.nodes, (node) => node.id !== id),
    (node) =>
      node.type === "repeat"
        ? { ...node, steps: Arr.filter(node.steps, (inner) => inner.id !== id) }
        : node,
  ),
});

/** The tree after a change of one step. */
export const changeStep = (
  tree: WorkoutTree,
  id: number,
  change: (step: WorkoutStep) => WorkoutStep,
): WorkoutTree => {
  const changed = (node: StepNode): StepNode =>
    node.id === id ? { ...node, step: change(node.step) } : node;
  return {
    ...tree,
    nodes: Arr.map(tree.nodes, (node) =>
      node.type === "step" ? changed(node) : { ...node, steps: Arr.map(node.steps, changed) },
    ),
  };
};

/** The tree with another count of a repeat. */
export const changeCount = (tree: WorkoutTree, id: number, count: number): WorkoutTree => ({
  ...tree,
  nodes: Arr.map(tree.nodes, (node) =>
    node.type === "repeat" && node.id === id ? { ...node, count } : node,
  ),
});

/**
 * The name of each node in the labels of its controls: the kind, and a
 * number from the second node of that kind, such as `Work` and `Work 2`.
 */
export const nodeNames = (tree: WorkoutTree): ReadonlyMap<number, string> => {
  const seen = new Map<string, number>();
  return new Map(
    Arr.map(placesOf(tree), ({ node }) => {
      const kind = node.type === "repeat" ? "Repeat" : KIND_NAMES[node.step.kind];
      const number = (seen.get(kind) ?? 0) + 1;
      seen.set(kind, number);
      return [node.id, number === 1 ? kind : `${kind} ${number}`] as const;
    }),
  );
};

/** The name of a node inside a sentence, such as `work 2`. */
export const nameInText = (names: ReadonlyMap<number, string>, id: number): string =>
  Str.toLowerCase(names.get(id) ?? "");

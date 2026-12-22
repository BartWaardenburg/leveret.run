/**
 * The items of a list that the server could not read. The server names them
 * and did not delete them, so the page keeps what it had for them.
 */
import type { RunSummary } from "@leveret/contract/Runs";
import type { ScheduledRun } from "@leveret/contract/ScheduledRuns";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

const newestFirst = Order.flip(Order.Number);

/** The order of each list of the API. */
export const LIST_ORDER = {
  runs: Order.mapInput(newestFirst, ({ startedAt }: RunSummary) => startedAt),
  shoes: Order.mapInput(Order.Number, ({ changeSeq }: { readonly changeSeq: number }) => changeSeq),
  /** The routes and the stretches. */
  newestChange: Order.mapInput(
    newestFirst,
    ({ changeSeq }: { readonly changeSeq: number }) => changeSeq,
  ),
  workouts: Order.combine(
    Order.mapInput(newestFirst, ({ updatedAt }: SavedWorkout) => updatedAt),
    Order.mapInput(Order.String, ({ id }: SavedWorkout) => id),
  ),
  scheduledRuns: Order.combine(
    Order.mapInput(Order.String, ({ date }: ScheduledRun) => date),
    Order.mapInput(Order.String, ({ id }: ScheduledRun) => id),
  ),
};

/** The `items` of a new answer, with the earlier item for each identifier in `unreadableIds`. */
export const withKeptItems = <A extends { readonly id: string }>(
  items: ReadonlyArray<A>,
  unreadableIds: ReadonlyArray<string> | undefined,
  earlier: ReadonlyArray<A> | undefined,
  order: Order.Order<A>,
): ReadonlyArray<A> => {
  const kept = Arr.filter(earlier ?? [], ({ id }) => Arr.contains(unreadableIds ?? [], id));
  return Arr.isReadonlyArrayEmpty(kept) ? items : Arr.sort([...items, ...kept], order);
};

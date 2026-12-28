/** What the plan page and the race page show until the stored plan loads. */
import { AsyncResult } from "effect/reactivity";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { loading, readFailure } from "../../view.ts";
import { emptyPlanHead, type PlanSection } from "./planHead.ts";

/** The head of the page with the state of the read of the plan. */
export const planLoad = <M, A>(
  h: Html.H<M>,
  section: PlanSection,
  plan: AsyncResult.AsyncResult<A, { readonly _tag: string }>,
): ReadonlyArray<View.Content<M>> => [
  emptyPlanHead(h, section),
  AsyncResult.isFailure(plan) ? readFailure(h, AsyncResult.error(plan)) : loading(h),
];

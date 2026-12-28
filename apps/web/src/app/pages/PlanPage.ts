import { GetPlan, isOld, userQueryArgs } from "../leveret.ts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { PlanEditor } from "./plan/PlanEditor.ts";
import { planLoad } from "./plan/planLoad.ts";

/**
 * The training plan page. It loads the stored plan with `GET /plan`, then
 * shows the plan editor. A failed load after a good one keeps the editor, so
 * a failed refresh never drops an open write.
 */
export const PlanPage = Html.component({
  name: "PlanPage",
  props: Schema.Struct({
    userId: Schema.String,
    /** The route of the run to plan, or `null`. */
    routeId: Schema.NullOr(Schema.String),
    /** The template of the run to plan, or `null`. */
    templateId: Schema.NullOr(Schema.String),
    shown: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { plan: { query: GetPlan, args: userQueryArgs } },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    head: () => [Head.title("Plan")],
    view: (h) =>
      h.section.class("rr-page").children(
        Option.match(AsyncResult.value(h.queries.plan), {
          onSome: ({ plan }) =>
            PlanEditor(h, {
              key: `plan-${h.props.userId}`,
              props: { ...h.props, section: "plan", saved: plan, old: isOld(h.queries.plan) },
            }),
          onNone: () => planLoad(h, "plan", h.queries.plan),
        }),
      ),
  })
  .pipe(Component.provide(GetPlan.layer));

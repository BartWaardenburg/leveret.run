import { GetPlan, isOld, userQueryArgs } from "../leveret.ts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { PlanEditor } from "./plan/PlanEditor.ts";
import { planLoad } from "./plan/planLoad.ts";

/**
 * The race page: the goal race with its prediction, and the race plan. It
 * loads the stored plan as the plan page does. A failed refresh keeps the
 * editor, so it never drops an open form.
 */
export const RacePage = Html.component({
  name: "RacePage",
  props: Schema.Struct({
    userId: Schema.String,
    shown: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { plan: { query: GetPlan, args: userQueryArgs } },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    head: () => [Head.title("Race")],
    view: (h) =>
      h.section.class("rr-page").children(
        Option.match(AsyncResult.value(h.queries.plan), {
          onSome: ({ plan }) =>
            PlanEditor(h, {
              key: `race-${h.props.userId}`,
              props: {
                ...h.props,
                routeId: null,
                templateId: null,
                section: "race",
                saved: plan,
                old: isOld(h.queries.plan),
              },
            }),
          onNone: () => planLoad(h, "race", h.queries.plan),
        }),
      ),
  })
  .pipe(Component.provide(GetPlan.layer));

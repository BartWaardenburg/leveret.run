import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ariaFlag, pageHeading } from "../view.ts";
import { RoutesLibrary } from "./prepare/RoutesLibrary.ts";
import { StretchesLibrary } from "./prepare/StretchesLibrary.ts";
import { WorkoutBuilder } from "./prepare/WorkoutBuilder.ts";

/** The tabs of the prepare page. */
const PrepareTab = Schema.Literals(["routes", "stretches", "workouts"]);

type PrepareTab = typeof PrepareTab.Type;

/** The name of each tab. */
const TAB_NAMES: Readonly<Record<PrepareTab, string>> = {
  routes: "Routes",
  stretches: "Stretches",
  workouts: "Workouts",
};

const PrepareMessage = UiSchema.TaggedEnum({
  ChoseTab: { tab: PrepareTab },
});

/** The tab list of the page: one button per tab, the current tab selected. */
const tabList = (h: Html.H<typeof PrepareMessage.Type>, current: PrepareTab) =>
  h.div
    .class("rr-tabs")
    .attrs({ role: "tablist", "aria-label": "Prepare" })
    .children(
      Arr.map(PrepareTab.literals, (tab) =>
        h.button
          .key(tab)
          .class("rr-tab")
          .attrs({
            type: "button",
            role: "tab",
            id: `prepare-tab-${tab}`,
            "aria-selected": ariaFlag(tab === current),
            "aria-controls": `prepare-panel-${tab}`,
          })
          .on("click", PrepareMessage.ChoseTab({ tab }))
          .children(TAB_NAMES[tab]),
      ),
    );

/**
 * The prepare workspace: the saved routes with their waytype and surface
 * breakdowns and a GPX import, the Personal Stretches with their attempts,
 * and the workout catalogue with the W' builder.
 */
export const PreparePage = Html.component({
  name: "PreparePage",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({ tab: PrepareTab }),
  message: PrepareMessage,
}).make({
  init: () => ({ tab: "routes" as const }),
  update: {
    ChoseTab: ($, { tab }) => $.evolve({ tab }),
  },
  head: () => [Head.title("Prepare")],
  view: (h, model) => {
    const userId = h.props.userId;
    const panel = (() => {
      switch (model.tab) {
        case "routes":
          return RoutesLibrary(h, { key: `routes-${userId}`, props: { userId } });
        case "stretches":
          return StretchesLibrary(h, { key: `stretches-${userId}`, props: { userId } });
        case "workouts":
          return WorkoutBuilder(h, { key: `workouts-${userId}`, props: { userId } });
      }
    })();
    return h.section.class("rr-page").children(
      h.div.class("rr-page-head").children(pageHeading(h, "Prepare"), tabList(h, model.tab)),
      h.div
        .attrs({
          role: "tabpanel",
          id: `prepare-panel-${model.tab}`,
          "aria-labelledby": `prepare-tab-${model.tab}`,
        })
        .class("rr-stack")
        .children(panel),
    );
  },
});

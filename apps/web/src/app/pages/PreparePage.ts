import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { Component, Head, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ariaFlag, pageHeading } from "../view.ts";
import { PrepareRibbon } from "./prepare/PrepareRibbon.ts";
import { RouteBuilder } from "./prepare/RouteBuilder.ts";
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

/** The button of each tab, so an arrow key can move the focus to it. */
const TAB_REFS = {
  routes: Html.ref("PrepareTabRoutes", "button"),
  stretches: Html.ref("PrepareTabStretches", "button"),
  workouts: Html.ref("PrepareTabWorkouts", "button"),
} satisfies Record<PrepareTab, unknown>;

const PrepareMessage = UiSchema.TaggedEnum({
  ChoseTab: { tab: PrepareTab },
  MovedToTab: { tab: PrepareTab },
});

/**
 * The tab that a key moves to from `tab`: the next or previous tab with the
 * arrow keys, around the ends, and the first or last tab with Home and End.
 * Another key gives `undefined`.
 */
const tabForKey = (tab: PrepareTab, key: string): PrepareTab | undefined => {
  const tabs = PrepareTab.literals;
  const index = tabs.indexOf(tab);
  switch (key) {
    case "ArrowRight":
      return tabs[(index + 1) % tabs.length];
    case "ArrowLeft":
      return tabs[(index - 1 + tabs.length) % tabs.length];
    case "Home":
      return tabs[0];
    case "End":
      return tabs[tabs.length - 1];
    default:
      return undefined;
  }
};

/**
 * The tab list of the page: one button per tab, the current tab selected.
 * Only the current tab is in the tab order and controls the panel. The
 * arrow keys, Home and End move the focus and the selection.
 */
const tabList = (h: Html.H<typeof PrepareMessage.Type>, current: PrepareTab) =>
  h.div
    .class("rr-tabs")
    .attrs({ role: "tablist", "aria-label": "Prepare" })
    .children(
      Arr.map(PrepareTab.literals, (tab) =>
        h.button
          .key(tab)
          .ref(TAB_REFS[tab])
          .class("rr-tab")
          .attrs({
            type: "button",
            role: "tab",
            id: `prepare-tab-${tab}`,
            tabindex: tab === current ? "0" : "-1",
            "aria-selected": ariaFlag(tab === current),
            "aria-controls": tab === current ? `prepare-panel-${tab}` : undefined,
          })
          .on("click", PrepareMessage.ChoseTab({ tab }))
          .on(
            "keydown",
            ({ key }) => {
              const next = tabForKey(tab, key);
              return next === undefined ? undefined : PrepareMessage.MovedToTab({ tab: next });
            },
            { preventDefault: true },
          )
          .children(TAB_NAMES[tab]),
      ),
    );

/** The model on a tab. */
const onTab = (
  model: { readonly builderOpen: boolean },
  tab: PrepareTab,
): { readonly tab: PrepareTab; readonly builderOpen: boolean } => ({
  tab,
  builderOpen: model.builderOpen || tab === "workouts",
});

/**
 * The prepare workspace: the saved routes with their surface breakdown
 * and a GPX import, the Personal Stretches with their attempts,
 * and the workout catalogue with the W' builder. The page title and the
 * telemetry ribbon above the page follow the chosen tab, as the separate
 * screens of the Paper design show them. With `builder`, the page shows the
 * route builder in place of the tabs. `saved` names a route that the
 * builder just saved. `shown` is `false` while the App keeps the page mounted
 * and hidden: the page then has no open dialog and takes no key.
 */
export const PreparePage = Html.component({
  name: "PreparePage",
  props: Schema.Struct({
    userId: Schema.String,
    builder: Schema.Boolean,
    saved: Schema.NullOr(Schema.String),
    shown: Schema.Boolean,
  }),
  model: Schema.Struct({
    tab: PrepareTab,
    /** The workout builder stays mounted after its first visit, so a change of tab keeps its edits. */
    builderOpen: Schema.Boolean,
  }),
  message: PrepareMessage,
}).make({
  init: () => ({ tab: "routes" as const, builderOpen: false }),
  update: {
    ChoseTab: ($, { tab }) => $.set(onTab($.model, tab)),
    MovedToTab: ($, { tab }) =>
      $.set(onTab($.model, tab)).run(HtmlCommand.focus(TAB_REFS[tab], () => Component.noop)),
  },
  head: () => [Head.title("Prepare")],
  view: (h, model) => {
    const { userId, shown } = h.props;
    if (h.props.builder) {
      return h.div.children(
        RouteBuilder(h, { key: `builder-${userId}`, props: { userId, shown } }),
      );
    }
    const panel = (() => {
      switch (model.tab) {
        case "routes":
          return RoutesLibrary(h, {
            key: `routes-${userId}`,
            props: { userId, saved: h.props.saved, shown },
          });
        case "stretches":
          return StretchesLibrary(h, { key: `stretches-${userId}`, props: { userId, shown } });
        case "workouts":
          return null;
      }
    })();
    return h.div.children(
      PrepareRibbon(h, { key: `prepare-ribbon-${userId}`, props: { userId, tab: model.tab } }),
      h.section
        .class("rr-page", "rr-prepare")
        .attr("data-tab", model.tab)
        .children(
          h.div
            .class("rr-page-head")
            .children(pageHeading(h, TAB_NAMES[model.tab]), tabList(h, model.tab)),
          h.div
            .attrs({
              role: "tabpanel",
              id: `prepare-panel-${model.tab}`,
              "aria-labelledby": `prepare-tab-${model.tab}`,
            })
            .class("rr-stack")
            .children(
              panel,
              model.builderOpen
                ? h.div
                    .key("workouts")
                    .attr("hidden", model.tab === "workouts" ? undefined : "")
                    .children(
                      WorkoutBuilder(h, {
                        key: `workouts-${userId}`,
                        props: { userId, shown },
                      }),
                    )
                : null,
            ),
        ),
    );
  },
});

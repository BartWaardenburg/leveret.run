/**
 * The page of `/prepare/routes/:routeId/edit`: the route builder with a saved
 * route, or the reason that the route cannot open in it.
 */
import { type RouteListDocument, SavedRoute } from "@leveret/contract/Routes";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ListRoutes, shownValue, userQueryArgs } from "../../leveret.ts";
import { AppRoute } from "../../routes.ts";
import { loading, pageHeading, readFailure } from "../../view.ts";
import { RouteBuilder } from "./RouteBuilder.ts";

/** The reason that a route does not open in the builder, or `null`. */
const problemOf = (route: SavedRoute | null): string | null => {
  if (route === null) {
    return "Route not found.";
  }
  return route.controlPoints.length < 2 ? "An imported route has no waypoints to edit." : null;
};

/** The route with an identifier in the answer of the list, or `null`. */
const routeIn = (
  routes: AsyncResult.AsyncResult<RouteListDocument, unknown>,
  routeId: string,
): SavedRoute | null =>
  Option.getOrNull(
    Arr.findFirst(shownValue(routes)?.routes ?? [], (route) => route.id === routeId),
  );

const EditorMessage = UiSchema.TaggedEnum({ ReadRoutes: {} });

/**
 * The editor of one saved route. The builder starts from the route that it
 * opens with, so the page waits for a read that is under way: a rename in the
 * library just before the edit is then not a conflict. The page keeps that
 * route, so the edit stays when a later read has the route no more.
 */
export const RouteEditor = Html.component({
  name: "RouteEditor",
  props: Schema.Struct({ userId: Schema.String, routeId: Schema.String, shown: Schema.Boolean }),
  model: Schema.Struct({
    /** Tells if a read of the routes ended. */
    read: Schema.Boolean,
    /** The route that the builder opened with. */
    opened: Schema.NullOr(SavedRoute),
  }),
  message: EditorMessage,
  queries: {
    routes: {
      query: ListRoutes,
      args: userQueryArgs,
      onChange: (result) => (result.waiting ? undefined : EditorMessage.ReadRoutes()),
    },
  },
})
  .make({
    init: () => ({ read: false, opened: null }),
    head: ({ model }) => (model.opened === null ? [Head.title("Edit route")] : []),
    update: {
      ReadRoutes: ($) => {
        const found = routeIn($.queries.routes, $.props.routeId);
        return $.evolve({
          read: true,
          opened: (opened) => opened ?? (problemOf(found) === null ? found : null),
        });
      },
    },
    view: (h, { read, opened }) => {
      const { userId, routeId, shown } = h.props;
      if (opened !== null) {
        return RouteBuilder(h, {
          key: `builder-${routeId}`,
          props: { userId, shown, saved: opened },
        });
      }
      const { routes } = h.queries;
      return h.section
        .class("rr-page", "rr-stack")
        .attr("aria-label", "Edit route")
        .children(
          pageHeading(h, "Edit route"),
          !read || routes._tag === "Initial"
            ? loading(h)
            : shownValue(routes) === null && routes._tag === "Failure"
              ? readFailure(h, AsyncResult.error(routes))
              : h.div.children(
                  h.p.class("rr-muted").children(problemOf(routeIn(routes, routeId))),
                  h.p(h.a.attr("href", AppRoute.Prepare.href()).children("Routes")),
                ),
        );
    },
  })
  .pipe(Component.provide(ListRoutes.layer));

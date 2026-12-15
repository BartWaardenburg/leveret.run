import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html, HtmlHead } from "effect/ui/html";
import { GetHealth } from "./GetHealth.ts";
import { AppRoute } from "./routes.ts";

/**
 * The root of the web application. It shows the name and the health of the
 * API. The entry module provides only the platform services: the Router and
 * the `HttpClient`.
 */
export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: Schema.Never,
  queries: { health: { query: GetHealth, args: () => ({}) } },
})
  .make({
    init: ($) => ({ route: $.props.route }),
    update: ($) => $.model,
    head: () => [Head.title("Leveret"), HtmlHead.lang("en")],
    view: (h, { route }) =>
      h.main(
        h.h1("Leveret"),
        AppRoute.match(route, {
          Home: () =>
            AsyncResult.match(h.queries.health, {
              onInitial: () => h.p("Checking the API."),
              onFailure: () => h.p.attr("role", "alert").children("The API does not answer."),
              onSuccess: ({ value }) => h.p.attr("role", "status").children(`API: ${value.status}`),
            }),
          NotFound: () => h.p("Page not found."),
        }),
      ),
  })
  .pipe(Component.provide(GetHealth.layer));

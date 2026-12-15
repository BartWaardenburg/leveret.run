import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html, HtmlHead } from "effect/ui/html";
import { GetHealth } from "./GetHealth.ts";
import { AppRoute } from "./routes.ts";

/** What the user does on the page. */
const AppMessage = UiSchema.TaggedEnum({
  ClickedCheckAgain: {},
});

/** Marks the health of the API stale, so the page fetches it again. */
const CheckHealthAgain = Command.make("CheckHealthAgain", {}, () => GetHealth.invalidate());

/**
 * The root of the web application. It shows the name and the health of the
 * API. The entry module provides only the platform services: the Router and
 * the `HttpClient`.
 */
export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage,
  queries: { health: { query: GetHealth, args: () => ({}) } },
})
  .make({
    init: ($) => ({ route: $.props.route }),
    update: {
      ClickedCheckAgain: ($) => $.run(CheckHealthAgain.make().pipe(Command.asNoop)),
    },
    head: () => [Head.title("Leveret"), HtmlHead.lang("en")],
    view: (h, { route }) =>
      h.main(
        h.h1("Leveret"),
        AppRoute.match(route, {
          Home: () => [
            AsyncResult.match(h.queries.health, {
              onInitial: () => h.p("Checking the API."),
              onFailure: () => h.p.attr("role", "alert").children("The API does not answer."),
              onSuccess: ({ value }) => h.p.attr("role", "status").children(`API: ${value.status}`),
            }),
            h.button
              .attr("type", "button")
              .on("click", AppMessage.ClickedCheckAgain())
              .children("Check again"),
          ],
          NotFound: () => h.p("Page not found."),
        }),
      ),
  })
  .pipe(Component.provide(GetHealth.layer));

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { SessionTag } from "./leveret.ts";

const BannerMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
  Retried: {},
});

/**
 * Reads the data of the page again. Each query of the app carries the
 * session tag, so the invalidation refetches every query that a page
 * watches, the failed ones included.
 */
class RetryReads extends Command.Service<RetryReads>()("leveret/RetryReads", {
  success: BannerMessage,
  invalidates: () => [SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(() => Effect.succeed(BannerMessage.Retried())),
  );
}

/**
 * The offline banner of the Paper state design: the API does not answer,
 * and the runner can try again. A banner sits above the page heading.
 */
export const OfflineBanner = Html.component({
  name: "OfflineBanner",
  model: Schema.Struct({ retrying: Schema.Boolean }),
  message: BannerMessage,
})
  .make({
    init: () => ({ retrying: false }),
    update: {
      ClickedRetry: ($) => $.evolve({ retrying: true }).run(RetryReads.make()),
      Retried: ($) => $.evolve({ retrying: false }),
    },
    view: (h, model) =>
      h.div
        .attr("role", "alert")
        .attr("data-tone", "offline")
        .class("rr-banner")
        .children(
          h.b("The API does not answer."),
          h.button
            .attr("type", "button")
            .disabled(model.retrying)
            .on("click", BannerMessage.ClickedRetry())
            .children("Try again"),
        ),
  })
  .pipe(Component.provide(RetryReads.layer));

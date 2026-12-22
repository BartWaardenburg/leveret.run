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
 * What a failed read left on the page: nothing, or the values of the read
 * before. `list`, `week` and `prediction` name one part of a page that did not load.
 */
const Loss = Schema.Literals(["missing", "old", "list", "week", "prediction"]);

/** The label and the button of the banner for each loss. */
const TEXTS: Readonly<
  Record<typeof Loss.Type, { readonly label: string; readonly action: string }>
> = {
  missing: { label: "Leveret does not answer.", action: "Try again" },
  old: { label: "Not refreshed", action: "Retry" },
  list: { label: "Not loaded", action: "Retry" },
  week: { label: "Week not loaded", action: "Retry" },
  prediction: { label: "Prediction not loaded", action: "Retry" },
};

/**
 * The offline banner of the Paper state design: a read of the page failed,
 * and the runner can try again. A banner sits above the content that it is
 * about.
 */
export const OfflineBanner = Html.component({
  name: "OfflineBanner",
  props: Schema.Struct({ loss: Loss }),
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
          h.b(TEXTS[h.props.loss].label),
          h.button
            .attr("type", "button")
            .disabled(model.retrying)
            .on("click", BannerMessage.ClickedRetry())
            .children(TEXTS[h.props.loss].action),
        ),
  })
  .pipe(Component.provide(RetryReads.layer));

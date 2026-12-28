import { leveretMark } from "@leveret/ui/components/LeveretMark";
import * as Schema from "effect/Schema";
import { Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { AppRoute } from "../routes.ts";
import { closingSection, heroSection } from "./home/heroView.ts";
import { prepareSection } from "./home/prepareView.ts";
import { reviewSection } from "./home/reviewView.ts";
import { runSection } from "./home/runView.ts";

/**
 * The homepage of a visitor without a session: what Leveret does before,
 * during and after one run, and the way to the sign-in page. All values come
 * from one made-up example, so the page reads nothing from the API.
 */
export const HomePage = Html.component({
  name: "HomePage",
  props: Schema.Struct({}),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  head: () => [Head.title("Training for running with power")],
  view: (h) =>
    h.div
      .class("rr-home")
      .children(
        heroSection(h),
        prepareSection(h),
        runSection(h),
        reviewSection(h),
        closingSection(h),
        h.footer.children(
          h.span.class("rr-onb-lockup").children(leveretMark(h, 20), h.span("Leveret")),
          h.a.attr("href", AppRoute.SignIn.href()).children("Sign in"),
        ),
      ),
});

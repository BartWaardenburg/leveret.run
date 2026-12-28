/** The hero and the closing action of the homepage. */
import { icon } from "@leveret/ui/components/icons";
import { leveretMark } from "@leveret/ui/components/LeveretMark";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { AppRoute } from "../../routes.ts";
import { homeStrip, specimen } from "./homeParts.ts";
import { WORKOUT_NAME } from "./homeFixture.ts";
import { watchView } from "./watchView.ts";

/** The two ways in: the solid action and the quiet link. Both open the sign-in page. */
const actions = <M>(h: Html.H<M>) =>
  h.div.class("rr-home-actions").children(
    h.a
      .attr("href", AppRoute.SignIn.href())
      .class("rr-home-primary")
      .children(icon(h, "passkey", 16), "Get started with a passkey"),
    h.a.attr("href", AppRoute.SignIn.href()).class("rr-home-link").children("Sign in"),
  );

/** The first screen: what Leveret is, the way in, the workout and the watch in the same moment. */
export const heroSection = <M>(h: Html.H<M>): View.Content<M> =>
  h.section
    .class("rr-home-hero")
    .attr("aria-labelledby", "home-title")
    .children(
      h.div
        .class("rr-home-copy")
        .children(
          h.p.class("rr-home-eyebrow").children("Web, iPhone, Apple Watch"),
          h.h1
            .attr("id", "home-title")
            .children("One workout, from the plan to the wrist to the review."),
          h.p
            .class("rr-home-lede")
            .children(
              "Leveret is a training tool for running with power. Build the workout and the route, run them on Apple Watch, then compare the run with the last one of the same kind.",
            ),
          actions(h),
        ),
      h.div
        .class("rr-home-stage")
        .children(
          specimen(
            h,
            "Apple Watch in rep 4 of 5: 303 watts, over the target of 285 to 300 watts, with 1:25 left.",
            watchView(h),
          ),
        ),
      h.div
        .class("rr-home-workout")
        .children(
          specimen(
            h,
            `The workout ${WORKOUT_NAME} as a strip, with a mark at 32:35, in rep 4 of 5.`,
            h.div
              .class("rr-home-workout-head")
              .children(h.b(WORKOUT_NAME), h.span("Now 32:35, rep 4 of 5")),
            h.div
              .class("rr-home-timeline")
              .children(
                homeStrip(h, "hero", "wide", 640),
                homeStrip(h, "hero", "narrow", 350),
                h.i(),
              ),
          ),
          h.p.children("12 min warm-up, 5 x 4 min at 285 to 300 W, 2 min easy, 8 min cool-down"),
        ),
    );

/** The last section: the way in again, and what a passkey means. */
export const closingSection = <M>(h: Html.H<M>): View.Content<M> =>
  h.section
    .class("rr-home-closing")
    .attr("aria-labelledby", "home-start")
    .children(
      h.div.children(
        leveretMark(h, 56),
        h.h2.attr("id", "home-start").children("Sign in with a passkey. Leveret has no passwords."),
      ),
      h.div.children(actions(h), h.p.children("The passkey stays on your device.")),
    );

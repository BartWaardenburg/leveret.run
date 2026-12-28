/** The Prepare section of the homepage: the workout, the route and the planned run. */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { builderCard, workoutCard } from "./builderCard.ts";
import { ROUTE_NAME, WORKOUT_NAME } from "./homeFixture.ts";
import { sectionHead, specimen } from "./homeParts.ts";
import { routeCard } from "./routeCard.ts";

/** The planned run: the workout and the route together, and where they are now. */
const plannedRun = <M>(h: Html.H<M>) =>
  h.div
    .class("rr-card", "rr-home-planned")
    .children(
      h.p.children(
        h.span.class("rr-micro").children("Run, Tue 15 Dec"),
        h.b(`${WORKOUT_NAME} on ${ROUTE_NAME}`),
      ),
      h.span.children(h.i(), "On the watch"),
    );

export const prepareSection = <M>(h: Html.H<M>): View.Content<M> =>
  h.section
    .class("rr-home-prepare")
    .attr("aria-labelledby", "home-prepare")
    .children(
      sectionHead(h, {
        id: "home-prepare",
        eyebrow: "1 of 3, before the run",
        title: "Prepare",
        text: "Build a workout in percent of critical power, or pick one from the catalogue. Draw a route or import a GPX file. Send both to the watch as one run.",
      }),
      specimen(
        h,
        `The workout ${WORKOUT_NAME} in the builder: 12 minutes warm-up at 65 to 75% of critical power, five times 4 minutes at 285 to 300 watts with 2 minutes easy between them, and 8 minutes cool-down. Beside it is the route ${ROUTE_NAME}, a loop of 10.40 kilometres. The planned run of 15 December has both, and it is on the watch.`,
        h.div
          .class("rr-home-instruments")
          .children(
            builderCard(h),
            workoutCard(h),
            h.div.class("rr-home-column").children(routeCard(h), plannedRun(h)),
          ),
      ),
    );

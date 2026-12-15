# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

## Users

The primary user is the owner of the project: one self-coached runner in the Netherlands. He trains with a Stryd power meter and an Apple Watch. He runs different workout types: easy runs, intervals, long runs, tempo runs and tests. Other runners can come later. No decision exists yet about a public launch.

## Product Purpose

Leveret is a training tool for one runner. It covers three moments: before the run, during the run and after the run. It has three clients: a web app, a phone app and a watch app. It has no desktop app.

## Positioning

Leveret is not a social feed. It compares a run with the earlier runs of the same kind: the same workout type and the same structure. The route, the workout and the goal belong together.

## Operating Context

### Before the run: prepare

- Routes. The runner draws a route, builds a route or imports a route (GPX) that he made in another tool.
- Workouts. The runner makes a workout, or Leveret makes one or a few for him. The runner picks from a large catalogue of workouts.
- The run. The runner combines a route and a workout into the run that he will do.
- Goals. The runner sets a goal, for example a half marathon in March with a target time. Leveret helps him prepare for the goal.
- Prediction. Leveret predicts the finish time from the current fitness.
- To the watch. The prepared run goes to the watch. It is acceptable that the runner sends it, and also that it is there already.

### During the run: the watch

- One screen shows the important numbers.
- The runner can follow a route. The watch shows the route line over a map or a simple ground, and where the runner is. Turn-by-turn navigation is not necessary.
- The watch signals each new part of the workout.
- The watch shows how the runner does against the workout and how much time or distance is left.

### After the run: review

- The runner sees how the run went: the workout laid over the charts, the route, and the comparison with earlier runs of the same kind.
- The runner can see what the run does to the predicted finish time for the goal. This is not the main view.

## Capabilities and Constraints

- The product is a complete rebuild. The old code is evidence of the idea, not a base for the new build.
- Data sources in use: Stryd (runs, power, planned workouts, weather), Strava (older runs), Apple Health (the runner uses it; no import exists yet).
- The owner wants the same technical stack as the isagentready project where it fits. The architecture work must name what that stack does not cover.
- Undecided: native or cross-platform for the phone app and the watch app.
- Undecided: how workouts are generated.
- Undecided: the map and route engine.

## Brand Commitments

- The name is Leveret. A leveret is a young hare.
- The logo is approved: three track lanes in three greens. The outer lanes leave the bend as ears. Files: `design/logo-final/`.
- The visual style is "Reed Rhythm" in the heath colours: sand, olive, heather. Source Serif 4 for names and large numbers, Figtree for the interface.
- The data picks the chart type. Charts are plain. No decorative images.
- The interface does not explain or advise in prose. It uses names, numbers, units, icons and labels.
- Navigation on the web is a sidebar.

## Evidence on Hand

- Design studies: `design/heath-astra-*`. The newest folder is the current state.
- Real run data of the owner for tests, not in git: `design/data/`.
- No customers, prices or benchmarks exist. Future work must not invent them.

## Product Principles

1. Build for one runner first.
2. Prepare on the web or the phone, run on the watch, review on any screen.
3. Compare like with like: the same workout type and structure.
4. The workout is visible everywhere: in the plan, on the watch and in the review.
5. Show data, do not explain it.

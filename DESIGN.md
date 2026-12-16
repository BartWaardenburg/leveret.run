# Design

This file records the design direction of Leveret. The owner approved the direction on 2026-12-15. The details are not final.

The reference study is `design/study/`. Open `prepare.html`, `workouts.html`, `routes.html`, `plan-run.html`, `run.html`, `watch.html` and `phone.html` there. `flow.png` shows the whole product on one sheet.

## The product in three moments

1. Prepare. The runner sets a goal, picks or makes a workout, picks or makes a route, and combines them into a run. The run goes to the watch.
2. Run. The watch shows the important numbers, the workout step, the time that is left and the route.
3. Review. The runner sees the run with the workout laid over the charts, and the comparison with earlier runs of the same kind.

## Visual style

- Name of the style: Reed Rhythm.
- Colours: sand `#F7EFE2`, paper `#FCF7EE`, ink `#2E2A24`, muted `#6A6155`, line `#E3D6C1`, olive `#56633F`, deep olive `#37422A`, heather `#C9A9C0`, deep heather `#7D4470`, ochre `#B08A3E`, wheat `#D4A857`.
- Type: Source Serif 4 for names and large numbers. Figtree for the interface. Tabular figures.
- The header field of a run takes a tint of the colour of the run family. The family badge uses the full colour.
- Navigation on the web is a sidebar.
- The logo is in `design/logo-final/`. Use the small cuts below 40 px.

## The run signature

The signature is the identity of a run. Olive bars show pace above a line. Heather bars show heart rate below the line. Use it in lists, in headers and on the watch. Do not use it as a baseline for comparison.

## The workout strip

The strip shows a workout as blocks on a time axis: warm-up (wheat), work (deep olive), recovery (line) and cool-down (heather). The width of a block is its duration. The strip is the thread through the product: catalogue, plan, route, watch and review. A structure line gives the same workout in words, for example "20 min warm-up, 5 x 10 min, 3 min easy, 20 min cool-down".

In the review, the strip sits above the charts. The step boundaries go through all chart lanes. The planned target is an olive band behind the measured power. Power over the target is deep heather. Power under the target is a dashed ochre line.

## Charts

- The data picks the chart type. Use bars for a value over time, for totals and for bests per category. Use dots, lines and range bars for the rest.
- Do not invent mark types. Do not style a mark when a plain mark shows the same data.
- A route is one smooth line with a start mark, a finish mark and kilometre marks.
- Every mark shows data. No decorative images, no textures.

## Comparison

- Compare like with like. The run families are: Easy, Reps, Long, Steady hard and Test. Each family has its own view and its own main comparison.
- Compare a run with earlier runs of the same family and the same structure. Prefer recent runs. Never compare with all runs.
- One device everywhere: this run is solid, the earlier run is pale. Show the difference as a number.
- When no comparable run exists, show the run alone.

## Text

- The interface does not explain or advise in sentences.
- Use an icon and a plain name for each metric. Put the unit next to the number or in the column head.
- Use a chart title, axis units and a legend when colour has a meaning that is not obvious.
- Do not write a caption that says what the reader can see.
- Give more explanation only behind an info button.

## Watch

- Black ground. Apple Watch shape. Large tabular numerals: the main number in the serif, the other numbers in Figtree.
- Luminous colours on the black ground: sage `#B6D47A` in the target and for the main action, pink heather `#E3A6CF` over the target, amber `#E9B45C` under the target, and warm off-white `#E3D6C1` for labels.
- One main number per step. The workout strip shows the position in the workout.
- A step change is a full-screen signal with a haptic pattern.
- No illustration during a run.

## Open points

- The finish time prediction uses a formula that is not calibrated.
- The map, the routing, the wind forecast and the transfer to the watch are mock-ups.
- A long steps table needs groups. A run that left its plan needs two strips: planned and done.
- The 16 px logo reads as an arch, not as a hare.

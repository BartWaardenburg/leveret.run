# Design

This file records the design direction of Leveret. The owner approved the direction on 2026-12-15. The details are not final.

The reference study is `design/study/`. It is not in git, because its pages show private run data. The owner has the folder. There, open `prepare.html`, `workouts.html`, `routes.html`, `plan-run.html`, `run.html`, `watch.html` and `phone.html` there. `flow.png` shows the whole product on one sheet.

## The product in three moments

1. Prepare. The runner sets a goal, picks or makes a workout, picks or makes a route, and combines them into a run. The run goes to the watch.
2. Run. The watch shows the important numbers, the workout step, the time that is left and the route.
3. Review. The runner sees the run with the workout laid over the charts, and the comparison with earlier runs of the same kind.

## Visual style

- Name of the style: Reed Rhythm.
- Colours: canvas `#F5F2EB`, surface `#FFFFFF`, sand `#F7EFE2`, paper `#FCF7EE`, ink `#2E2A24`, muted `#6A6155`, line `#E3D6C1`, olive `#56633F`, deep olive `#37422A`, heather `#C9A9C0`, deep heather `#7D4470`, ochre `#B08A3E`, wheat `#D4A857`.
- Type: Source Serif 4 (600) for the titles of pages and runs only. Figtree (400, 500, 600) for the interface, the readouts and the tables. Tabular figures.
- The header card of a run takes a wash of the colour of the run family that fades out from the top. The family badge uses the full colour.
- Navigation on the web is a sidebar.

### Elevated Warm (web)

The owner approved this direction for the web on 2026-12-16.

- The page ground is the warm alabaster canvas. Content sits on white cards. A card has a layered soft shadow and a 1 px edge, not a flat border. The shadows are the `elevations` tokens.
- The sidebar is light. A link has regular weight (400). The current link has medium weight (500), a soft olive tint and a thin olive bar on its left.
- A run without a name from a person gets a title from the part of the day and the family, such as "Morning reps". A file name that a person chose stays, without its extension.
- The power line is olive with a soft olive gradient under it. Heart rate is deep heather and pace is ochre.
- A pointer over the review chart shows a crosshair with a dot on each line, and a readout of the step, the time, the power, the heart rate and the pace.
- The logo is in `design/logo-final/`. Use the small cuts below 40 px.

### Logo: A1 Heavy Tracks

- The mark is three filled tracks. The inner track is an arch on the baseline. The two outer tracks leave the bend as the ears of a hare.
- `design/logo-final/build.cjs` writes every logo file from one set of numbers. Change the numbers there, then run `node build.cjs` in that folder. Do not edit the SVG files by hand.
- Each cut has its own grid: the master on 64, the small cut on 24 for 20 to 39 px, and the micro cut on 16.
- The inner track is deep olive `#37422A`, the middle track is olive `#56633F`, and the outer track is a light olive `#6E7A4C`. The on-dark cut and the mono cut are for dark grounds and for one-colour use.

## The run signature

The signature is the identity of a run. Olive bars show pace above a line. Heather bars show heart rate below the line. Use it in lists, in headers and on the watch. Do not use it as a baseline for comparison.

## The workout strip

The strip shows a workout as blocks on a time axis: warm-up (wheat), work (deep olive), recovery (line) and cool-down (heather). The width of a block is its duration. The strip is the thread through the product: catalogue, plan, route, watch and review. A structure line gives the same workout in words, for example "20 min warm-up, 5 x 10 min, 3 min easy, 20 min cool-down".

In the review, the strip sits above the charts. The step boundaries go through all chart lanes. The planned target is an olive band behind the measured power, and the time span of a step with a target has a faint olive tint through all lanes. Power over the target is deep heather. Power under the target is a dashed ochre line.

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

- Black ground. Apple Watch shape.
- Type (Direction 3): the one main number of a screen is a heavy sans with tabular figures, so the digits do not move while they change. The other numbers are a bold sans with tabular figures. The micro labels, such as `LAP PACE` or `REP 4 / 5`, are uppercase monospaced text. The watch uses no serif.
- Luminous colours on the black ground: sage `#B6D47A` in the target and for the main action, pink heather `#E3A6CF` over the target, amber `#E9B45C` under the target, and warm off-white `#E3D6C1` for labels.
- One main number per step. The workout strip shows the position in the workout.
- A step change is a full-screen signal with a haptic pattern.
- No illustration during a run.

## Open points

- The finish time prediction uses a formula that is not calibrated.
- The map, the routing, the wind forecast and the transfer to the watch are mock-ups.
- A long steps table needs groups. A run that left its plan needs two strips: planned and done.
- The 16 px logo reads as an arch, not as a hare.

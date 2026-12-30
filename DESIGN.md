# Design

This file records the design direction of Leveret. The owner approved the direction on 2026-12-15. The details are not final.

The reference study is `design/study/`. It is not in git, because its pages show private run data. The owner has the folder. There, open `prepare.html`, `workouts.html`, `routes.html`, `plan-run.html`, `run.html`, `watch.html` and `phone.html` there. `flow.png` shows the whole product on one sheet.

## The product in three moments

1. Prepare. The runner sets a goal, picks or makes a workout, picks or makes a route, and combines them into a run. The run goes to the watch.
2. Run. The watch shows the important numbers, the workout step, the time that is left and the route.
3. Review. The runner sees the run with the workout laid over the charts, and the comparison with earlier runs of the same kind.

## Visual style

- Name of the style: Reed Rhythm.
- Colours: ground `#FAFAF8`, surface `#FFFFFF`, well `#EFECE6`, rail active `#F1EEE8`, border `#ECE8E0`, hairline `#F0ECE5`, paper `#FCF7EE`, ink `#1F1D1A`, muted `#6A6155`, label `#7A7165`, tick `#B9B0A2`, line `#E3D6C1`, olive `#56633F`, deep olive `#37422A`, heather `#C9A9C0`, deep heather `#7D4470`, ochre `#B08A3E`, wheat `#D4A857`. Sand `#F7EFE2` is the ground of the phone only. The section "Phone" has the dark colours.
- Type: Source Serif 4 (600) for the titles of pages and runs only. Figtree (400, 500, 600) for the interface, the readouts and the tables. Tabular figures.
- The head of a run review sits on the page ground, with no card and no colour wash. The family tag uses the full colour.
- Navigation on the web is a sidebar.

### Precision Instrument (web)

The Paper design file "Leveret: Precision Instrument" is the source of the web look. Read each value from Paper (`get_jsx`, `get_computed_styles`), not from a screenshot. Do not add an element, a colour, a shadow, an accent stripe, a badge or copy that Paper does not show. The page "Design System & Components" holds the shared parts. `packages/tokens/src/tokens.ts` holds the Paper tokens.

- The page ground is `ground`. The rail, the header, the cards and the controls are white.
- A card has a 12 px radius and the `card` shadow: a 1 px ink edge at a low alpha and two soft shadows. There is no other card shadow, no gradient and no highlight.
- The rail is 56 px wide and white, with a `border` line on its right. An item is 36 px with an 18 px glyph at a 1.5 stroke in `label`. The current item sits in the `railActive` well with an ink glyph. There is no bar on the edge of the rail. The settings link is the watch glyph at the foot.
- The workspace header is 48 px tall and white, with a `border` line below it. The text is 13 px in sentence case with tabular figures.
  - The left side shows the place of the page: the section, and the page after a chevron. The section is a link when the page is not the first page of the section. A quiet note, such as a date, can follow the page.
  - The right side shows the readouts of the page: a label in `muted` and a value in ink, weight 600. The most important readout is first. A readout without a value does not show, so the header never shows `-`.
  - The sync state shows only while it matters: `Saving`, `Offline` or `Not saved`, with a 6 px dot. There is no permanent live dot.
  - Each page has its own readouts. The runs list shows the last seven days, and the run review shows the run.
- At 860 px and below, one 52 px bar replaces the rail and the header. It holds the mark, the section in Source Serif 4, the readouts that fit, and a button that opens the menu. On a phone, the sync state replaces the readouts.
- A page title is Source Serif 4, 30 px, weight 600. A card title is an uppercase micro label.
- A control (input, select, switch, quiet button) is 34 px tall with an 8 px radius. A quiet button has the `control` shadow. An input, a select and a search have the `field` shadow. Its edge is `#8E8578`, which has 3:1 contrast on white, on the ground and on paper. A switch, a settings well and a zone number have the same edge. A select shows the quiet name in `muted` and the choice in ink. A solid button is deep olive with paper text.
- A segmented control is a `well` track with a 9 px radius and a 2 px inset. The chosen segment is white with the `thumb` shadow. In the Start CP card, the track also has the `#8E8578` edge, and the chosen segment has a check mark and a stronger shadow.
- A family tag is 18 px tall with a 4 px radius, and uppercase 9.5 px text with 0.08em tracking on the solid family colour.
- The runs list is a card per week under one column head. A row is 56 px. A hovered or focused row takes the `#F7F5F0` tint and a 2 px ink edge on the left.
- A result pill is 22 px tall: olive for in target, ochre on wheat for under the target and for a best, deep heather on heather for over the target and for a CP result.
- The load meter is four 6 px pips: olive for 1 and 2, ochre for 3, deep heather for 4. The heart rate micro-bar is 24 px by 2 px on a `well` track.
- A run without a name from a person gets a title from the part of the day and the family, such as "Morning reps". A file name that a person chose stays, without its extension.
- An alert of a failed form action stands above the button of that action. Its surface is 22% heather over white with a 1 px deep heather edge and no shadow. A deep heather disc with a paper exclamation mark comes before the text. The text is ink, weight 600.
- A field with an error has the `fieldError` shadow. Its reason stands below the field in deep heather, with a small error mark. The iPhone app draws the alert and the field error the same way.
- A banner is a white card row with a 12 px radius and a `well` tile with the glyph of its state. It has no stripe on an edge.
- The homepage shows to a visitor without a session at `/`, without the rail and the header. It shows one made-up run in the parts of the product: prepare, run and review. Never use the data of a person there. `apps/web/test/homeFixture.test.ts` checks that its numbers agree.
- The logo is in `design/logo-final/`. Use the small cuts below 40 px.

### Logo: A1 Heavy Tracks

- The mark is three filled tracks. The inner track is an arch on the baseline. The two outer tracks leave the bend as the ears of a hare.
- `design/logo-final/build.cjs` writes every logo file from one set of numbers. Change the numbers there, then run `node build.cjs` in that folder. Do not edit the SVG files by hand.
- Each cut has its own grid: the master on 64, the small cut on 24 for 20 to 39 px, and the micro cut on 16.
- The inner track is deep olive `#37422A`, the middle track is olive `#56633F`, and the outer track is a light olive `#6E7A4C`. The on-dark cut and the mono cut are for dark grounds and for one-colour use.

## The run signature

The signature is the identity of a run. Olive bars show pace above a line. Heather bars show heart rate below the line. Use it in lists, in headers and on the watch. Do not use it as a baseline for comparison. In the runs list of the web the signature is 176 by 34 px with 44 rounded bars and a `border` line. In the runs list of the phone it is 104 by 36 pt with 40 rounded bars.

## The workout strip

The strip shows a workout as blocks on a time axis: warm-up (wheat), work (deep olive), recovery (line) and cool-down (heather). The width of a block is its duration. The strip is the thread through the product: catalogue, plan, route, watch and review. A structure line gives the same workout in words, for example "20 min warm-up, 5 x 10 min, 3 min easy, 20 min cool-down".

In the review, the strip sits above the charts. The step boundaries go through all chart lanes. The planned target is an olive band behind the measured power, and the time span of a step with a target has a faint olive tint through all lanes. Power over the target is deep heather. Power under the target is a dashed ochre line.

## Charts

- The data picks the chart type. Use bars for a value over time, for totals and for bests per category. Use dots, lines and range bars for the rest. A load bar has a 1 px `#8E8578` edge, because its pale fill alone has less than 3:1 contrast. The bar of a CP test has an ink edge.
- Do not invent mark types. Do not style a mark when a plain mark shows the same data.
- A route is one smooth line with a start mark, a finish mark and kilometre marks.
- Every mark shows data. No decorative images, no textures.

## Maps

The map style "Leveret Heath" comes from `leveretMapStyle` in `packages/tokens/src/mapStyle.ts`. The colours are in `packages/tokens/src/mapTheme.ts`. The web and the phone use the same generator, so the two clients look the same.

- The map has a light theme and a dark theme. The web uses the light theme only. The phone follows the colour scheme of iOS.
- The base map is quiet. It has flat fills and thin lines, and it has no icons, no buildings in 3D and no hill shade.
- Woods, parks, heath and sand each have their own fill. A national park or a nature reserve has a name and no fill, because one fill hides the woods and the heath in it.
- A paved path is a solid line with a casing. An unpaved trail is a dashed line with a halo, and steps have short dashes. A runner can see the surface without a legend.
- A bridge has a darker edge. A trail and steps keep their dashes on a bridge. A tunnel has short dashes in the fill of a built area.
- The route is the strongest mark on the map. It is a 5 px line in the tone of the workout step, on a 9 px casing. The light theme adds a thin edge, and the dark theme adds a glow.
- Open chevrons on the route point in the direction of travel. They show from zoom 12.
- A selected range is a heather edge with a core in the casing tone.
- The start is a filled disc with a triangle. The finish is a disc with a square. The two shapes do not depend on colour. On one place, the start stands to the left of the finish.
- A distance mark is a small disc with a thin ring and the number.
- City, town and village names use sentence case. Area names use upper case. Each label has a halo in the colour of the ground, and a lake name has a halo in the colour of the water.
- The attribution "© OpenStreetMap contributors" sits in the bottom right corner of each live map.
- The buttons of a live map are white, 34 px, with a radius of 8 px, 12 px from the top right corner. Their order is zoom, `Fit route` and `Expand map`. An expanded map has `Close map` first.
- The review map has a lens picker in the top left corner: Target, Power, Pace, Heart rate and Grade. The picker shows only the lenses with data. The first lens is Target for a run with steps, else Pace. The colours are the `routeLensRamps` of `packages/tokens/src/mapTheme.ts`, and the legend is under the picker.
- Power uses the zones of the settings as a share of CP. Pace and Heart rate split the samples into fifths. These three lenses use the mean of 10 seconds. Grade uses a window of 30 m with steps at -5%, -2%, 2% and 5%.
- One point of a run or a route shows at the same time as a puck on the map, a line on the chart or strip, and a readout. A pointer or a key on one of them moves the others. A click on the map holds the point until the chart moves it.
- An expanded review map fills the page and has one lane of the run in a card at its foot. Escape closes it and restores the earlier view.
- The route line of the builder shows a round handle with a plus under the pointer, 12 px or less from the line and more than 16 px from each waypoint. A drag of it adds one waypoint in that leg, and two dashed ink lines show the new legs. A press without a drag adds the waypoint on the line. A finger holds the line for 350 ms first. Escape, a second finger or a new route line cancels the drag.
- The place search of the builder is in the top left corner of a live map. It is 300 px wide and 34 px high with the `field` shadow, and it keeps clear of the buttons on a narrow map. On a page of 720 px or less it is 44 px high. The list below it scrolls when it would reach the grade switch. It has up to six rows of 44 px: the name at weight 600, then the kind and the region in `muted`, as in `Village, Apeldoorn`. The active row has a `#F7F5F0` tint and a 2 px ink edge on the left. Without a match the list shows `No place found`, and without an answer `Search unavailable`.
- A chosen place moves the camera and adds no waypoint. The zoom is 11 for a city, 12 for a town and 14 for each smaller place. Coordinates such as `52.12, 5.87` move the camera to zoom 14 without a request. Without tiles the search does not show.
- The toolbar of the builder is at the bottom centre of the map: Undo, Redo, `Out and back`, Reverse and Clear. `Snap to paths` and `Export GPX` are in the inspector.
- The `Grade` switch of the builder is above the scale, and it is off at the start. It gives the line the five grade colours of the review map, and then its legend shows. A route without terrain data or shorter than 30 m has no grade colours, so the switch is disabled.
- The elevation strip of the builder has the same five grade bands. Its legend goes from `Down` to `Up`.
- Without tiles, without WebGL, or before the map is ready, the page shows the SVG map. One failed tile does not remove the live map.
- The route builder shows a paper grid with a scale in place of the SVG map, and the text `Map unavailable`. A click or a drag of the line adds a waypoint there as on the live map.

| Role | Light | Dark |
| --- | --- | --- |
| Ground | `#F3EEE3` | `#171613` |
| Built area | `#EBE4D6` | `#1D1B17` |
| Building, edge | `#E3DACA`, `#CFC4B0` | `#24221C`, `#34312A` |
| Woods | `#C9D7B2` | `#1B2A17` |
| Park, grass | `#DCE6C6` | `#252E1C` |
| Heath, scrub | `#E6D9DD` | `#2B2129` |
| Sand | `#EFE2C4` | `#2E281A` |
| Water, shore | `#C7DADF`, `#9DBAC3` | `#12303D`, `#2F5566` |
| Minor road | `#FFFFFF` | `#2E2C26` |
| Major road | `#FFFFFF` | `#3A372F` |
| Road casing | `#D8CDBA` | `#0E0D0B` |
| Tunnel casing | `#D8CDBA` | `#34312A` |
| Bridge edge | `#A99C86` | `#6E675A` |
| Paved path, casing | `#FFFFFF`, `#A99C86` | `#8F8672`, `#0E0D0B` |
| Trail | `#6F6048` | `#C2B28D` |
| Boundary | `#CFC3AE` | `#34312A` |
| City, town, village name | `#3A362F` | `#E3D6C1` |
| Suburb name | `#6C645A` | `#9A917F` |
| Green area name | `#4F5F3C` | `#9DB07A` |
| Water name | `#3F5E68` | `#6FA0B0` |
| Road name | `#605950` | `#8F8676` |

| Route part | Light | Dark |
| --- | --- | --- |
| Casing, chevron | `#FFFFFF` | `#0E0D0B` |
| Edge or glow | `#1F1D1A` at 16%, 10.5 px | `#B6D47A` at 16%, 15 px |
| Easy | `#8C8273` | `#A39A8A` |
| In target | `#56633F` | `#B6D47A` |
| Over target | `#7D4470` | `#E3A6CF` |
| Under target, dashed | `#8A6C30` | `#E9B45C` |
| Saved or built route | `#37422A` | `#B6D47A` |
| Planned route | `#1F1D1A` at 30%, 6 px | `#E3D6C1` at 30%, 6 px |

`routeLensRamps` holds the colour ramps for power, pace, heart rate and grade. Each step of a ramp and each tone has a contrast of 3:1 or more on the casing of its theme.

The tiles hold no polygons for OpenStreetMap heath, only name points. Heath without a `scrub`, `grassland` or `meadow` area shows the ground colour.

The colours come from the board M1-01 of the Paper design file. The light names of suburbs, green areas, water and roads are darker than on the board. Each has a contrast of 4.5:1 or more on the fills that it crosses.

## Comparison

- Compare like with like. The run families are: Easy, Reps, Long, Steady hard and Test. Each family has its own view and its own main comparison.
- Compare a run with earlier runs of the same family and the same structure. Prefer recent runs. Never compare with all runs.
- One device everywhere: this run is solid, the earlier run is pale. Show the difference as a number.
- Put values that a runner compares in a table: one column per value, numbers on the right edge, text on the left edge, tabular figures, and the unit in the column head. A cell does not repeat the unit. This applies to before and after, planned and done, and rep by rep.
- When no comparable run exists, show the run alone.
- ADR 0010 ("The comparison of runs") has the rules for an equal session, a comparable run, the usual value, a done rep and a better value.
- A run with an equal earlier session shows its reps against the newest one: one row for each planned rep, then the average and the target of each run. A rep that is cut short has the mark `Cut short` and no change. The averages and the readouts have a change only when both runs did the same reps in full.
- A race, a test and a run without an equal session show the values of their family: this run, the last run, the usual value and the change. The head of the usual column has the number of runs. A row whose value comes from fewer runs shows its own number.
- Reps, steady hard runs and tests compare their work steps. Easy runs, long runs and races compare the whole run. A long run adds its two halves. When this run or the last run has recorded work steps, a run without them shows these values as missing. When neither run has them, the table compares the whole runs.
- A value that a run does not have shows as `-`. A row that this run and the last run do not have is not in the table.
- The change of a value has a colour only when the value has a better direction.
- Similar sessions: up to 4 equal sessions, with this run first. Two charts show the power and the heart rate of each rep. An older session has a paler line. The table has the averages of each session and the change since the oldest one.
- A run that left its plan has the done reps in its head, such as `3 of 5 reps`, and two strips on one time scale: planned above done. A rep keeps its number of the plan in both strips.
- The steps table has a row for each step of the plan. A step that is not full has the mark `Not done`, `Cut short` or `Trimmed`. A recovery is not in the table, and a shorter recovery does not count as a left plan.
- A plan with more than 8 reps groups them in sets. A set has the same planned length and target, and the same recovery between its reps. A set is closed when each rep is done, and open when a rep is not done.
- The weather of a run is one line in its head: temperature, humidity and wind. The family table shows it for both runs, without a colour. The similar sessions show the temperature. Each place has the credit `Apple Weather` with the link `Data sources`.
- The pace of a run, a step and a lap is its time without the pauses, divided by its distance. A review uses the stored mean speed only when the time or the distance is missing.
- A race has an ink badge "Race" beside the badge of its family, in the runs list and in the head of the review. A race is not a family.

## Text

- The interface does not explain or advise in sentences.
- Use an icon and a plain name for each metric. Put the unit next to the number or in the column head.
- When the runner chose `% CP`, a page shows the powers and power targets of runs and workouts in percent of CP, with that unit in the head. A done run uses the CP of its day on the scale of its power source. A run without a CP shows watts. The CP itself, the efficiency, the power curve and the attempts of a stretch stay in watts.
- Use a chart title, axis units and a legend when colour has a meaning that is not obvious.
- Name the power source of a run and of the critical power: `Pod`, `Watch` or `Unknown`. The two devices have different scales. The runs list of the phone names the source of the critical power when it is known. A row names its source only when that source is not the source of the critical power. An unknown source shows there as `Unknown source`. The review of a run names its source.
- Put `~` directly before a load from the critical power of the other power source, such as `~52`. A screen reader says `estimated 52`.
- In a comparison of a workout with a route, put `~` before a distance or a time that comes from the average speed of the runner. An exact value has no `~`.
- Give split targets only for a finish time that the model says the runner can hold. For a faster goal, put the goal and the model in a table and show where W' is empty.
- The text in a chart, in its legend and on a map is at least 11 px on the screen at each width. The text in a chart does not grow with the chart: it is 12 px at most. A chart that does not fit scrolls sideways.
- A chart of past days opens at its newest day, and its value axis stays in view. The streams of one run open at the start of the run.
- Do not put a dot, a pipe, a slash or an arrow between facts. Use a comma, a preposition, or space between separate elements.
- Do not write a caption that says what the reader can see.
- Give more explanation only behind an info button.

## Phone

The phone follows the appearance of iOS. The Paper boards are P3-06 for light and P3-07 for dark. `apps/ios/Shared/Tokens.swift` holds the colours.

| Role | Light | Dark |
| --- | --- | --- |
| Canvas | `#F7EFE2` | `#100F0D` |
| Surface | `#FFFFFF` | `#1B1916` |
| Ink | `#1F1D1A` | `#F3ECDF` |
| Muted | `#6A6155` | `#B8AE9D` |
| Line, the rules on the canvas | `#E3D6C1` | `#2F2B26` |
| Hairline, the rule between two rows | `#F0ECE5` | `#2A2622` |
| Field edge | `#8E8578` | `#7A7165` |
| Olive | `#56633F` | `#B6D47A` |
| Heather | `#C9A9C0` | `#C9A9C0` |
| Heart rate bars of the signature | `#A67C9B` | `#C9A9C0` |
| Ochre | `#B08A3E` | `#E9B45C` |
| Deep heather | `#7D4470` | `#E3A6CF` |
| Pip off | `#E3DED4` | `#4A443B` |
| Easy | `#56633F` | `#B6D47A` |
| Reps | `#7D4470` | `#E3A6CF` |
| Long | `#37422A` | `#8FAE5A` |
| Steady hard | `#6A6155` | `#E9B45C` |
| Test and race | `#1F1D1A` | `#F3ECDF` |
| Text on a family colour | `#FCF7EE` | `#14130F` |
| Best pill, fill and text | `#F4E8D3`, `#6B511F` | `#3C3221`, `#E9B45C` |
| CP pill, fill and text | `#EDE2EA`, `#7D4470` | `#3B3034`, `#E3A6CF` |

- Secondary text on sand is `muted`. The `label` colour has less than 4.5:1 contrast there.
- A card has a 14 pt radius and a 1 pt edge. In light mode it also has a soft shadow. In dark mode the edge is `#F3ECDF` at 8%, and there is no shadow.
- The sync state shows only while it matters: `Syncing`, `Offline`, `Not stored` or `Demo`, with a 6 pt dot.

### Runs list

- The head is in the content: the title in the serif at 32 pt, the sync state, and a 44 pt button that imports a FIT file.
- A strip between two rules shows the last 7 days: distance, runs and load. The last cell is the CP with its power source, such as `CP, Pod`. A cell without a value does not show.
- The search field and the family chips are always in view under the strip. The search field is a 40 pt capsule, and a chip is 32 pt tall. The selected chip has the colour of its family. The selected `All` is deep olive, or sage in dark mode.
- Each week is one card. Its header has the name and the days on the left, and the totals on the right, such as `38.1 km, 4 runs, 3h 22m`. When one header does not fit on a line, all headers use two lines.
- A row has the title with the race tag and the family tag, then the start with the result pill. A run without a family has no tag.
- The numbers stand in three lanes of 78, 68 and 68 pt. The first line has distance, time and pace. The second line has power, heart rate and load. Each number has its unit, because the list has no column head.
- A missing power or heart rate shows no `-`. The next number moves to the left, and the load keeps its lane.
- The load has the four pips of the web, with the same levels.
- The date line names the power source of a run on another scale than the CP, such as `Tue 29 Dec at 06:42, Watch`.
- A test run with a CP shows it in the result pill, such as `305 W CP`. Another run shows the longest standard duration where it holds the best power, such as `312 W 5 min PR`.
- At the accessibility text sizes, the numbers stack and the signature does not show. The tags, the result pill and the sync state also stack when a line is too narrow.
- When the search or a filter hides all runs, the list shows `No results` and the button `Show all runs`. Only a list without runs shows `Import FIT`.

### Map of a run and a route

The Paper board is M1-04. The map has a card on the page and a sheet over the whole screen.

- The card is 220 pt high in a run review and 260 pt high in a saved route. It does not pan or zoom, so a swipe on it scrolls the page.
- A tap on the card, or the 36 pt glass button in its top right corner, opens the sheet. The button has a 44 pt target.
- The scale bar stands in the bottom left corner of the card and above the scrubber of the sheet. It is a 4 pt bracket of at most 80 pt, with the distance above it.
- The sheet pans, zooms and turns, and it does not tilt. The right edge has 44 pt glass buttons for `Fit route` and `My location`. The compass shows only while north is not up.
- The app asks for the location at the first tap on `My location`. The map moves there only inside the area of the offline map.
- The lens pills colour the route. A run has `Target`, `Power`, `Pace`, `Heart rate` and `Grade`. A route has `Route` and `Grade`. A lens without data has no pill.
- Power, pace, heart rate and grade each have five colours, with the four breaks between them in the legend. The power breaks are the zones of the runner. Without a CP, power has five equal parts of the run.
- Power, pace and heart rate are a mean over 10 seconds. The grade is over 30 m.
- The part of a route between two samples has the colour of its second sample. The map, the drawn route and the elevation strip use this one rule.
- A work step without a measured power has no side of its target, so it has the easy colour.
- The card of a run has the target colours. The card of a route has the grade colours.
- Without tiles, the card and the sheet show the drawn route. The sheet then keeps the lenses and the scrubber, and it has no map buttons.

### Scrub

- The map, the chart and the elevation strip of a screen share one selected point.
- The point is a puck on the map, and a rule with a dot on each line of a chart. A row above the chart of a run shows the time, power, pace and heart rate at the point. Without a point it shows the averages.
- The chart of a review drops the point when the finger leaves it. The sheet and the elevation strip keep the point.
- A whole kilometer or mile gives a selection haptic. A step boundary gives a light impact.
- The scrubber of the sheet has a lane for power, pace, heart rate or elevation over the distance. A drag works over the full 64 pt of the lane.
- When the puck comes within 48 pt of an edge or a control, the map moves. With Reduce Motion, the map moves without an animation.
- A tap on the route in the sheet selects the nearest point.

### Elevation of a route

- The elevation card stands under the map of a saved route. It shows the profile with a fill in the five grade colours, under a 1.2 pt ink line.
- The header shows the lowest and the highest elevation. During a scrub it shows the distance, the elevation and the grade, such as `3.24 km, 34 m, +2.1%`.
- The strip is at least 20 m high in scale, so a level route looks level.
- A route without a measured profile has no elevation card. An invented profile of a server without terrain data does not show.

## Watch

- Black ground. Apple Watch shape.
- Type (Direction 3): the one main number of a screen is a heavy sans with tabular figures, so the digits do not move while they change. The other numbers are a bold sans with tabular figures. The micro labels, such as `LAP PACE` or `REP 4 / 5`, are uppercase monospaced text. The watch uses no serif.
- Luminous colours on the black ground: sage `#B6D47A` in the target and for the main action, pink heather `#E3A6CF` over the target, amber `#E9B45C` under the target, and warm off-white `#E3D6C1` for labels.
- One main number per step: the value of its target, which is power, heart rate or pace. The workout strip shows the position in the workout.
- The main number never loses a digit, at each case size and text size. The time or the distance left next to it gets smaller first. The label under that number holds its unit, such as `MI LEFT`. A pace has its unit in the target row under it.
- At a large text size, a live screen lowers the growth of its text until its last row fits the height of the case.
- The title of a run screen sits on the row of the system clock. The content uses the rest of the screen, down to the bottom edge. The pages of a run show no page dots.
- The live, controls, paused, discard and interrupted screens do not scroll at any case size and text size. Their buttons are 48 points high and stay on the screen. When space is short, the paused screen drops the averages first, then the strip, and then the reason of the pause.
- The pre-run screen has one readiness band above the start, with a cell for the power sensor, the GPS and the heart rate. The Paper board is A2-03. Only the part above the band scrolls.
- A ready cell has a sage check and white text. A cell has a coloured fill only when its sensor is not ready: amber while the watch searches, and pink heather when the sensor is not available.
- The power cell names the source, `Pod` or `Watch`, and shows the power window, such as `3 s`, when the source is ready. A pod that the runner expects shows as ready only when it is connected.
- `Cancel` on the pre-run screen is a round close button on the row of the system clock. The state `READY` or `SEARCHING` stands next to it.
- The pre-run screen shows `Auto-pause` and `Water Lock` only when the setting is on.
- `Start` is Action Button orange `#F0641E` with dark ink `#10140B` only on a watch with an Action Button. On another watch it is sage. While a sensor is not ready, the button is grey and says `Start anyway`.
- `LAP PACE` is the pace of the active step. In an open run, and in a step of 30 minutes or 6 km and longer, it is the pace of the open kilometer or mile. A press of the lap button in an open run starts a new lap.
- The finish time is the largest number of the race screen. The gap next to it is that finish time minus the goal, and both have the colour of the gap.
- A lap card covers the lower rows and moves nothing.
- A step without a target shows `No target` in the target row.
- When the storage is full, the pre-run screen, the live screen and the controls page show that the run has no backup.
- A step change fills the screen for 3 seconds with one short haptic. It shows the name of the new step, its length as the largest number and its target. The bottom line keeps the power, the pace and the heart rate of the step that ended. The Paper board is A3-03, screen 2. The ground is black, so the always-on screen shows the same picture with less light. A touch or the lap button closes the signal and does not end the new step.
- The work steps of a workout have one count, such as `REP 2 / 4`, on the watch and in the reviews. Work steps with different names keep their names. One single work step is no rep.
- A hold button has one fill that moves from left to right at a constant speed. The fill is white with dark text. A hold button with a ring has a light tint as its fill, and the ring stays whole above it. The button springs to 95% of its size during the hold. At the end of the hold, the fill stays full and the button springs back with a short pulse. An early release moves the fill back to the start. A haptic marks the start and the end of the hold, because a thumb can cover the button.
- At a battery of 10% or lower, the `Hold to finish` button on the controls page is amber. No button for a low battery covers the live screen or the route page.
- The controls page shows no step signal. A lap of an open run and the end of the last step show a card over the lower rows for 4 seconds.
- No illustration during a run.
- The target of the step shows in full at each case size and text size, and its numbers never shrink. When space is short, the target bar gets shorter first, then the word `Under`, `In` or `Over` gets smaller, and then the bar goes away. A low battery replaces the bar. When the battery has no space, its text shortens to the percentage, and then the arrow and its colour show the zone without the word.

### Route page

The Paper boards are A4-01, screens 1 and 3, A4-04 for the ground, and M1-05 for the chevrons, the zoom pill and north-up. The page is the third page of a run, and it exists only with a route file on the watch.

- The ground is black. The route ahead is sage, and the route behind is heather `#9C6A8F`. Amber is only for a runner off the route or without GPS.
- The top shows the state `ON ROUTE`, the distance left as the main number, and a progress bar. The bottom row shows pace, power and distance in three columns.
- The map turns, so the direction of the run is up. The runner is a white arrow at one place on the screen. The Digital Crown sets the width of the map: 300 m, 600 m, 1.2 km, 2.4 km or the whole route.
- Dark chevrons `#10140B` on the route ahead show its direction. They stand 28 points apart, and 40 points apart at 2.4 km and for the whole route. The first one is 20 points ahead of the runner. No chevron stands within 14 points of the runner or a mark. A chevron within 6.5 points of an earlier one with the opposite direction is left out. The screen shows 40 chevrons at most, the first ones along the route. The route behind and the always-on screen have none.
- A turn of the crown shows the zoom pill at the top of the map: the width of the map and five dots, with a sage capsule for the current zoom. With miles, the widths are 1000 ft, 2000 ft, 0.75 mi and 1.5 mi. The pill goes away 1.5 seconds after the last change. The always-on screen has no pill. A turn of the crown shows no pill off the route or without a position, because the map then chooses its own width.
- A tap on the map changes between course-up and north-up, with a click haptic and the new direction in the pill. The watch keeps the choice for the next runs. With north up, the arrow of the runner turns to the course. Off the route, the pill has no dots. It stands above the bottom row when the nearest point of the route is above the runner, so it does not cover the ring.
- A circle with `N` at the top right of the map shows that north is up. The map of the whole route always has north up, so it has no circle and a tap does nothing.
- A kilometer mark is a black dot with a warm off-white ring. The map labels have a black halo of 1 point.
- The start mark is an open ring and the finish mark is a filled disc, both in warm off-white. When both are at one place, they stand side by side. The map of the whole route shows both marks, also before the first position and without GPS.
- Off the route, an amber block shows the distance to the route. A dotted amber line joins the runner to the nearest point. The corner of the system clock stays black, because the system draws a white clock.
- Without GPS for 10 seconds, the state is `NO GPS`, the map shows the whole route, and the arrow is hollow at the last known place.
- The always-on screen shows the amber block as amber text on black.
- A route pack on the watch adds dark ground layers under the route. Without a usable pack, the ground stays plain black and the page shows no message.
- The layers, from back to front, are water `#102A38`, woods `#1C2E16`, open land such as heath and park `#261C23`, streams `#245068`, minor roads `#30362F`, paths `#8A8168` and major roads `#4A514B`. Water, woods and open land are fills. The other layers are lines.
- At 300 m, 600 m and 1.2 km, a water area has a shoreline of 1 point in the colour of a stream.
- A road is wide and dim, and a path is thin and lighter. No ground mark is brighter than the route or wider than the route.
- The line width of a layer follows the zoom. At 600 m on a screen of 205 points, a major road is 3.5 points, a minor road is 2 points, and a path is 1.25 points.
- The 2.4 km map hides open land and minor roads. The map of the whole route shows only water, woods and major roads.
- The always-on screen draws only paths and major roads, at 55% opacity. The map of the whole route then shows only major roads.
- The Watch page of the settings shows the attribution "© OpenStreetMap contributors".
- The route adds one row to the list of runs and one row to the pre-run screen. A route that is not on the watch shows in amber, and the run still starts.

## Open points

- The wind forecast and the transfer to the watch are mock-ups.
- The route builder shows no waytype or surface shares, no stretches on the route, no pace and no workout fit yet. The board W4-01 has them.
- Without a Valhalla server, the route builder draws straight legs and a synthetic profile, and shows "Route service unavailable".
- The map needs a tile archive in the `MapTiles` bucket (`tooling/maps/README.md`). Until an operator uploads it, every map shows the SVG map.
- The phone colours of the built area and the road edge need a block in Paper.
- The 16 px logo reads as an arch, not as a hare.

# 0011: The workout model, the catalogue and generation

Status: proposed, 2026-12-15.

Labels: "verified" is a fact that the research read in the source. "Excerpt" is a fact seen only in a search excerpt. "Inferred" follows from verified facts. "Guess" has no source.

## Context

The runner makes a workout, picks one from a large catalogue, or lets Leveret make one or a few. A goal (for example a half marathon with a target time) needs a plan of workouts.

The old application had steps with a kind, one target (pace or heart rate) and one duration (time or distance). It had no power target.

## Choice

### One workout model

`packages/contract` defines the workout:

- A workout is a list of elements. An element is a step or a repeat. A repeat has a count and a list of steps.
- A step has a kind (warm-up, work, recovery, cool-down), a name, an end condition and a target.
- The end condition is a time, a distance or "until the button".
- The target is a range in one of: percent of critical power, pace, heart rate, or none.

This follows the meaning of the FIT workout file (excerpt, <https://developer.garmin.com/fit/articles/file-types/workout.html>), with repeats as a tree.

A workout holds relative targets. The server compiles it to absolute numbers for one runner on one date (see 0002). The compiled form is also what the review screen lays over the charts.

Export formats come later, each as one function from this model: WorkoutKit (for the path without our watch application), FIT workout, and text.

### The catalogue

- The catalogue is data in the repository: one file per workout template, in the workout model, with a type, a purpose tag and parameters (for example the count and the work duration).
- The owner and the build work write the templates from the common structures of running training. A structure such as "6 times 800 m" is an idea and has no copyright (excerpt, Bikram v. Evolation, 9th Circuit 2015). The text and the plan tables of a book are protected. This is an inference, not legal advice.
- Leveret does not copy the Stryd library or a book plan.
- The planned workouts in the history of the owner are the first source: each structure that the owner ran becomes a template of the owner.
- A template with parameters gives many workouts. "Large" comes from the parameters, not from thousands of files.

`packages/workouts/src/catalogue/` holds the templates. `instantiate` makes a workout from a template and its values. `GET /workouts/catalogue` gives each template with its default steps and totals for the runner.

### Saved workouts and scheduled runs

- A saved workout belongs to one runner. A delete names the stored revision and keeps the row with `deleted: true`. A write from the new revision restores it.
- With `autoName`, the server stores the name that `structureName` gives the structure. Without it, the server keeps the name of the request.
- A scheduled run puts a workout and an optional route on a calendar day. Its source is a saved workout or a template with values.
- A scheduled run holds a snapshot of its workout. An edit of the saved workout changes the snapshot of each planned run of today and later. A done run, a skipped run and a run of the past keep their snapshot.
- A run of today or later that becomes planned again takes the current workout. This applies when the runner plans a skipped run, removes the link to a recording, restores a scheduled run, or deletes the recording. A deleted workout leaves the snapshot as it is.
- The server compiles the snapshot at each read, so a new critical power changes the targets of the runs to come.
- The critical power is the manual value when the runner set one, and else the last fitted value.
- A manual critical power is from 50 to 1 000 watts. Another value gives 400. The server ignores a stored value outside this range.
- Each compiled target of power stays from 10 to 3 000 watts.

### Planned totals

`plannedTotals` gives the time, the distance and the load of a workout. The speed of the runner is the total distance over the total time of the last 90 days. A total that needs an unknown value is absent.

### Limits of a workout

The server refuses a workout outside these limits with 400. The read of a stored snapshot applies the same limits:

| Value                | Limit                                                                     |
| -------------------- | ------------------------------------------------------------------------- |
| One step             | 24 hours, 500 km                                                          |
| All steps, repeated  | 48 hours, 1 000 km                                                        |
| Target of power      | 10 to 500 percent of the critical power, or 10 to 3 000 watts             |
| Target of pace       | 60 to 3 600 seconds per kilometre                                         |
| Target of heart rate | 30 to 250 beats per minute                                                |

### Generation: rules first

| Task                                     | Method                                                                                                                                                                     |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Give me a workout for today"            | Rules pick templates by purpose, by the form of today and by what the last days held. Rules set the parameters from critical power and from the last run of the same kind. |
| A plan to a goal                         | Rules: phases to the race date, a weekly load that rises within a limit, a long run that grows in steps, a taper.                                                          |
| Free text ("something short with hills") | A language model picks a template and parameters from the catalogue. It does not write steps. Later, and optional.                                                         |

The limit of the weekly rise comes from the fitness model: a rise of fitness above 5 to 7 points per week for 4 weeks is too much (verified, Coggan). Leveret takes the low end: at most 5 points in one week, and at most 18 points in 4 weeks. The 18 is a choice.

The rules have the version `rules-v5`. A change of a rule or of a number changes the version. A stored plan of another version is `stale`, and its course does not count. The code is in `packages/workouts/src/generate/` and `packages/models/src/PlanLoad.ts`. It reads no clock and no random source: the day is an argument.

**Each number in the sections below is a choice of Leveret, without a source, unless the text names one.** Load and fitness have the scale of `packages/models`: one hour at critical power has a load of 100.

#### The weeks of a plan

- `POST /plan/generate` needs a goal race and a critical power. It refuses with 400 and a `reason`: `no-goal`, `race-in-past`, `race-too-far` (more than 52 weeks), `no-cp` or `invalid-date`.
- The phases are base, build, peak, taper and race. A race of 15 km or more has 2 taper weeks. A shorter race has 1.
- The race week and the taper weeks come first, then the peak. The peak has 2 weeks from 8 weeks before the taper on, and else 1. Within the last 24 weeks before the race, the build has 45 percent of the weeks before the peak, and at least 1 of them. Earlier weeks stay in base. A plan of 3 weeks to a race below 15 km then has a peak, a taper and a race week.
- A deload week has 80 percent of the load. The count goes back from the last week before the taper: 3 loading weeks, then 1 deload week. So the last 3 weeks before the taper always load, in the peak too.
- The first 2 weeks of a plan are never a deload week. A plan can then start with 4 or 5 loading weeks. All later blocks have at most 3.
- A week can rise by 6 percent, and only in the last 24 weeks before the race. An earlier week holds its load. A rise over 40 weeks gives a load that nobody asked for. A runner below the full plan is the exception (see below).
- The first week starts from the mean load of the last 4 full weeks, or of the 2 or 3 full weeks that exist. With fewer it starts from 7 times the fitness. It is at least 80.
- The load of a normal week stops at a value for the race distance: 350 (5 km), 400 (10 km), 500 (half marathon) or 600 (longer). It can always rise to 10 percent above the start, also when the start is just below or above that value.
- The taper weeks have 75 and 55 percent of the highest load. The race week has 40 percent, without the race.
- The difference of a generation shows the planned runs of each week as the calendar shows them after an apply: their load, the longest one and their number. A skipped run does not count. The budget of a week is in the plan and not in the difference, because the runs of a week do not always fill it.
- The fitness limits come after these numbers and can only lower a week. The calculation treats added load as load on the last day of the week, which is the strictest case.
- The target time of the race is not an input of the rules. So a change of only the target time changes no run, and `stale` stays `false`.
- A plan for the same race keeps its first Monday, so a new generation does not move the phases and the deload weeks.
- A week that already started gets the part of its load for the run days that are left. When the week still asks for the same load, it keeps the runs that it still has. A run that the runner missed then does not make the other days longer.

#### A plan that is built again

A generation stores facts, not corrections. Each later generation for the same race computes the rest again from the real training. A late recording, an illness that the runner enters later and the number of generations therefore cannot leave a wrong plan behind.

The course of a plan holds:

- its start: the Monday, the weekly load, the fitness, the longest run, the run days and the base for hard runs;
- the full plan: the load, the load of the runs and the long run of each week, for a runner who does all of it and has no adaptation;
- the last week and the weeks to come, as the last generation planned them.

The code builds the full plan one time, in the first week. In that week it starts again when the start values change. A new course is also necessary for another race and when runs from before the known history arrive.

In the full plan, a week rises from the last normal load. A week that a limit lowered does not lower that load. The same holds for a week with runs that cannot get longer. The long run follows the same rule.

#### What the training supports

Each week asks for the part of the full plan that the real training supports, times the part that the adaptations leave.

- After each week the code compares the real load with the runs of the full plan. The square root of this part is the supported part. A runner who does 70 percent of each plan then gets about 70 percent of the full plan, also when the full plan rises. From 97 percent a week counts as done.
- One week takes at most 20 percent. After 1, 2 and 3 weeks without a run, 80, 64 and 51 percent are left.
- A normal week asks for at most 10 percent more than the normal week before it, or for the rise of the full plan when that is more. With a short history it is 6 percent, because no limit of fitness checks the rise.
- The comparison is with the full plan, never with the lowered one. More training in a past week therefore never gives less load, and less training never gives more. This holds for the load that a week asks for. The limits on the rise of fitness come after it.
- An adapted week compares with the load that the adaptation leaves, with 50 percent as the lowest. The first week of an adaptation takes nothing from a runner who trained in the week before. From the second week without training the rule is the same for an illness and for missed weeks.
- A plan that starts inside a week does not judge that week.
- The second taper week and the race week never ask for more than the taper week before them asked for. When an adaptation lowered that week, its load without the adaptation counts. The code reads the asked load, because the limits of fitness lower the budget and depend on the day of the generation.
- The weeks to come count with the load of their runs. These runs change in steps of 5 minutes, so more training can lower the asked load of a later week. The largest measured difference is 14.2 percent, and a test limits it to 15 percent. Most differences are below 5 percent. The next generation reads the real training. The asked load of the week of today never falls. A rule that counts the asked load in place of the runs removes this difference. It also moves the plan of a runner who does exactly what it says, so it is not used.

A load that is a rounding error below a whole number counts as that number. Without this rule, a runner who does each run can lose 5 minutes of each easy run, and the later weeks then follow.

The full plan of a new course starts from the best mean load of 4 weeks in the last 26 weeks, when that is above the mean load of now. The first week starts from the mean load of now, or from 80 percent of the load that holds the fitness (7 times the fitness) when that is higher. The fitness limits of the full plan start from the fitness of now. The long run starts from the last 4 weeks with a run. Each week off after them takes 15 percent, as inside a plan.

`apps/api/test/support/planProperties.ts` checks these rules for random runners. The suite runs a few fixed seeds. For a longer run, call `problemsOf(seed)` for more seeds.

#### The run days

- The run days are the most frequent weekdays of the last 8 weeks, from 3 to 6 days. The long run goes on the usual day of the long runs.
- With fewer than 8 full weeks of history, only those weeks give the number of run days.
- A runner without a history gets Tuesday, Thursday and Sunday.
- There is no run on the 2 days before the race and on the race day.

#### The long run

- The rise to the cap is spread over all full weeks. The step is the distance to the cap divided by the full weeks that are left, this week included. It is a whole number from 0 to 2 km.
- The last full week before the taper has the cap, when steps of 2 km can reach it. After a week that was cut, the next steps grow.
- A new plan starts at 75 percent of the cap or lower, also for a runner who already runs longer.
- A full long run is at most 2 km above the length that the runs of the runner carry. A longer run raises this length. A week whose longest run is below 70 percent of it takes up to 15 percent. A deload and a taper week need less, in proportion.
- A deload week has 75 percent of the last full week.
- The cap is 14 km (5 km race), 18 km (10 km), 24 km (half marathon) or 32 km (marathon and longer).
- It is at most 3 hours and at most 50 percent of the load of the week. With 3 run days or fewer it is at most 60 percent.
- The reason for the 60 percent: with 3 run days, a week has only 2 other runs. At 50 percent the marathon plan of such a runner stops at 24 km, and the long run gets shorter toward the race. At 60 percent it reaches the cap.
- From 13 days before the race on, it is at most 60 percent of the longest one. The last long run is 6 days before the race or earlier.
- The target of the first full long run is 8 km or longer, also for a runner without a history. Below 10 km the workout is an easy run in 5-minute steps, so its rounded distance can be shorter.
- Two long runs have at least 5 days between their dates. A hard run is not on the day before or after a long run.
- A long run below 10 km, or for a runner without a known speed, is an easy run on time.

#### The hard runs

- A runner with a fitness below 20 gets no hard run. A runner with a short history also needs 28 days since the first run.
- A done run without a planned workout counts as a hard run from a load of 75 per hour. A run counts as a long run from 90 minutes.
- A runner with fewer than 6 runs in the last 28 days first gets 3 weeks without a hard run.
- A normal week has 1 hard run, or 2 from 5 run days. A deload or a taper week has at most 1.
- Two hard runs have at least 2 days between them. The last hard run is 4 days before the race or earlier.
- The load of a hard run is at most 1.5 times the fitness, with 40 as the lowest limit. It is also at most 30 percent of the week.
- The budget of a week can drop to the load of its runs. The part of the long run and the 30 percent of a hard run count from that final budget.
- A break is 14 days or more with at most one run, whatever its cause. After it, a runner gets as many weeks without a hard run as the break had, 3 at most. They count from the run that ends the break. A second break adds its own weeks.
- The rule reads the days with a run of the last 26 weeks. The break before the first known run has no known length, so that run gives the 28 days of a new runner.
- An illness of 7 days or more gives 7 days without a hard run, from the first run after it. An illness of 14 days without runs is also a break. A vacation and a missed week do not have this rule.
- The plan and the workout for a day use the same rules for a break and an illness. A hard run of a started week that comes too early makes the generation build that week again. A run that the runner locked stays.
- The templates are tempo and steady repeats (base), threshold and steady repeats (build), VO2 and threshold repeats (peak), and threshold repeats (taper). A template that does not fit gives its place to the next one.
- A run with 90 percent of its work time inside the target raises the next run of the template. Below 70 percent it lowers the next one. Inside a plan that goes on, a done run without a step result counts as a run inside its target. After 28 days the template starts again from its default.

#### A short history

Fitness starts at 0 on the day of the first stored run. It then rises without a rise in training. With a constant daily load `L`, it rises 0.35 `L` in the 28 days up to day 42, and 0.18 `L` in the 28 days up to day 70.

- A week has a short history when it starts less than 70 days after the first run with a load. A gap in an old history does not make it short.
- The 2 limits on the rise of fitness do not apply to such a week. Its limit is the mean load of the last 2 to 4 full weeks. The first normal week holds it. Each normal week after that can add 6 percent.
- With fewer than 2 full weeks, all limits apply and the plan starts low.
- The hard runs read the fitness without its start at 0: the fitness divided by `1 - e^(-days / 42)`. The form for the workout of a day uses the same correction. Without it, a normal week looks like a form that needs recovery.
- The correction trusts a few weeks of data. The minimum of 28 days before the first hard run limits that risk.
- The suggestion for a day without a plan uses the mean load as the budget of its week.

The numbers 70, 28 and 2 are choices of Leveret.

#### Easy runs and adaptations

- Easy runs fill the other days, from 30 to 75 minutes. With 3 run days or fewer they can have 85 minutes, because a run counts as long from 90 minutes. An easy run is not longer than the long run of its week. The budget of a week drops to what its runs can give.
- An illness and a missed week have only easy runs. With a capacity of 0 they have no run.
- A generation puts no run on a day of a vacation, whatever its capacity. It removes the runs of the plan that it can change there. The capacity is the load that the runner does without the plan, so the days around the vacation do not get it. A run in the vacation uses that load first. Only the load above it comes off the other days. The workout for today is easy in a vacation, because the runner asks for it.
- The weeks after an adaptation start lower: 70 and then 90 percent after an illness, 85 percent after a vacation or a missed week, 90 percent after a B-race.
- The day of a B-race has no other run. It counts as a hard and a long run.

#### The runs of the runner

- A scheduled run has an `origin`: `user` or `plan`. Only a `plan` run has a lock.
- Each change that a client makes to a run of the plan sets `locked: true`: the day, the workout, the route or the link to a recorded run. A skip and its restore keep the lock as it was, because a generation never changes a skipped run. `locked: false` in `PUT /scheduled-runs/:scheduledRunId` gives the run back to the plan.
- A generation never changes or removes a `user` run, a locked run, a done or skipped run, a run of the past, or the run of today when the runner already ran today.
- The rest of the week counts the load of those runs. A planned run without a known load counts as 60.
- A run keeps its place in the plan. A long run that the runner made short, moved to another week, skipped or did does not come back. The load of a done run counts on the day of its recording. The same holds for a hard run.
- A run of the plan that the runner deletes can come back with a new identifier at the next generation. To keep a day free, skip the run.
- A restore of a deleted run ([0006](0006-sync-and-offline.md)) brings back the same run with its slot, so the next generation finds nothing to add. After a generation filled the slot, the restore gives 409.

#### A run that does not read

The server can fail to read a stored run, for example when its workout is not valid JSON. The generation and the workout for a day then follow these rules:

- The run keeps its day, scheduled or recorded. The plan puts no second run there, and the workout for that day is empty.
- The load of the run is unknown, and the server makes up no number. The week keeps 60 percent of its load free, which is the largest part that one run can have. The answer has no `weekLoadLeft`.
- The run counts as a hard run and as a long run for the days around it. A run before the day also takes away `form`.
- A run that the runner skipped takes no day and no load.
- A run whose date does not read limits no day.
- `unreadableIds` names each of these runs in the dry run, the apply and the workout for a day. The web shows their number.

#### Slots and identifiers

- Each run of the plan has a slot: the Monday and a name, for example `2026-12-21:long`, `:q1` or `:e2`.
- Two runs never have the same slot. A unique index in the store guards this.
- A slot that stays keeps its identifier. A change of its day or workout raises the revision and takes the route away.
- A slot that goes leaves a tombstone, as a delete by the runner does.
- A new slot gets `plan.<generation>.<Monday>.<name>`. No other run gets an identifier that a run had.

#### Dates

`PUT /plan` and the `update_plan` tool refuse a day that does not exist, for example 29 February 2027. This covers the goal race, the block weeks and the adaptations. A generation refuses a stored plan with such a day, or with an adaptation that ends before it starts, with `invalid-date`. A client can read and replace that plan.

#### Dry run and apply

- A request without a token is a dry run. It gives the difference and writes nothing.
- The token is a SHA-256 hash of the rules version, the revision of the plan, the weeks, and the added, changed and removed runs with the totals that a screen shows.
- An apply computes the difference again and compares it inside the write transaction. A different result gives 409. A second apply of the same token also gives 409, because the first one raised the revision.
- A dry run without a difference shows the stored plan with its revision. An apply of it writes nothing and succeeds, and so does each repeat.
- An apply writes one row for each run, the plan and one change number.
- `generation.stale` is `true` when the race date, the distance, an adaptation or the rules version changed, or when a full week after the generation had less than 60 or more than 130 percent of its load. The week of the generation counts only when the generation is on its Monday.

#### The workout for a day

`POST /workouts/today` gives at most 3 workouts and the rule of each. It writes nothing. The rules, in their order:

| Rule        | Case                                                                                                  | Result                                              |
| ----------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| T0          | The day has its run, the race is at most 2 days away, or an adaptation closes the day                   | No workout                                          |
| T1          | No critical power                                                                                       | The easy and the recovery template                  |
| `race-week` | The race week, or fewer than 4 days to the race                                                         | 30 minutes easy                                     |
| T2          | The day after a hard or a long run, a form below -25, or an adaptation                                  | 30 minutes recovery, 40 minutes easy                |
| T3          | 2 hard runs in 7 days, a hard run within 2 days, a long run on the day before or after, a break, or no base    | No hard run                                         |
| T4          | Saturday or Sunday without a long run in this week, in the 6 days before and in the 4 days after        | The long run of the week, or the longest run + 2 km. From 13 days before the race on, at most 60 percent of the longest run |
| T5, T7      | Each other day                                                                                          | A hard template of the phase, after its last run    |
| T6          | Each other day                                                                                          | An easy run up to 75 minutes                        |
| T8, T9      | The load does not fit the week or the limit of one run, or a check of the next section fails            | A smaller workout, or none                          |

The date of the goal race gives the race week and the rest days before the race. The stored weeks of a plan can be absent or from another race date, so they do not decide this.

An empty list means that the day has its run, or that rest fits better.

#### Cases where the rules take the safe side

- The limit of one run also counts for a suggested long run. A runner with a low fitness then gets an easy run in its place.
- A runner with a fitness near 25 stays at `2 x 4 min threshold` for the whole plan, and VO2 repeats never fit.
- The longest easy run limits the load of a week. A runner with a high fitness and few run days then loses some fitness in the base phase.
- After a fast rise of load in a history of 70 days or more, the 4-week limit can leave no load for this week. The plan then has rest days, and the suggestion is empty.
- A runner with fewer than 2 full weeks of history starts at a low load, also when the runner is trained. An import of older runs solves it.

### Validation of each generated workout

The same checks run for a rule result and a language model result:

1. The workout decodes with the schema.
2. Each step above critical power is possible: its duration is at most `W' / (P - CP)`. Over the repeats, the balance of `W'` stays above zero.
3. The load of the workout fits the weekly limit.
4. The compiled run has a total time and a distance that fit the route, when the run has a route.

A generated workout that fails a check does not reach the runner.

A step without a power target counts at 70 percent of critical power, for the load and for the balance of `W'`. So a rest without a target gives back `W'`. `UNTARGETED_INTENSITY` in `packages/workouts/src/Intensity.ts` holds the number.

The server does not refuse a saved workout of the runner because of `W'`. The model can be wrong or old, and it is the workout of the runner. A client can show a warning.

Property tests make random workouts and check: compile and export keep the total time and the time per zone.

## Why

- Rules give the same result for the same input, and each rule has a test. This fits "show data, do not explain it".
- A catalogue as data in the repository needs no editor screen at the start, and git keeps its history.
- A language model that only picks from the catalogue cannot invent a step that the watch cannot run.

## What limits this choice

- Rules need training knowledge in code. The first plan builder is simple.
- No coach and no data of a group of runners confirmed the numbers of the rules.
- If a language model is added, Workers AI gives JSON with a schema on some models, without a guarantee (verified, <https://developers.cloudflare.com/workers-ai/features/json-mode/>). The validation above is the guard.
- Run data from the Strava API must never go to a language model (see 0008). Leveret has no Strava API connection, so this holds by design.

## Reversal

Easy for the generation method. Hard for the workout model: the watch, the review and the history use it. Give it a version.

## Spike

Write the planned workouts of the owner in the workout model by a script, outside the repository. Pass: each one fits the model without a lost step.

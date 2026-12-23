/**
 * The catalogue column of the workout builder: the saved workouts of the
 * runner above the templates, each as a card with its time, its W' check
 * and its strip.
 */
import type { Workout } from "@leveret/contract/Workout";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import { icon } from "@leveret/ui/components/icons";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import { shownName } from "@leveret/workouts/Name";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { numberText } from "../../format.ts";
import { miniStrip } from "../../miniStrip.ts";
import { OfflineBanner } from "../../OfflineBanner.ts";
import { ariaFlag, familyBadge, unreadableNotice } from "../../view.ts";
import {
  balanceShare,
  hasBalance,
  isTimed,
  lowestBalance,
  type Physiology,
  SAFETY_SHARE,
  workoutSeconds,
  workoutVerdict,
  timedWorkout,
  wPrimeTrace,
} from "../../workoutCatalogue.ts";
import { BuilderMessage, type CatalogueRow } from "./workoutCommands.ts";
import { TEMPLATE_WORKOUTS } from "./workoutEdit.ts";

/** The tone of the W' check of a workout. */
type WPrimeTone = "ok" | "tight" | "empty";

/** The W' check of a workout: the tone and the lowest share of W'. */
const wPrimeCheck = (
  base: Workout,
  physiology: Physiology,
): { readonly tone: WPrimeTone; readonly floor: number } => {
  const trace = wPrimeTrace(timedWorkout(base, physiology), physiology);
  const floor = balanceShare(lowestBalance(trace), physiology);
  const tone: WPrimeTone = !workoutVerdict(base, physiology).ok
    ? "empty"
    : floor < SAFETY_SHARE
      ? "tight"
      : "ok";
  return { tone, floor };
};

/** The state of the W' check for a screen reader. The tone of the number shows it on screen. */
const wPrimeWords = (base: Workout, tone: WPrimeTone): string => {
  switch (tone) {
    case "ok":
      return "";
    case "tight":
      return ", tight";
    case "empty":
      return base.family === "test" ? ", empty by design" : ", empty";
  }
};

/** The time of a workout in minutes, or an empty cell when a step has no time. */
const timeCell = <M>(h: Html.H<M>, base: Workout) =>
  isTimed(base)
    ? h.b(
        h.span.class("rr-visually-hidden").children(", time "),
        numberText(workoutSeconds(base) / 60),
        h.span.class("rr-visually-hidden").children(" min"),
      )
    : h.b;

/** The lowest share of W' of a workout. */
const floorCell = <M>(h: Html.H<M>, base: Workout, tone: WPrimeTone, floor: number) =>
  h.b
    .attr("data-tone", tone)
    .children(
      h.span.class("rr-visually-hidden").children(", W\u2032 low "),
      numberText(floor * 100),
      h.span.class("rr-visually-hidden").children(`%${wPrimeWords(base, tone)}`),
    );

/**
 * One catalogue card: the name, the family, the time, the lowest share of W'
 * and the strip. The numbers sit in the columns of the catalogue head.
 */
const catalogueCard = (
  h: Html.H<BuilderMessage>,
  row: CatalogueRow,
  base: Workout,
  chosen: boolean,
  physiology: Physiology,
  name: string,
) => {
  const check = hasBalance(timedWorkout(base, physiology)) ? wPrimeCheck(base, physiology) : null;
  return h.li.key(row.id).children(
    h.button
      .class("rr-prep-workout")
      .attrs({ type: "button", "aria-pressed": ariaFlag(chosen) })
      .on("click", BuilderMessage.ChoseWorkout({ row }))
      .children(
        h.span
          .class("rr-prep-workout-head")
          .children(
            h.span.class("rr-prep-workout-name").children(h.b(name), familyBadge(h, base.family)),
            timeCell(h, base),
            check === null ? h.b : floorCell(h, base, check.tone, check.floor),
          ),
        miniStrip(h, base, physiology.cpWatts),
      ),
  );
};

/** The rows that stand for the saved workouts while they load. */
const SKELETON_ROWS = [0, 1, 2];

/** The saved workouts: the cards, three skeletons, `None`, or the failed read with its retry. */
const savedGroup = (
  h: Html.H<BuilderMessage>,
  saved: SavedList,
  chosen: CatalogueRow,
  physiology: Physiology,
  unit: DistanceUnit,
): View.Content<BuilderMessage> => {
  if (saved._tag === "Failed") {
    return OfflineBanner(h, { key: "workouts", props: { loss: "list" } });
  }
  if (saved._tag === "Loading") {
    return h.ul
      .attrs({ "aria-busy": "true", "aria-label": "Saved" })
      .children(
        Arr.map(SKELETON_ROWS, (row) =>
          h.li
            .key(String(row))
            .class("rr-prep-workout", "rr-prep-workout-skeleton")
            .children(h.i.class("rr-skeleton"), h.i.class("rr-skeleton")),
        ),
      );
  }
  return saved.workouts.length === 0
    ? h.p.class("rr-prep-catalogue-none").children("None")
    : h.ul
        .attr("aria-label", "Saved")
        .children(
          Arr.map(saved.workouts, ({ autoName, id, workout }) =>
            catalogueCard(
              h,
              { kind: "saved", id },
              workout,
              chosen.kind === "saved" && chosen.id === id,
              physiology,
              shownName(workout, unit, autoName),
            ),
          ),
        );
};

/** The state of the list of saved workouts. */
export type SavedList =
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Failed" }
  | {
      readonly _tag: "Loaded";
      readonly workouts: ReadonlyArray<SavedWorkout>;
      readonly unreadableIds: ReadonlyArray<string> | undefined;
    };

/** The catalogue column: the button for a new workout, the column heads, the saved workouts and the templates. */
export const catalogueColumn = (
  h: Html.H<BuilderMessage>,
  saved: SavedList,
  chosen: CatalogueRow,
  physiology: Physiology,
  unit: DistanceUnit,
): View.Content<BuilderMessage> =>
  h.div.class("rr-prep-catalogue").children(
    h.button
      .class("rr-button", "rr-prep-new-workout")
      .attr("type", "button")
      .on("click", BuilderMessage.ChoseWorkout({ row: { kind: "new", id: "" } }))
      .children(icon(h, "plus", 14), "New workout"),
    h.div
      .class("rr-prep-workout-head", "rr-prep-workout-cols")
      .attr("aria-hidden", "true")
      .children(h.span("Workout"), h.span("Time min"), h.span("W\u2032 low %")),
    h.h2.class("rr-prep-catalogue-head").children("Saved"),
    saved._tag === "Loaded" ? unreadableNotice(h, "workout", saved.unreadableIds) : null,
    savedGroup(h, saved, chosen, physiology, unit),
    h.h2.class("rr-prep-catalogue-head").children("Templates"),
    h.ul
      .attr("aria-label", "Templates")
      .children(
        Arr.map(TEMPLATE_WORKOUTS, ({ id, workout }) =>
          catalogueCard(
            h,
            { kind: "template", id },
            workout,
            chosen.kind === "template" && chosen.id === id,
            physiology,
            shownName(workout, unit),
          ),
        ),
      ),
  );

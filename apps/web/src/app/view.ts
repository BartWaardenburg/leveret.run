/**
 * Plain view functions that the pages share: the page head, the card heads,
 * data table cells, the family badge, and the states of a page without data.
 * The classes come from `reedRhythmStyle` in `@leveret/ui/styles`.
 */
import type { WorkoutFamily } from "@leveret/contract/Workout";
import { colorValue, runFamilyColors } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { AsyncResult } from "effect/reactivity";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { isOld } from "./leveret.ts";
import { OfflineBanner } from "./OfflineBanner.ts";
import { AppRoute } from "./routes.ts";
import { FAMILY_NAMES } from "./runStats.ts";

/** A heading element of a view. */
type Heading<M, Tag extends "h1" | "h2"> = Html.Element<
  M,
  never,
  Html.Events,
  HTMLHeadingElement,
  Tag
>;

/** A paragraph element of a view. */
type Paragraph<M> = Html.Element<M, never, Html.Events, HTMLParagraphElement, "p">;

/** A table cell element of a view. */
type Cell<M, Tag extends "td" | "th"> = Html.Element<
  M,
  never,
  Html.Events,
  HTMLTableCellElement,
  Tag
>;

/** A span element of a view. */
type Span<M> = Html.Element<M, never, Html.Events, HTMLSpanElement, "span">;

/** The badge of a run family: the name on the solid family colour. */
export const familyBadge = <M>(h: Html.H<M>, family: WorkoutFamily): Span<M> =>
  h.span
    .class("rr-badge")
    .attr("data-family", family)
    .style({
      background: colorValue(runFamilyColors[family].field),
      color: colorValue(runFamilyColors[family].text),
    })
    .children(FAMILY_NAMES[family]);

/** The badge of a race, in ink beside the badge of the family. */
export const raceBadge = <M>(h: Html.H<M>): Span<M> =>
  h.span
    .class("rr-badge")
    .attr("data-race", "true")
    .style({ background: colorValue("ink"), color: colorValue("paper") })
    .children("Race");

/** A boolean as the value of an ARIA state such as `aria-pressed`. */
export const ariaFlag = (on: boolean): "true" | "false" => (on ? "true" : "false");

/** The heading of a page: the name in Source Serif 4. */
export const pageHeading = <M>(h: Html.H<M>, title: string): Heading<M, "h1"> =>
  h.h1.class("rr-page-title").children(title);

/** The heading of a card: a quiet Figtree title. */
export const cardHeading = <M>(h: Html.H<M>, title: string): Heading<M, "h2"> =>
  h.h2.class("rr-card-title").children(title);

/** The text of a value, and if the value is an estimate or a sum with an estimate. */
export interface ValueText {
  readonly text: string;
  readonly estimated: boolean;
}

/** A value that can be an estimate: `~` before it, and "estimated" for assistive technology. */
export const valueText = <M>(
  h: Html.H<M>,
  { text, estimated }: ValueText,
): ReadonlyArray<string | Span<M>> =>
  estimated ? [h.span.class("rr-visually-hidden").children("estimated "), `~${text}`] : [text];

/** A column head of a data table. A numeric column aligns to the right. */
export const headCell = <M>(h: Html.H<M>, label: string, numeric: boolean): Cell<M, "th"> =>
  h.th
    .key(label)
    .attr("scope", "col")
    .class(numeric && "rr-num")
    .children(label);

/** The first cell of a table row: the head that names the row for a screen reader. */
export const rowHead = <M>(h: Html.H<M>): Cell<M, "th"> => h.th.attr("scope", "row");

/** A numeric cell of a data table, aligned to the right. */
export const numberCell = <M>(
  h: Html.H<M>,
  value: string | ValueText,
  strong = false,
): Cell<M, "td"> =>
  h.td
    .class("rr-num", strong && "rr-strong")
    .children(typeof value === "string" ? value : valueText(h, value));

/**
 * The state of a page when the browser has no session: a neutral banner of
 * the Paper state design with the sign-in link as its button.
 */
export const signInPrompt = <M>(h: Html.H<M>): Paragraph<M> =>
  h.p
    .attr("data-state", "signed-out")
    .class("rr-banner")
    .children(h.b("Signed out. "), h.a.attr("href", AppRoute.SignIn.href()).children("Sign in"));

/**
 * The state of a page when the API does not answer: the offline banner of
 * the Paper state design, with a button that reads the data again. A component
 * that can show two of them gives each its own `key`.
 */
export const apiAlert = <M>(h: Html.H<M>, key = "offline"): View.Content<M> =>
  OfflineBanner(h, { key, props: { loss: "missing" } });

/**
 * The mark of old values: the banner with a button that reads the data again.
 * A component that can show two of them gives each its own `key`.
 */
export const notRefreshed = <M>(h: Html.H<M>, key = "not-refreshed"): View.Content<M> =>
  OfflineBanner(h, { key, props: { loss: "old" } });

/**
 * The mark of a page or a card that shows old values, because the last read
 * of one of its queries failed. `null` while each value is of the last read.
 */
export const oldBanner = <M>(
  h: Html.H<M>,
  results: ReadonlyArray<AsyncResult.AsyncResult<unknown, unknown>>,
  key?: string,
): View.Content<M> | null => (Arr.some(results, isOld) ? notRefreshed(h, key) : null);

/** The names of one item and of more items that a page can miss. */
const ITEM_NAMES = {
  run: ["run", "runs"],
  plannedRun: ["planned run", "planned runs"],
  route: ["route", "routes"],
  stretch: ["stretch", "stretches"],
  attempt: ["stretch with a missing attempt", "stretches with a missing attempt"],
  shoe: ["shoe", "shoes"],
  workout: ["workout", "workouts"],
  time: ["time", "times"],
  criticalPower: ["critical power", "critical powers"],
  setting: ["critical power setting", "critical power settings"],
} as const;

/**
 * The number of stored items that the server could not read, for example
 * `1 run cannot be read`. `null` when it could read each one.
 */
export const unreadableNotice = <M>(
  h: Html.H<M>,
  item: keyof typeof ITEM_NAMES,
  ids: ReadonlyArray<string> | undefined,
): Paragraph<M> | null => {
  const count = ids?.length ?? 0;
  const [one, more] = ITEM_NAMES[item];
  return count === 0
    ? null
    : h.p
        .key(`unreadable-${item}`)
        .class("rr-unreadable")
        .children(`${count} ${count === 1 ? one : more} cannot be read`);
};

/** The state of a page while its data loads. */
export const loading = <M>(h: Html.H<M>): Paragraph<M> =>
  h.p.attr("aria-busy", "true").class("rr-muted").children("Loading");

/** The state of a page whose protected read failed: signed out, or the API is down. */
export const readFailure = <M>(
  h: Html.H<M>,
  error: Option.Option<{ readonly _tag: string }>,
  key?: string,
): View.Content<M> =>
  Option.exists(error, (value) => value._tag === "@leveret/web/SignedOut")
    ? signInPrompt(h)
    : apiAlert(h, key);

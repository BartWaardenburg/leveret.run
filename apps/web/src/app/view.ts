/**
 * Plain view functions that the pages share: the page head, the card heads,
 * data table cells, the family badge, and the states of a page without data.
 * The classes come from `reedRhythmStyle` in `@leveret/ui/styles`.
 */
import type { WorkoutFamily } from "@leveret/contract/Workout";
import { colorValue, runFamilyColors } from "@leveret/tokens/tokens";
import * as Option from "effect/Option";
import type { Html } from "effect/ui/html";
import { AppRoute } from "./routes.ts";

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

/** The plain name of each run family (DESIGN.md). */
const FAMILY_NAMES: Readonly<Record<WorkoutFamily, string>> = {
  easy: "Easy",
  reps: "Reps",
  long: "Long",
  steady_hard: "Steady hard",
  test: "Test",
};

/** The share of the family colour at the top of the header card of a run. */
const FIELD_TINT = "9%";

/** A faint heather glow in the top right corner of the header card. */
const HEATHER_GLOW =
  "radial-gradient(120% 90% at 100% 0%, rgba(201, 169, 192, 0.12), transparent 55%)";

/**
 * The background of the header card of a run: white, with a wash of the
 * family colour that fades out from the top and a faint heather glow in the
 * corner, so ink text reads on all of it. A run without a family gets an
 * olive wash.
 */
export const familyFieldBackground = (family: WorkoutFamily | undefined): string => {
  const tint = colorValue(family === undefined ? "olive" : runFamilyColors[family].field);
  return `${HEATHER_GLOW}, linear-gradient(180deg, color-mix(in srgb, ${tint} ${FIELD_TINT}, transparent), transparent 62%), ${colorValue("surface")}`;
};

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

/** The heading of a page: the name in Source Serif 4. */
export const pageHeading = <M>(h: Html.H<M>, title: string): Heading<M, "h1"> =>
  h.h1.class("rr-page-title").children(title);

/** The heading of a card: a quiet Figtree title. */
export const cardHeading = <M>(h: Html.H<M>, title: string): Heading<M, "h2"> =>
  h.h2.class("rr-card-title").children(title);

/** A column head of a data table. A numeric column aligns to the right. */
export const headCell = <M>(h: Html.H<M>, label: string, numeric: boolean): Cell<M, "th"> =>
  h.th
    .key(label)
    .attr("scope", "col")
    .class(numeric && "rr-num")
    .children(label);

/** A numeric cell of a data table, aligned to the right. */
export const numberCell = <M>(h: Html.H<M>, text: string, strong = false): Cell<M, "td"> =>
  h.td.class("rr-num", strong && "rr-strong").children(text);

/** The state of a page when the browser has no session. */
export const signInPrompt = <M>(h: Html.H<M>): Paragraph<M> =>
  h.p
    .attr("data-state", "signed-out")
    .class("rr-muted")
    .children(
      "Signed out. ",
      h.a.attr("href", AppRoute.SignIn.href()).style({ fontWeight: "500" }).children("Sign in"),
    );

/** The state of a page when the API does not answer. */
export const apiAlert = <M>(h: Html.H<M>): Paragraph<M> =>
  h.p.attr("role", "alert").class("rr-alert").children("The API does not answer.");

/** The state of a page while its data loads. */
export const loading = <M>(h: Html.H<M>): Paragraph<M> =>
  h.p.attr("aria-busy", "true").class("rr-muted").children("Loading");

/** The state of a page whose protected read failed: signed out, or the API is down. */
export const readFailure = <M>(
  h: Html.H<M>,
  error: Option.Option<{ readonly _tag: string }>,
): Paragraph<M> =>
  Option.exists(error, (value) => value._tag === "@leveret/web/SignedOut")
    ? signInPrompt(h)
    : apiAlert(h);

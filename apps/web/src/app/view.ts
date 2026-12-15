/**
 * Plain view functions and styles that the pages share: the page heading,
 * data tables, the sign-in link and the alert of an API failure.
 */
import { colorValue, fontStack, numericFeature, spacing, typeScale } from "@leveret/tokens/tokens";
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

/** The heading of a page: the name in Source Serif 4. */
export const pageHeading = <M>(h: Html.H<M>, title: string): Heading<M, "h1"> =>
  h.h1
    .style({
      fontFamily: fontStack("serif"),
      fontSize: `${typeScale.xxl}px`,
      fontWeight: "600",
      margin: `0 0 ${spacing.lg}px`,
    })
    .children(title);

/** The heading of a section of a page. */
export const sectionHeading = <M>(h: Html.H<M>, title: string): Heading<M, "h2"> =>
  h.h2
    .style({
      fontFamily: fontStack("serif"),
      fontSize: `${typeScale.lg}px`,
      fontWeight: "600",
      margin: `${spacing.xl}px 0 ${spacing.sm}px`,
    })
    .children(title);

/** A table of numbers with tabular figures and line-coloured rules. */
export const tableStyle = {
  borderCollapse: "collapse",
  width: "100%",
  fontVariantNumeric: numericFeature,
  fontSize: `${typeScale.sm}px`,
};

/** A column head of a data table. */
export const headCellStyle = {
  textAlign: "left",
  color: colorValue("muted"),
  fontWeight: "500",
  padding: `${spacing.xs}px ${spacing.sm}px`,
  borderBottom: `1px solid ${colorValue("line")}`,
  whiteSpace: "nowrap",
};

/** A cell of a data table. */
export const cellStyle = {
  padding: `${spacing.xs}px ${spacing.sm}px`,
  borderBottom: `1px solid ${colorValue("line")}`,
  verticalAlign: "middle",
};

/** A numeric cell of a data table, aligned to the right. */
export const numberCellStyle = { ...cellStyle, textAlign: "right" };

/** A link in the olive of the palette. */
export const linkStyle = { color: colorValue("deepOlive"), fontWeight: "600" };

/** A row of metric readouts. */
export const metricRowStyle = {
  display: "flex",
  flexWrap: "wrap",
  gap: `${spacing.lg}px ${spacing.xl}px`,
  margin: `0 0 ${spacing.lg}px`,
};

/** A button of the palette: paper text on olive. */
export const buttonStyle = {
  fontFamily: fontStack("sans"),
  fontSize: `${typeScale.md}px`,
  fontWeight: "600",
  color: colorValue("paper"),
  background: colorValue("olive"),
  border: "none",
  borderRadius: "8px",
  padding: `${spacing.sm}px ${spacing.md}px`,
  cursor: "pointer",
};

/** The state of a page when the browser has no session. */
export const signInPrompt = <M>(h: Html.H<M>): Paragraph<M> =>
  h.p
    .attr("data-state", "signed-out")
    .children(
      "Signed out. ",
      h.a.attr("href", AppRoute.SignIn.href()).style(linkStyle).children("Sign in"),
    );

/** The state of a page when the API does not answer. */
export const apiAlert = <M>(h: Html.H<M>): Paragraph<M> =>
  h.p
    .attr("role", "alert")
    .style({ color: colorValue("deepHeather") })
    .children("The API does not answer.");

/** The state of a page while its data loads. */
export const loading = <M>(h: Html.H<M>): Paragraph<M> =>
  h.p
    .attr("aria-busy", "true")
    .style({ color: colorValue("muted") })
    .children("Loading");

/** The state of a page whose protected read failed: signed out, or the API is down. */
export const readFailure = <M>(
  h: Html.H<M>,
  error: Option.Option<{ readonly _tag: string }>,
): Paragraph<M> =>
  Option.exists(error, (value) => value._tag === "@leveret/web/SignedOut")
    ? signInPrompt(h)
    : apiAlert(h);

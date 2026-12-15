import { colorValue, fontStack, palette, radii, spacing, typeScale } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { Html } from "effect/ui/html";

/** One link of the sidebar. */
const NavLink = Schema.Struct({ href: Schema.String, label: Schema.String });

/** The props of the shell: the sidebar links and the path of the current page. */
const AppShellProps = Schema.Struct({
  links: Schema.Array(NavLink),
  current: Schema.String,
});

/**
 * The small cut of the Leveret mark from `design/logo-final/leveret-mark-small.svg`.
 * The sidebar shows it at 32 px, below the 40 px limit of the full mark.
 */
const LeveretMark = <M>(h: Html.H<M>) =>
  h.svg
    .attrs({
      viewBox: "0 0 32 32",
      width: "32",
      height: "32",
      fill: "none",
      "aria-hidden": "true",
    })
    .children(
      h.path.attrs({
        d: "M24.11 25.87A8.11 8.11 0 0 0 7.89 25.87",
        stroke: palette.deepOlive,
        "stroke-width": "4.48",
      }),
      h.path.attrs({
        d: "M28.98 25.87A12.98 12.98 0 0 0 24.34 15.93",
        stroke: "#6E7A4C",
        "stroke-width": "3.67",
      }),
      h.path.attrs({
        d: "M24.34 15.93L14.86 7.97",
        stroke: "#6E7A4C",
        "stroke-width": "3.67",
        "stroke-linecap": "round",
      }),
    );

/**
 * The frame of each web page: the sidebar with the mark, the navigation and
 * the account actions on sand, and the page content on paper (DESIGN.md: the
 * web navigation is a sidebar).
 */
export const AppShell = Html.component({
  name: "AppShell",
  props: AppShellProps,
  model: Schema.Null,
  message: Schema.Never,
  slots: ["content", "actions"],
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.div
      .style({
        display: "grid",
        gridTemplateColumns: "15rem 1fr",
        minHeight: "100vh",
        fontFamily: fontStack("sans"),
        color: colorValue("ink"),
        background: colorValue("paper"),
      })
      .children(
        h.aside
          .style({
            background: colorValue("sand"),
            borderRight: `1px solid ${colorValue("line")}`,
            padding: `${spacing.lg}px ${spacing.md}px`,
          })
          .children(
            h.a
              .attr("href", "/")
              .style({
                display: "flex",
                alignItems: "center",
                gap: `${spacing.sm}px`,
                color: colorValue("ink"),
                textDecoration: "none",
                fontFamily: fontStack("serif"),
                fontSize: `${typeScale.lg}px`,
                marginBottom: `${spacing.lg}px`,
              })
              .children(LeveretMark(h), "Leveret"),
            h.nav.attr("aria-label", "Main").children(
              h.ul.style({ listStyle: "none", margin: "0", padding: "0" }).children(
                Arr.map(h.props.links, (link) => {
                  const active = link.href === h.props.current;
                  return h.li.key(link.href).children(
                    h.a
                      .attrs({
                        href: link.href,
                        "aria-current": active ? "page" : undefined,
                      })
                      .style({
                        display: "block",
                        padding: `${spacing.xs}px ${spacing.sm}px`,
                        borderRadius: `${radii.sm}px`,
                        color: colorValue(active ? "deepOlive" : "ink"),
                        background: active ? colorValue("paper") : "transparent",
                        fontWeight: active ? "600" : "400",
                        textDecoration: "none",
                      })
                      .children(link.label),
                  );
                }),
              ),
            ),
            h.div.style({ marginTop: `${spacing.lg}px` }).children(h.slots.actions),
          ),
        h.main.style({ padding: `${spacing.lg}px ${spacing.xl}px` }).children(h.slots.content),
      ),
});

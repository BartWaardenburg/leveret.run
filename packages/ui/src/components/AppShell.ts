import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { Html } from "effect/ui/html";
import { icon, IconName } from "./icons.ts";
import { leveretMark } from "./LeveretMark.ts";

/** One link of the sidebar, with an optional icon before its name. */
const NavLink = Schema.Struct({
  href: Schema.String,
  label: Schema.String,
  icon: Schema.optional(IconName),
});

/** The props of the shell: the sidebar links and the path of the current page. */
const AppShellProps = Schema.Struct({
  links: Schema.Array(NavLink),
  current: Schema.String,
});

/**
 * The size of the mark in the sidebar, in pixels. Below 40 px the mark is
 * the small cut, which sits quietly next to the wordmark.
 */
const MARK_SIZE = 28;

/** The size of a navigation icon, in pixels. */
const NAV_ICON_SIZE = 17;

/**
 * The frame of each web page: a light sidebar on the canvas with the hare
 * mark, the Source Serif 4 wordmark, the navigation and the account actions,
 * and the page content (DESIGN.md: the web navigation is a sidebar). The
 * current link has a soft olive tint and a thin olive bar on its left. On a
 * narrow screen the sidebar becomes a bar above the page. The classes come
 * from `reedRhythmStyle` in `../styles.ts`.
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
    h.div.class("rr-shell").children(
      h.aside.class("rr-rail").children(
        h.a
          .class("rr-brand")
          .attr("href", "/")
          .children(leveretMark(h, MARK_SIZE), h.span("Leveret")),
        h.nav
          .class("rr-nav")
          .attr("aria-label", "Main")
          .children(
            h.ul(
              Arr.map(h.props.links, (link) =>
                h.li.key(link.href).children(
                  h.a
                    .attrs({
                      href: link.href,
                      "aria-current": link.href === h.props.current ? "page" : undefined,
                    })
                    .children(
                      link.icon === undefined ? null : icon(h, link.icon, NAV_ICON_SIZE),
                      h.span(link.label),
                    ),
                ),
              ),
            ),
          ),
        h.div.class("rr-rail-foot").children(h.slots.actions),
      ),
      h.main.class("rr-main").children(h.slots.content),
    ),
});

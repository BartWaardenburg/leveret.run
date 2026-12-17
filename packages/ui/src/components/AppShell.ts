import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { Html } from "effect/ui/html";
import { RailIconName, railIcon } from "./icons.ts";
import { leveretMark } from "./LeveretMark.ts";

/** One link of the icon rail: the glyph and the name that its tooltip shows. */
const NavLink = Schema.Struct({
  href: Schema.String,
  label: Schema.String,
  icon: RailIconName,
});

/**
 * The props of the shell: the rail links at the top, the rail links at the
 * foot, and the path of the current page.
 */
const AppShellProps = Schema.Struct({
  links: Schema.Array(NavLink),
  footLinks: Schema.Array(NavLink),
  current: Schema.String,
});

/**
 * The size of the mark at the top of the rail, in pixels. Below 40 px the
 * mark is the small cut (DESIGN.md: use the small cuts below 40 px).
 */
const MARK_SIZE = 24;

/** One link of the rail: the glyph, and the name in a tooltip and as the accessible name. */
const railLink = <M>(h: Html.H<M>, link: typeof NavLink.Type, current: string) =>
  h.li.key(link.href).children(
    h.a
      .attrs({
        href: link.href,
        "aria-current": link.href === current ? "page" : undefined,
      })
      .children(railIcon(h, link.icon), h.span.class("rr-rail-tip").children(link.label)),
  );

/**
 * The frame of each web page: a 56 px white icon rail on the left with the
 * hare mark at the top, the navigation, and the foot links and account
 * actions at the foot, and the page with an optional telemetry ribbon above
 * it. Each rail link shows its name in a tooltip on hover and on keyboard
 * focus, and the name stays the accessible name of the link. The current
 * link sits in the rail-active well with an ink glyph. On a narrow screen
 * the rail becomes a bar above the page. The classes come from
 * `reedRhythmStyle` in `../styles.ts`.
 */
export const AppShell = Html.component({
  name: "AppShell",
  props: AppShellProps,
  model: Schema.Null,
  message: Schema.Never,
  slots: ["content", "actions", "ribbon"],
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.div.class("rr-shell").children(
      h.aside.class("rr-rail").children(
        h.a
          .class("rr-brand")
          .attr("href", "/")
          .children(leveretMark(h, MARK_SIZE), h.span.class("rr-rail-tip").children("Leveret")),
        h.nav
          .class("rr-nav")
          .attr("aria-label", "Main")
          .children(h.ul(Arr.map(h.props.links, (link) => railLink(h, link, h.props.current)))),
        h.div.class("rr-rail-foot").children(
          h.nav
            .class("rr-nav")
            .attr("aria-label", "Device and settings")
            .children(
              h.ul(Arr.map(h.props.footLinks, (link) => railLink(h, link, h.props.current))),
            ),
          h.slots.actions,
        ),
      ),
      h.main.class("rr-main").children(h.slots.ribbon, h.slots.content),
    ),
});

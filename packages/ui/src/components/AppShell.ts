import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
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

/** The page beside the rail. */
const CONTENT_REF = Html.ref("AppShellContent", "main");

/** The id of the page beside the rail, so the skip link works before the page has its scripts. */
const CONTENT_ID = "content";

/** The button that opens the menu on a narrow screen. */
const MENU_BUTTON = Html.ref("AppShellMenuButton", "button");

/** The id of the menu that the button controls. */
const MENU_ID = "rail-menu";

const ShellMessage = UiSchema.TaggedEnum({
  SkippedRail: {},
  ToggledMenu: {},
  ClosedMenu: {},
  PressedEscape: {},
});

type ShellMessage = typeof ShellMessage.Type;

/** The three lines of the menu button. */
const menuGlyph = (h: Html.H<ShellMessage>) =>
  h.svg
    .attrs({
      viewBox: "0 0 22 22",
      width: "22",
      height: "22",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.6",
      "stroke-linecap": "round",
      "aria-hidden": "true",
    })
    .children(h.path.attr("d", "M4 7h14M4 11h14M4 15h14"));

/** One link of the rail: the glyph, and the name in a tooltip and as the accessible name. */
const railLink = (h: Html.H<ShellMessage>, link: typeof NavLink.Type, current: string) =>
  h.li.key(link.href).children(
    h.a
      .on("click", ShellMessage.ClosedMenu())
      .attrs({
        href: link.href,
        "aria-current": link.href === current ? "page" : undefined,
      })
      .children(railIcon(h, link.icon), h.span.class("rr-rail-tip").children(link.label)),
  );

/**
 * The frame of each web page: a 56 px white icon rail on the left with the
 * hare mark at the top, the navigation, and the foot links and account
 * actions at the foot, and the page with its workspace header above it. The
 * first link of the page skips the rail. Each rail link shows its name in a
 * tooltip on hover and on keyboard focus, and the name stays the accessible
 * name of the link. The current link sits in the rail-active well with an ink
 * glyph. On a narrow screen the rail becomes a bar that also holds the
 * header, and a button opens the links as a menu below it. The classes come
 * from `reedRhythmStyle` in `../styles.ts`.
 */
export const AppShell = Html.component({
  name: "AppShell",
  props: AppShellProps,
  /** Tells if the menu of a narrow screen is open. */
  model: Schema.Struct({ menu: Schema.Boolean }),
  message: ShellMessage,
  slots: ["content", "actions", "header"],
  restore: () => ({ menu: false }),
}).make({
  init: () => ({ menu: false }),
  update: {
    SkippedRail: ($) => $.evolve({}).run(HtmlCommand.focus(CONTENT_REF, () => Component.noop)),
    ToggledMenu: ($) => $.evolve({ menu: (open) => !open }),
    ClosedMenu: ($) => $.evolve({ menu: false }),
    PressedEscape: ($) =>
      $.evolve({ menu: false }).run(HtmlCommand.focus(MENU_BUTTON, () => Component.noop)),
  },
  subscriptions: ({ model }) => [
    model.menu &&
      HtmlSubscription.shortcuts([{ key: "Escape", message: ShellMessage.PressedEscape() }]),
  ],
  view: (h, { menu }) =>
    h.div.class("rr-shell").children(
      h.a
        .class("rr-skip")
        .attr("href", `#${CONTENT_ID}`)
        .on("click", ShellMessage.SkippedRail(), { preventDefault: true })
        .children("Skip to content"),
      h.aside.class("rr-rail").children(
        h.a
          .class("rr-brand")
          .attr("href", "/")
          .on("click", ShellMessage.ClosedMenu())
          .children(leveretMark(h, MARK_SIZE), h.span.class("rr-rail-tip").children("Leveret")),
        h.button
          .ref(MENU_BUTTON)
          .class("rr-rail-toggle")
          .attrs({
            type: "button",
            "aria-label": "Menu",
            "aria-expanded": menu ? "true" : "false",
            "aria-controls": MENU_ID,
          })
          .on("click", ShellMessage.ToggledMenu())
          .children(menuGlyph(h)),
        h.div
          .class("rr-rail-menu")
          .attrs({ id: MENU_ID, "data-open": menu ? "true" : undefined })
          .children(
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
        // A press outside the open menu closes it.
        h.div.class("rr-rail-scrim").on("click", ShellMessage.ClosedMenu()),
      ),
      h.main
        .ref(CONTENT_REF)
        .class("rr-main")
        .attrs({ id: CONTENT_ID, tabindex: "-1" })
        // The open menu covers the page, so it closes when the focus goes there.
        .on("focusin", ShellMessage.ClosedMenu())
        .children(h.slots.header, h.slots.content),
    ),
});

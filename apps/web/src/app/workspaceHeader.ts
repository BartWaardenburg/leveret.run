/**
 * The workspace header above each page, as in the Paper design: the place of
 * the page on the left, and its readouts on the right. A readout without a
 * value does not show. The state of the sync shows only while a write is on
 * its way or while something is wrong.
 */
import * as Arr from "effect/Array";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import type { Html } from "effect/ui/html";
import { MISSING } from "./format.ts";
import { FOOT_LINKS, NAV_LINKS, currentLink, pageTitle } from "./navigation.ts";
import type { AppRoute } from "./routes.ts";
import { type ValueText, valueText } from "./view.ts";

/** The place of a page: its section, the link to the section from another page, and the name of that page. */
export const HeaderPlace = Schema.Struct({
  section: Schema.String,
  href: Schema.NullOr(Schema.String),
  page: Schema.NullOr(Schema.String),
});

export type HeaderPlace = typeof HeaderPlace.Type;

/** The place of a route. The first page of a section has no link and no name of its own. */
export const placeOf = (route: AppRoute): HeaderPlace => {
  const title = pageTitle(route);
  const section = Arr.findFirst(
    [...NAV_LINKS, ...FOOT_LINKS],
    ({ href }) => href === currentLink(route),
  );
  return section._tag === "None" || section.value.label === title
    ? { section: title, href: null, page: null }
    : { section: section.value.label, href: section.value.href, page: title };
};

/** One readout: a quiet label and its value in ink. The value `-` stands for no value. */
export interface HeaderReadout {
  readonly key: string;
  readonly label: string;
  readonly value: string | ValueText;
  /** The change of the value, such as `+4 W`. */
  readonly change?: string | null;
}

/** A state of the sync that the runner must see. */
export type HeaderSync = "Saving" | "Offline" | "Not saved";

/** `Offline` for a read that failed, or `null`. */
export const readSync = (result: AsyncResult.AsyncResult<unknown, unknown>): HeaderSync | null =>
  AsyncResult.isFailure(result) ? "Offline" : null;

interface WorkspaceHeader {
  /** The name of the header for assistive technology. */
  readonly label: string;
  readonly place: HeaderPlace;
  /** The subject of the page after its name, such as the goal race. It shortens when the space is small. */
  readonly detail?: string | null;
  /** A short quiet note at the end of the place, such as a date. It never shortens. */
  readonly note?: string | null;
  readonly readouts: ReadonlyArray<HeaderReadout>;
  readonly sync?: HeaderSync | null;
}

/** The section, and the page in it. */
const placeView = <M>(h: Html.H<M>, { section, href, page }: HeaderPlace) => {
  const name = href === null ? section : h.a.attr("href", href).children(section);
  return page === null
    ? h.p.class("rr-workspace-section").children(name)
    : h.nav
        .attr("aria-label", "Breadcrumb")
        .children(
          h.ol(
            h.li.class("rr-workspace-section").children(name),
            h.li.class("rr-workspace-page").attr("aria-current", "page").children(page),
          ),
        );
};

const readoutView = <M>(h: Html.H<M>, { key, label, value, change }: HeaderReadout) =>
  h.div
    .key(key)
    .attr("data-cell", key)
    .children(
      h.dt(label),
      h.dd(
        typeof value === "string" ? value : valueText(h, value),
        change === undefined || change === null ? null : ` ${change}`,
      ),
    );

/** The header. The first readouts are the most important, because a narrow screen shows only those that fit. */
export const workspaceHeader = <M>(
  h: Html.H<M>,
  { label, place, detail, note, readouts, sync }: WorkspaceHeader,
): Html.Element<M, never, Html.Events, HTMLDivElement, "div"> => {
  const shown = Arr.filter(
    readouts,
    ({ value }) => (typeof value === "string" ? value : value.text) !== MISSING,
  );
  return h.div
    .class("rr-workspace-header")
    .attrs({ role: "region", "aria-label": label })
    .children(
      h.div
        .class("rr-workspace-place")
        .children(
          placeView(h, place),
          detail === undefined || detail === null
            ? null
            : h.span.class("rr-workspace-detail").children(detail),
          note === undefined || note === null
            ? null
            : h.span.class("rr-workspace-note").children(note),
        ),
      shown.length === 0 ? null : h.dl(Arr.map(shown, (readout) => readoutView(h, readout))),
      sync === undefined || sync === null
        ? null
        : h.p.key("sync").class("rr-workspace-sync").attr("data-state", sync).children(sync),
    );
};

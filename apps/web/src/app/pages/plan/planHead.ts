/** The head of the plan page and of the race page: the title, the state of the write, and the links between both. */
import { icon } from "@leveret/ui/components/icons";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { AppRoute } from "../../routes.ts";
import { ariaFlag, pageHeading } from "../../view.ts";
import { PlanMessage, type PlanModel } from "./planEditorState.ts";

/** The page that shows the plan editor. */
export const PlanSection = Schema.Literals(["plan", "race"]);

export type PlanSection = typeof PlanSection.Type;

/** The title, the link text and the address of each page. */
const SECTIONS: Readonly<
  Record<PlanSection, { readonly title: string; readonly link: string; readonly href: string }>
> = {
  plan: { title: "Training plan", link: "Plan", href: AppRoute.Plan.href() },
  race: { title: "Race", link: "Race", href: AppRoute.Race.href() },
};

/** The links between the plan page and the race page. */
const sectionNav = <M>(h: Html.H<M>, current: PlanSection) =>
  h.nav
    .class("rr-tabs", "rr-plan-nav")
    .attr("aria-label", "Plan pages")
    .children(
      Arr.map(PlanSection.literals, (section) =>
        h.a
          .key(section)
          .class("rr-tab")
          .attrs({
            href: SECTIONS[section].href,
            "aria-current": section === current ? "page" : undefined,
          })
          .children(SECTIONS[section].link),
      ),
    );

/** The head of a page whose plan did not load yet. */
export const emptyPlanHead = <M>(h: Html.H<M>, section: PlanSection): View.Content<M> =>
  h.div
    .class("rr-page-head", "rr-plan-head")
    .children(pageHeading(h, SECTIONS[section].title), sectionNav(h, section));

/** The write status in the page head: stored, on its way, or a failure with its choices. */
const writeStatus = (h: Html.H<PlanMessage>, { write, form }: PlanModel, hasPlan: boolean) => {
  if (write._tag === "Failed" && form === null) {
    const action = (text: string, message: PlanMessage) =>
      h.button
        .key(text)
        .attr("type", "button")
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .on("click", message)
        .children(text);
    return h.div
      .class("rr-plan-status")
      .attr("data-save", "failed")
      .children(
        h.p.attr("role", "alert").class("rr-alert").children(`Plan not saved. ${write.reason}`),
        action("Retry", PlanMessage.Retried()),
        action("Discard", PlanMessage.Discarded()),
      );
  }
  const isSending = write._tag === "Sending";
  const isStored = write._tag === "Idle" && hasPlan;
  return h.div
    .class("rr-plan-status")
    .attr("data-save", isSending ? "saving" : isStored ? "saved" : "none")
    .children(
      h.p
        .attrs({ role: "status", "aria-busy": ariaFlag(isSending) })
        .class("rr-status")
        .children(
          isStored ? icon(h, "check", 14) : null,
          isSending ? "Saving" : isStored ? "Saved" : "",
        ),
    );
};

/** The head of a page with a loaded plan. */
export const planHead = (
  h: Html.H<PlanMessage>,
  section: PlanSection,
  model: PlanModel,
  hasPlan: boolean,
): View.Content<PlanMessage> =>
  h.div
    .class("rr-page-head", "rr-plan-head")
    .children(
      pageHeading(h, SECTIONS[section].title),
      writeStatus(h, model, hasPlan),
      sectionNav(h, section),
    );

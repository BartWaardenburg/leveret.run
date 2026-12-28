/**
 * The alert of a form and the error of a field, as the Paper board "Alert
 * and form error" draws them. An alert says why an action failed and sits
 * above the button of that action. A field error sits below its field.
 */
import type { Html } from "effect/ui/html";

type Paragraph<M> = Html.Element<M, never, Html.Events, HTMLParagraphElement, "p">;

/** The error mark: a deep heather disc with an exclamation mark. */
const errorMark = <M>(h: Html.H<M>) =>
  h.svg.attrs({ viewBox: "0 0 18 18", "aria-hidden": "true" }).children(
    h.circle.attrs({ cx: "9", cy: "9", r: "9", fill: "var(--color-deep-heather)" }),
    h.path.attrs({
      d: "M9 4.6v5.2",
      stroke: "var(--color-paper)",
      "stroke-width": "1.8",
      "stroke-linecap": "round",
    }),
    h.circle.attrs({ cx: "9", cy: "13", r: "1.1", fill: "var(--color-paper)" }),
  );

/** The alert of a failed form action. */
export const formAlert = <M>(h: Html.H<M>, message: string): Paragraph<M> =>
  h.p
    .key("form-alert")
    .attr("role", "alert")
    .class("rr-form-alert")
    .children(errorMark(h), h.span(message));

/** The error of one field. The field names `id` in its `aria-describedby`. */
export const fieldError = <M>(h: Html.H<M>, id: string, message: string): Paragraph<M> =>
  h.p
    .key("field-error")
    .attrs({ id, role: "alert" })
    .class("rr-field-error")
    .children(errorMark(h), h.span(message));

/** The rules of the alert and of the field error. The onboarding card has the larger alert. */
export const alertStyle = `
.rr-form-alert { display: flex; align-items: flex-start; gap: 10px; margin: 0; padding: 11px 13px; border: 1px solid var(--color-deep-heather); border-radius: var(--radius-md); background: color-mix(in srgb, var(--color-heather) 22%, var(--color-surface)); color: var(--color-ink); font-size: 14px; font-weight: 600; line-height: 20px; text-align: left; }
.rr-form-alert svg { flex: none; width: 18px; height: 18px; margin-top: 1px; }
.rr-form-alert span { min-width: 0; overflow-wrap: anywhere; }
.rr-onb-card .rr-form-alert { padding: 13px 15px; border-radius: 12px; font-size: 15px; }
.rr-onb-card .rr-form-alert svg { width: 20px; height: 20px; margin-top: 0; }
.rr-field-error { display: flex; align-items: flex-start; gap: 6px; margin: 0; color: var(--color-deep-heather); font-size: 13px; font-weight: 500; line-height: 18px; text-align: left; }
.rr-field-error svg { flex: none; width: 14px; height: 14px; margin-top: 2px; }
`;

/** A segmented control: one choice of a few, as native radio buttons on one track. */
import * as Arr from "effect/Array";
import type { Html } from "effect/ui/html";

/** The arrow keys move the choice, because the segments are radio buttons of one name. */
export const segments = <M, A extends string>(
  h: Html.H<M>,
  {
    chosen,
    label,
    message,
    options,
  }: {
    readonly label: string;
    readonly options: ReadonlyArray<{ readonly value: A; readonly name: string }>;
    readonly chosen: A;
    readonly message: (value: A) => M;
  },
): Html.Element<M, never, Html.Events, HTMLDivElement, "div"> =>
  h.div
    .class("rr-segments")
    .attrs({ role: "radiogroup", "aria-label": label })
    .children(
      Arr.map(options, ({ name, value }) =>
        h.label
          .key(value)
          .class("rr-segment")
          .children(
            h.input
              .attrs({ type: "radio", name: label, value })
              .checked(value === chosen)
              .on("change", () => message(value)),
            h.span(name),
          ),
      ),
    );

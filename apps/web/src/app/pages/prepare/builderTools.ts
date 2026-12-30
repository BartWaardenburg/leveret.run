/** The tools over the map of the route builder, as Paper M1-03 draws them: the toolbar and the grade switch. */
import * as Arr from "effect/Array";
import { Html } from "effect/ui/html";
import { ariaFlag } from "../../view.ts";
import { BuilderMessage, type BuilderState } from "./builderState.ts";
import { GRADE_COLORS } from "./gradeBands.ts";

type Panel = Html.Element<BuilderMessage, never, Html.Events, HTMLDivElement, "div">;

/** The toolbar: the history, the shape of the route, and Clear. */
export const builderToolbar = (
  h: Html.H<BuilderMessage>,
  { draft, future, past }: BuilderState,
): Panel => {
  const button = (
    name: string,
    message: BuilderMessage,
    options: { readonly pressed?: boolean; readonly disabled?: boolean } = {},
  ) =>
    h.button
      .key(name)
      .attrs({
        type: "button",
        "aria-pressed": options.pressed === undefined ? undefined : ariaFlag(options.pressed),
      })
      .disabled(options.disabled ?? false)
      .on("click", message)
      .children(name);
  const divider = (key: string) => h.i.key(key).attr("aria-hidden", "true");
  return h.div
    .class("rr-builder-toolbar")
    .attrs({ role: "toolbar", "aria-label": "Map tools" })
    .children(
      button("Undo", BuilderMessage.Undid(), { disabled: past.length === 0 }),
      button("Redo", BuilderMessage.Redid(), { disabled: future.length === 0 }),
      divider("history"),
      button("Out and back", BuilderMessage.ToggledOutAndBack(), { pressed: draft.outAndBack }),
      button("Reverse", BuilderMessage.Reversed(), { disabled: draft.waypoints.length < 2 }),
      divider("shape"),
      button("Clear", BuilderMessage.Cleared(), { disabled: draft.waypoints.length === 0 }),
    );
};

/** The grade switch. With the switch on, it also shows the legend of the line. */
export const gradeSwitch = (
  h: Html.H<BuilderMessage>,
  { on, available }: { readonly on: boolean; readonly available: boolean },
): Panel =>
  h.div.class("rr-builder-grade").children(
    h.label(
      h.input
        .class("rr-builder-switch")
        .attrs({ type: "checkbox", role: "switch" })
        .disabled(!available)
        .checked(on)
        .on("change", ({ checked }) => BuilderMessage.ToggledGrade({ on: checked })),
      "Grade",
    ),
    on
      ? h.div
          .class("rr-builder-grade-legend")
          .attrs({ role: "img", "aria-label": "Grade colours from -5 to 5%" })
          .children(
            Arr.map(GRADE_COLORS, (color) => h.i.key(color).style({ background: color })),
            h.span("-5 to 5%"),
          )
      : null,
  );

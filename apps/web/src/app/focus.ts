/**
 * The focus after an answer of the server. The answer comes late, and the
 * runner can be in another field at that time. These commands take the focus
 * only when the control that had it is gone.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Command, Component, Renderer } from "effect/ui";
import { Html } from "effect/ui/html";

/** Tells if no usable control of the page has the focus. */
export const isFocusLost = (page: Document): boolean => {
  const held = page.activeElement;
  return (
    held === null ||
    held === page.body ||
    held.matches(":disabled") ||
    held.closest("[hidden], [inert]") !== null
  );
};

/** Tells if the focus is lost. A test without a document gives its own answer. */
export const FocusProbe = Context.Reference<Effect.Effect<boolean>>("@leveret/web/FocusProbe", {
  defaultValue: () => Effect.sync(() => typeof document === "undefined" || isFocusLost(document)),
});

const FocusWhenLost = Command.make(
  "leveret/FocusWhenLost",
  { args: { ref: Renderer.Ref } },
  ({ ref }) =>
    Effect.gen(function* () {
      const refs = yield* Renderer.Refs;
      const host = yield* Html.Host;
      const isLost = yield* FocusProbe;
      // The lookup waits for the render, which removes the control that goes away.
      const element = yield* refs.lookup<Element>(ref);
      if (Option.isSome(element) && (yield* isLost)) {
        host.focus(element.value, {});
      }
    }),
);

/** Focuses `ref` when the control that had the focus went away. Else the focus stays. */
export const focusWhenLost = <N extends HTMLElement | SVGElement>(
  ref: Renderer.Ref<N>,
): Command.Mapped<ReturnType<typeof FocusWhenLost.make>, Component.Noop> =>
  FocusWhenLost.make({ ref }).pipe(Command.map(() => Component.noop));

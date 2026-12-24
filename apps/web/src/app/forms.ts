import * as Schema from "effect/Schema";
import { type Renderer, UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";
import { type Attempt, attemptAfter, NO_ANSWER } from "./write.ts";

/** The state of an add form: closed, open, saving, or open with the reason of a failure. */
export const FormState = UiSchema.TaggedEnum({
  Closed: {},
  Open: {},
  Saving: {},
  Failed: { reason: Schema.String },
});

export type FormState = typeof FormState.Type;

/** The form that the history keeps: no command waits for its answer after Back or Forward. */
export const keptForm = (state: FormState): FormState =>
  state._tag === "Saving" ? FormState.Failed({ reason: NO_ANSWER }) : state;

/** A label element of a form. */
type Label<M> = Html.Element<M, never, Html.Events, HTMLLabelElement, "label">;

/** A div element of a form. */
type Div<M> = Html.Element<M, never, Html.Events, HTMLDivElement, "div">;

/** A request built from a filled form, or the reason that the form is not complete. */
export type Checked<Request> =
  | { readonly ok: true; readonly request: Request }
  | { readonly ok: false; readonly reason: string };

/**
 * The next step of a submitted form. A form that saves already ignores the
 * submit, a complete form sends its request, and an incomplete form shows
 * the reason.
 */
export const submitForm = <Request, Next>(
  state: FormState,
  checked: Checked<Request>,
  next: {
    readonly ignore: () => Next;
    readonly send: (request: Request) => Next;
    readonly fail: (reason: string) => Next;
  },
): Next => {
  if (state._tag === "Saving") {
    return next.ignore();
  }
  return checked.ok ? next.send(checked.request) : next.fail(checked.reason);
};

/** The part of an add form that a create and its answer change. */
interface CreateForm<A> {
  readonly state: FormState;
  /** The number of the last create. */
  readonly seq: number;
  /** The item of the last create. */
  readonly attempt: Attempt<A> | null;
}

/**
 * The form after the answer to the create `seq`, with the reason when the
 * server did not store the item. The runner can cancel a form that saves and
 * fill in another one, so an answer can come late. It then leaves the open
 * form as it is, and after another create it changes nothing.
 */
export const answeredForm = <A>(
  { state, seq, attempt }: CreateForm<A>,
  answered: number,
  failure: string | null,
): CreateForm<A> => {
  if (answered !== seq) {
    return { state, seq, attempt };
  }
  const end = failure === null ? FormState.Closed() : FormState.Failed({ reason: failure });
  return {
    state: state._tag === "Saving" ? end : state,
    seq,
    attempt: failure === null ? null : attemptAfter(attempt, failure),
  };
};

/**
 * One labelled text or number field of an add form. A `ref` names the input,
 * so a command can move the focus to it. `invalid` links an error message
 * with `aria-invalid` and `aria-describedby`. `placeholder` is the value that
 * an empty field stands for.
 */
export const formInput = <Message>(
  h: Html.H<Message>,
  field: { readonly name: string; readonly label: string; readonly numeric: boolean },
  value: string,
  onInput: (text: string) => Message,
  ref?: Renderer.Ref<HTMLInputElement>,
  invalid?: { readonly describedBy: string },
  placeholder?: string,
): Label<Message> =>
  h.label.class("rr-field").children(
    field.label,
    (ref === undefined ? h.input : h.input.ref(ref))
      .class("rr-input")
      .attrs({
        ...(field.numeric
          ? { type: "number", inputmode: "decimal", min: "0", step: "any", name: field.name }
          : { type: "text", name: field.name, autocomplete: "off" }),
        ...(invalid === undefined
          ? {}
          : { "aria-invalid": "true", "aria-describedby": invalid.describedBy }),
        placeholder: placeholder === "" ? undefined : placeholder,
      })
      .value(value)
      .on("input", ({ value: text }) => onInput(text)),
  );

/** The save and cancel buttons of an add form, and the reason of a failure. */
export const formActions = <Message>(
  h: Html.H<Message>,
  state: FormState,
  saveLabel: string,
  cancel: Message,
): Div<Message> =>
  h.div.class("rr-form-actions").children(
    h.button
      .attr("type", "submit")
      .class("rr-button")
      .disabled(state._tag === "Saving")
      .children(state._tag === "Saving" ? "Saving" : saveLabel),
    h.button
      .attr("type", "button")
      .class("rr-button", "rr-button-quiet")
      .on("click", cancel)
      .children("Cancel"),
    state._tag === "Failed"
      ? h.p.attr("role", "alert").class("rr-alert").children(state.reason)
      : null,
  );

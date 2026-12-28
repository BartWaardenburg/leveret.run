/** The panel of the run controls: closed, the edit form under the buttons, or the delete dialog. */
import { RunSummary } from "@leveret/contract/Runs";
import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";

/** The panel state. */
export const Panel = UiSchema.TaggedEnum({
  Closed: {},
  Editing: {},
  Saving: {},
  /** Another device changed an edited field first. The runner chooses. */
  Conflicted: { newer: RunSummary },
  /** The delete dialog, with the reason of a failed delete. */
  Confirming: { failure: Schema.NullOr(Schema.String) },
  Deleting: {},
});

export type PanelTag = (typeof Panel.Type)["_tag"];

/** `true` while the edit form is open. */
export const isEditing = (panel: PanelTag): boolean =>
  panel === "Editing" || panel === "Saving" || panel === "Conflicted";

/** `true` while the delete confirmation is open. */
export const isDeleting = (panel: PanelTag): boolean =>
  panel === "Confirming" || panel === "Deleting";

/**
 * `true` while the panel must stay open: a save or a delete waits for its
 * answer, or a conflict waits for the choice of the runner. Another panel
 * would lose the edit of a conflict.
 */
export const isLocked = (panel: PanelTag): boolean =>
  panel === "Saving" || panel === "Deleting" || panel === "Conflicted";

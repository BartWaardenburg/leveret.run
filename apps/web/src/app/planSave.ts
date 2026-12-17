import { GoalRace } from "@leveret/contract/Plan";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { UiAtom } from "effect/ui";

/** The state of the plan saves of the editor: a save on its way, all saves done, or a failed save. */
const PlanSaveKind = Schema.Literals(["saving", "saved", "failed"]);

/**
 * The save state of the plan editor and the goal race that its last save
 * sent. `null` while the editor saved nothing since it opened.
 */
const PlanSaveState = Schema.NullOr(
  Schema.Struct({ kind: PlanSaveKind, goalRace: Schema.NullOr(GoalRace) }),
);

/** The save state of the plan editor. */
export type PlanSaveState = typeof PlanSaveState.Type;

/**
 * The save state of the plan editor of each user. The editor writes it and
 * the plan ribbon reads it, so the ribbon shows a failed or pending save.
 */
const planSaveAtom = Atom.family((_userId: string) =>
  Atom.make<PlanSaveState>(null).pipe(Atom.keepAlive),
);

export const PlanSave = UiAtom.family(planSaveAtom, { name: "PlanSave", schema: PlanSaveState });

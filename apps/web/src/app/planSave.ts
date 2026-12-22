import { GoalRace } from "@leveret/contract/Plan";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Subscription, UiAtom } from "effect/ui";

/** The write of the plan page that is not stored, with the goal race that it sends. */
const PlanSaveState = Schema.NullOr(
  Schema.Struct({
    kind: Schema.Literals(["saving", "failed"]),
    goalRace: Schema.NullOr(GoalRace),
  }),
);

/** The open write of the plan page, or `null` without one. */
export type PlanSaveState = typeof PlanSaveState.Type;

/**
 * The open write of the plan page of each user. The page writes it and the
 * plan ribbon reads it, so both show the same goal race.
 */
const planSaveAtom = Atom.family((_userId: string) =>
  Atom.make<PlanSaveState>(null).pipe(Atom.keepAlive),
);

export const PlanSave = UiAtom.family(planSaveAtom, { name: "PlanSave", schema: PlanSaveState });

/**
 * Shows an open write in the ribbon as long as the subscription runs. The
 * page owns it, so a page that closes leaves no write behind. `key` names the
 * write and its state.
 */
export const showPlanSave = (
  userId: string,
  key: string,
  state: PlanSaveState,
): Subscription.Subscription<never, AtomRegistry.AtomRegistry> =>
  Subscription.make(
    `leveret/planSave-${key}`,
    Stream.callback<never, never, AtomRegistry.AtomRegistry>(() =>
      Effect.gen(function* () {
        const registry = yield* AtomRegistry.AtomRegistry;
        const atom = planSaveAtom(userId);
        yield* Effect.acquireRelease(
          Effect.sync(() => registry.set(atom, state)),
          () => Effect.sync(() => registry.update(atom, (now) => (now === state ? null : now))),
        );
      }),
    ),
  );

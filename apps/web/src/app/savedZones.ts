/**
 * The power zone boundaries that the runner saved in this browser session.
 * The Settings zones editor writes them, and the CP update of the Fitness
 * page reads them for its zone shift preview.
 */
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { UiAtom } from "effect/ui";
import { DEFAULT_BOUNDARIES } from "./zoneEditor.ts";

/**
 * The saved boundaries of each user in percent of CP. The App holds the
 * registry, so the boundaries stay while the runner moves between pages and
 * end with the browser session.
 */
const savedZonesAtom = Atom.family((_userId: string) =>
  Atom.make<ReadonlyArray<number>>(DEFAULT_BOUNDARIES).pipe(Atom.keepAlive),
);

/** The saved zone boundaries of a user, as a family that a component can read and set. */
export const SavedZones = UiAtom.family(savedZonesAtom, {
  name: "SavedZones",
  schema: Schema.Array(Schema.Finite),
});

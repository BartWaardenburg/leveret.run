/**
 * The change of the settings from the values that the runner saw. A write
 * names the number of these values. After a conflict, the change goes again by
 * itself while no other device changed the same value.
 */
import { ConflictError } from "@leveret/contract/Errors";
import { type SettingsDocument, UpdateSettingsRequest } from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import type { LeveretClient } from "./leveret.ts";
import type { Writer } from "./pageUser.ts";
import { send } from "./write.ts";

/** A change of the settings. */
export const SettingsChange = Schema.Struct({
  /** The `changeSeq` of the settings that the runner saw. */
  base: Schema.Int,
  /** The values that the runner saw, with the choices that were on their way. */
  seen: UpdateSettingsRequest,
  patch: UpdateSettingsRequest,
});

type SettingsChange = typeof SettingsChange.Type;

/** Tells if another device gave a changed value a third value. */
const isContested = ({ seen, patch }: SettingsChange, newer: UpdateSettingsRequest): boolean =>
  Arr.some(
    Struct.keys(UpdateSettingsRequest.fields),
    (key) =>
      patch[key] !== undefined &&
      !Equal.equals(newer[key], patch[key]) &&
      !Equal.equals(newer[key], seen[key]),
  );

/** Saves a change with `PATCH /settings`. The refusal is `CHANGED_ELSEWHERE` when another device was first. */
export const saveSettings = <Stored, Refused>(
  writer: Writer,
  client: LeveretClient["Service"],
  change: SettingsChange,
  ends: {
    readonly stored: (document: SettingsDocument) => Stored;
    readonly refused: (reason: string) => Refused;
  },
): Effect.Effect<Stored | Refused> => {
  const save = (baseChangeSeq: number) =>
    client.settings.update({ payload: { ...change.patch, baseChangeSeq } });
  const saveAgain = Effect.gen(function* () {
    const { settings } = yield* client.settings.get();
    return isContested(change, settings)
      ? yield* new ConflictError({ message: "Another device changed the same setting." })
      : yield* save(settings.changeSeq);
  });
  return send(
    writer,
    save(change.base).pipe(
      Effect.catchTag("@leveret/contract/ConflictError", () => saveAgain),
      Effect.catchTag("@leveret/contract/ConflictError", () => saveAgain),
    ),
    ends,
  );
};

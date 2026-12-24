/**
 * The change of the settings from the values that the runner saw. A write
 * names the number of these values. After a conflict, the change goes again by
 * itself while no other device changed the same value. A choice of the page
 * that the API did not confirm can be stored or not, so both of its values are
 * no change of another device.
 */
import { ConflictError } from "@leveret/contract/Errors";
import {
  type SettingsDocument,
  UpdateSettingsRequest,
  type UserSettings,
} from "@leveret/contract/Settings";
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
  /** The values that the runner saw: the settings, and these after each unconfirmed choice. */
  seen: Schema.Array(UpdateSettingsRequest),
  patch: UpdateSettingsRequest,
});

type SettingsChange = typeof SettingsChange.Type;

/**
 * The choices of a page without a confirmation, in order. The API can hold
 * each of them, because a write can fail after the API stored it. Settings
 * with another number show what the API holds, so they end the failed choices.
 */
export const Choices = Schema.Struct({
  /** The number of the settings on the page at the last choice or failure. */
  changeSeq: Schema.Int,
  failed: Schema.Array(UpdateSettingsRequest),
  sending: Schema.Array(UpdateSettingsRequest),
});

export type Choices = typeof Choices.Type;

export const NO_CHOICES: Choices = { changeSeq: 0, failed: [], sending: [] };

/** The failed choices that still count next to settings with a number. */
const failedAt = (
  { changeSeq, failed }: Choices,
  current: number,
): ReadonlyArray<UpdateSettingsRequest> => (changeSeq === current ? failed : []);

/** The change of a new choice, and the choices with it. */
export const chosen = (
  settings: UpdateSettingsRequest & Pick<UserSettings, "changeSeq">,
  choices: Choices,
  patch: UpdateSettingsRequest,
): { readonly change: SettingsChange; readonly choices: Choices } => {
  const { changeSeq } = settings;
  const { sending } = choices;
  const failed = failedAt(choices, changeSeq);
  return {
    change: {
      base: changeSeq,
      seen: Arr.scan([...failed, ...sending], settings, (values, choice) => ({
        ...values,
        ...choice,
      })),
      patch,
    },
    choices: { changeSeq, failed, sending: [...sending, patch] },
  };
};

/** The choices after the API stored the first one on its way. */
export const afterStored = (choices: Choices): Choices => ({
  ...choices,
  sending: Arr.drop(choices.sending, 1),
});

/** The choices after the first one on its way failed. `changeSeq` is the number of the settings on the page. */
export const afterFailure = (choices: Choices, changeSeq: number): Choices => ({
  changeSeq,
  failed: [...failedAt(choices, changeSeq), ...Arr.take(choices.sending, 1)],
  sending: Arr.drop(choices.sending, 1),
});

/** The choices of a page that no longer waits for an answer. */
export const abandoned = (choices: Choices): Choices => ({
  ...choices,
  failed: [...choices.failed, ...choices.sending],
  sending: [],
});

/** Tells if another device gave a changed value a value that the runner did not see. */
const isContested = ({ seen, patch }: SettingsChange, newer: UpdateSettingsRequest): boolean =>
  Arr.some(
    Struct.keys(UpdateSettingsRequest.fields),
    (key) =>
      patch[key] !== undefined &&
      !Arr.some([patch, ...seen], (values) => Equal.equals(newer[key], values[key])),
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

/**
 * The change of the settings from the values that the runner saw. A write
 * names the number of these values. After a conflict, the change goes again by
 * itself while no other device changed the same value.
 *
 * A page sends one choice at a time, in the order of the clicks. The API can
 * store a choice whose answer is lost. Such a choice is no change of another
 * device.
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
import { Writer } from "./pageUser.ts";
import { send } from "./write.ts";

/** A change of the settings. */
export const SettingsChange = Schema.Struct({
  /** The `changeSeq` of the settings that the runner saw. */
  base: Schema.Int,
  /** The values that the runner saw, and the own choices that the API can hold instead. */
  seen: Schema.Array(UpdateSettingsRequest),
  patch: UpdateSettingsRequest,
});

type SettingsChange = typeof SettingsChange.Type;

/** A choice of the runner with the writer of its click: the args of its command. */
const Choice = Schema.Struct({ writer: Writer, change: SettingsChange });

type Choice = typeof Choice.Type;

/** The choices of a page that the API did not confirm. */
export const Choices = Schema.Struct({
  /** The number of the settings on the page. */
  changeSeq: Schema.Int,
  /** The failed choices. The API can hold each of them. */
  failed: Schema.Array(UpdateSettingsRequest),
  /** The choices in order. The first one is on its way, and the others wait for its end. */
  sending: Schema.Array(Choice),
});

export type Choices = typeof Choices.Type;

export const NO_CHOICES: Choices = { changeSeq: 0, failed: [], sending: [] };

/** The choices after a step of the page, and the choice whose write starts with it. */
interface Step {
  readonly choices: Choices;
  readonly starts: ReadonlyArray<Choice>;
}

/**
 * The choices next to the settings on the page. Settings with another number
 * show what the API holds, so they end the failed choices.
 */
export const nextTo = (choices: Choices, changeSeq: number): Choices =>
  choices.changeSeq === changeSeq ? choices : { ...choices, changeSeq, failed: [] };

/** The step of a new choice from the settings on the page. */
export const chosen = (
  settings: UpdateSettingsRequest & Pick<UserSettings, "changeSeq">,
  choices: Choices,
  writer: Writer,
  patch: UpdateSettingsRequest,
): Step => {
  const now = nextTo(choices, settings.changeSeq);
  const choice = {
    writer,
    change: { base: settings.changeSeq, seen: [settings, ...now.failed], patch },
  };
  return {
    choices: { ...now, sending: [...now.sending, choice] },
    starts: now.sending.length === 0 ? [choice] : [],
  };
};

/** The step at the end of the first choice. `seenAfter` gives the seen values of each choice that waits. */
const endFirst = (
  choices: Choices,
  seenAfter: (seen: SettingsChange["seen"], ended: UpdateSettingsRequest) => SettingsChange["seen"],
): Step => {
  const [first, ...waiting] = choices.sending;
  const sending =
    first === undefined
      ? []
      : Arr.map(waiting, ({ writer, change }) => ({
          writer,
          change: { ...change, seen: seenAfter(change.seen, first.change.patch) },
        }));
  return { choices: { ...choices, sending }, starts: Arr.take(sending, 1) };
};

/**
 * The step after the API stored the first choice. The choice replaced each older
 * value, so an older value that comes back is a change of another device.
 */
export const afterStored = (choices: Choices): Step =>
  endFirst(choices, (seen, stored) => Arr.map(seen, (values) => ({ ...values, ...stored })));

/** The step after the first choice failed. The API can hold it. */
export const afterFailure = (choices: Choices): Step => {
  const first = Arr.map(Arr.take(choices.sending, 1), ({ change }) => change.patch);
  const failed = [...choices.failed, ...first];
  return endFirst({ ...choices, failed }, (seen, patch) => [...seen, patch]);
};

/** The choices of a page that the runner leaves. The page never sends the ones that wait. */
export const abandoned = (choices: Choices): Choices => ({
  ...afterFailure(choices).choices,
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

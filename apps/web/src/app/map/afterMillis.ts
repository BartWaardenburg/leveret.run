/** The timer that the maps give to code without Effect. */
import * as Effect from "effect/Effect";

/** Calls `run` after a number of milliseconds. The result cancels the call. */
export const afterMillis = (millis: number, run: () => void): (() => void) =>
  Effect.runCallback(Effect.andThen(Effect.sleep(millis), Effect.sync(run)));

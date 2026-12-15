/**
 * Switches that only a test lane may set. Each lane sets `ALCHEMY_TEST_STAGE`;
 * a real deploy does not. Setting a test switch outside a test lane stops the
 * Worker before it serves traffic.
 */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

/** Stops startup when `name` is enabled outside a test lane. */
const requireTestLane = (name: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    const stage = yield* Config.option(Config.String("ALCHEMY_TEST_STAGE"));
    if (Option.isNone(stage)) {
      return yield* Effect.die(`${name} is allowed only in a test lane (ALCHEMY_TEST_STAGE).`);
    }
  }).pipe(Effect.orDie);

/** Enables the internal storage and user-store test routes in the stack lane only. */
export const userStoreTestHooksConfig: Effect.Effect<boolean> = Effect.gen(function* () {
  const value = yield* Config.String("USER_STORE_TEST_HOOKS").pipe(Config.withDefault(""));
  if (value === "1") {
    yield* requireTestLane("USER_STORE_TEST_HOOKS");
    return true;
  }
  return false;
}).pipe(Effect.orDie);

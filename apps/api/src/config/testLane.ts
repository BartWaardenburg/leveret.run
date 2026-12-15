/**
 * Switches that only a test lane may set. Each lane sets `ALCHEMY_TEST_STAGE`;
 * a real deploy does not. Setting a test switch outside a test lane stops the
 * Worker before it serves traffic.
 */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";

/** Stops startup when `name` is enabled outside a verified `test_` stack lane. */
const requireTestLane = (name: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    const testStage = yield* Config.option(Config.String("ALCHEMY_TEST_STAGE"));
    const activeStage = yield* Config.option(Config.String("ALCHEMY_STAGE"));
    if (Option.isNone(testStage) || Option.isNone(activeStage)) {
      return yield* Effect.die(
        `${name} is allowed only in a test lane (ALCHEMY_TEST_STAGE and ALCHEMY_STAGE).`,
      );
    }
    if (testStage.value !== activeStage.value || !Str.startsWith("test_")(testStage.value)) {
      return yield* Effect.die(
        `${name} requires ALCHEMY_STAGE to match a test_-prefixed ALCHEMY_TEST_STAGE.`,
      );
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

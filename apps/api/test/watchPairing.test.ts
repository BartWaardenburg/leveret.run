/** The poll of a watch code while the runner claims that code. */
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { DAY_MS, openSessionApi, START_MS } from "./support/sessions.ts";

describe("a watch poll", () => {
  it.effect("answers pending when the claim lands between its two statements", () =>
    Effect.gen(function* () {
      const race: { claim: Effect.Effect<unknown> } = { claim: Effect.void };
      const api = yield* openSessionApi({
        sql: (sql) => ({
          ...sql,
          query: (statement, params) =>
            Effect.tap(sql.query(statement, params), () =>
              Str.startsWith("DELETE FROM watch_link_codes")(statement)
                ? Effect.suspend(() => race.claim)
                : Effect.void,
            ),
        }),
      });
      yield* api.addSession("browser", "full", START_MS + 30 * DAY_MS);
      const { code, pollSecret } = yield* api.auth.createWatchCode("Watch");
      const poll = api.auth.pollWatchCode({ code, pollSecret });
      expect(yield* poll).toEqual({ status: "pending" });
      race.claim = Effect.orDie(
        api.auth.claimWatchCode({ code, userId: "user-1", deviceLabel: undefined }),
      );

      expect(yield* poll).toEqual({ status: "pending" });

      race.claim = Effect.void;
      expect(yield* poll).toMatchObject({ status: "claimed" });
      expect(yield* Effect.flip(poll)).toMatchObject({ _tag: "@leveret/contract/Unauthorized" });
    }).pipe(Effect.scoped),
  );

  it.effect("gives nothing to a client that knows the code and not the secret", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("browser", "full", START_MS + 30 * DAY_MS);
      const { code, pollSecret } = yield* api.auth.createWatchCode("Watch");
      const guess = Effect.flip(api.auth.pollWatchCode({ code, pollSecret: "guess" }));
      expect(yield* guess).toMatchObject({ _tag: "@leveret/contract/Unauthorized" });
      yield* api.auth.claimWatchCode({ code, userId: "user-1", deviceLabel: undefined });
      expect(yield* guess).toMatchObject({ _tag: "@leveret/contract/Unauthorized" });
      expect(yield* api.auth.pollWatchCode({ code, pollSecret })).toMatchObject({
        status: "claimed",
      });
    }).pipe(Effect.scoped),
  );

  it.effect.each([false, true])("gets a 401 at the end of its code (claimed: %s)", (isClaimed) =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("browser", "full", START_MS + 30 * DAY_MS);
      const { code, expiresAt, pollSecret } = yield* api.auth.createWatchCode("Watch");
      if (isClaimed) {
        yield* api.auth.claimWatchCode({ code, userId: "user-1", deviceLabel: undefined });
      }
      yield* TestClock.setTime(expiresAt);
      const answer = yield* Effect.flip(api.auth.pollWatchCode({ code, pollSecret }));
      expect(answer).toMatchObject({ _tag: "@leveret/contract/Unauthorized" });
    }).pipe(Effect.scoped),
  );
});

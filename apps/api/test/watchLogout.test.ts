import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { DAY_MS, openSessionApi, START_MS, withBearer } from "./support/sessions.ts";

const END = START_MS + 30 * DAY_MS;

describe("the end of a watch session by the watch", () => {
  it.effect("ends the session of the token and no other session of the account", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("watch", "watch", END);
      yield* api.addSession("other-watch", "watch", END);
      yield* api.addSession("phone", "full", END);

      const logout = () => api.request("/auth/logout", { method: "POST", ...withBearer("watch") });
      expect((yield* logout()).status).toBe(200);
      expect((yield* api.stored("watch")).revokedAt).toBe(START_MS);
      expect((yield* api.stored("other-watch")).revokedAt).toBeNull();
      expect((yield* api.stored("phone")).revokedAt).toBeNull();

      // A repeat finds no session, so the watch can forget the token.
      expect((yield* logout()).status).toBe(401);
      expect((yield* api.request("/runs/next", withBearer("watch"))).status).toBe(401);
    }).pipe(Effect.scoped),
  );

  it.effect("names no other session, also when the request asks for one", () =>
    Effect.gen(function* () {
      const api = yield* openSessionApi();
      yield* api.addSession("watch", "watch", END);
      yield* api.addSession("phone", "full", END);
      const answer = yield* api.request("/auth/logout?sessionId=phone", {
        method: "POST",
        headers: { authorization: "Bearer watch", "content-type": "application/json" },
        body: '{"sessionId":"phone","tokenHash":"phone"}',
      });
      expect(answer.status).toBe(200);
      expect((yield* api.stored("phone")).revokedAt).toBeNull();
      const sessions = yield* api.request("/account/sessions", withBearer("phone"));
      expect(sessions.status).toBe(200);
    }).pipe(Effect.scoped),
  );
});

import { AccountDeletionStatus } from "@leveret/contract/Account";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { DatabaseSync } from "node:sqlite";
import { type AccountsSql, AccountsStoreError } from "../src/auth/store.ts";
import { type ApiBackend, makeApiRoutes } from "../src/http/routes.ts";
import { getAccountDeletion, setAccountDeletion } from "../src/userStore/entities.ts";
import { accountBackendParts, makeAccountsSql, openAccountsDb } from "./support/accounts.ts";
import { makeMemorySql, makeSqliteBackend } from "./support/userStore.ts";

const Json = Schema.fromJsonString(Schema.Unknown);

const setup = (override: (backend: ApiBackend, accountsSql: AccountsSql) => Partial<ApiBackend>) =>
  Effect.gen(function* () {
    const userDb = yield* Effect.acquireRelease(
      Effect.sync(() => new DatabaseSync(":memory:")),
      (opened) => Effect.sync(() => opened.close()),
    );
    const userSql = makeMemorySql(userDb);
    const accountsSql = makeAccountsSql(yield* openAccountsDb);
    yield* accountsSql.execute("INSERT INTO users (id, created_at) VALUES ('user-1', 1)");
    const base = makeSqliteBackend(userSql, undefined, accountBackendParts(accountsSql));
    const backend: ApiBackend = { ...base, ...override(base, accountsSql) };
    const app = HttpRouter.toWebHandler(
      makeApiRoutes(backend).pipe(Layer.provide(HttpServer.layerServices)),
      { disableLogger: true },
    );
    yield* Effect.addFinalizer(() => Effect.promise(app.dispose));

    const deletion = (method: "GET" | "POST" | "DELETE") =>
      Effect.gen(function* () {
        const response = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/account/deletion", {
              method,
              headers: { authorization: "Bearer full-token" },
            }),
          ),
        );
        const body = yield* Schema.decodeEffect(Json)(yield* Effect.promise(() => response.text()));
        return { status: response.status, body };
      });

    const storedDeletion = Effect.map(getAccountDeletion(userSql), (state) => state.scheduledForMs);
    const queue = accountsSql.query(
      "SELECT user_id, scheduled_for, status FROM account_deletion_queue",
    );
    return { userSql, accountsSql, deletion, storedDeletion, queue };
  });

const markClaimed = (accountsSql: AccountsSql) =>
  accountsSql.execute(
    "UPDATE account_deletion_queue SET status = 'purging', claimed_at = 1 WHERE user_id = 'user-1'",
  );

describe("account deletion routes and the purge queue", () => {
  it.effect("refuses a cancel with 409 once the purge claimed the account", () =>
    Effect.gen(function* () {
      const { accountsSql, deletion, storedDeletion, queue } = yield* setup(() => ({}));
      expect((yield* deletion("POST")).status).toBe(200);
      yield* markClaimed(accountsSql);

      const cancel = yield* deletion("DELETE");

      expect(cancel.status).toBe(409);
      expect(cancel.body).toMatchObject({
        message: "The account purge already started. The deletion can no longer change.",
      });
      expect(yield* storedDeletion).not.toBeNull();
      expect((yield* deletion("POST")).status).toBe(409);
      expect(yield* queue).toMatchObject([{ user_id: "user-1", status: "purging" }]);
    }).pipe(Effect.scoped),
  );

  it.effect("cancels when the claim lands before the write in the user store", () =>
    Effect.gen(function* () {
      const { deletion, queue, storedDeletion } = yield* setup((base, accountsSql) => ({
        setAccountDeletion: (userId, scheduledForMs, nowMs) =>
          scheduledForMs === null
            ? Effect.andThen(
                Effect.orDie(markClaimed(accountsSql)),
                base.setAccountDeletion(userId, scheduledForMs, nowMs),
              )
            : base.setAccountDeletion(userId, scheduledForMs, nowMs),
      }));
      expect((yield* deletion("POST")).status).toBe(200);

      const cancel = yield* deletion("DELETE");

      expect(cancel.status).toBe(200);
      expect(cancel.body).toMatchObject({ scheduledFor: null });
      expect(yield* storedDeletion).toBeNull();
      expect(yield* queue).toMatchObject([{ user_id: "user-1", status: "purging" }]);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves the user store unchanged when the queue write fails", () =>
    Effect.gen(function* () {
      const { deletion, storedDeletion } = yield* setup((_base, accountsSql) => ({
        accountsSql: {
          ...accountsSql,
          query: () =>
            Effect.fail(new AccountsStoreError({ operation: "d1.query", message: "D1 is down." })),
        },
      }));

      const schedule = yield* deletion("POST");

      expect(schedule.status).toBe(500);
      expect(yield* storedDeletion).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("adds the missing queue row of a scheduled deletion when the status is read", () =>
    Effect.gen(function* () {
      const { userSql, deletion, queue } = yield* setup(() => ({}));
      const scheduledForMs = Date.UTC(2027, 0, 5);
      yield* setAccountDeletion(userSql, scheduledForMs, Date.UTC(2026, 11, 22));
      expect(yield* queue).toEqual([]);

      const status = yield* deletion("GET");

      expect(status.status).toBe(200);
      const decoded = yield* Schema.decodeUnknownEffect(AccountDeletionStatus)(status.body);
      expect(decoded.scheduledFor).toBe("2027-01-05T00:00:00.000Z");
      expect(yield* queue).toEqual([
        { user_id: "user-1", scheduled_for: scheduledForMs, status: "scheduled" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("cancels a scheduled deletion before the purge starts", () =>
    Effect.gen(function* () {
      const { deletion, storedDeletion, queue } = yield* setup(() => ({}));
      expect((yield* deletion("POST")).status).toBe(200);

      const cancel = yield* deletion("DELETE");

      expect(cancel.status).toBe(200);
      expect(yield* storedDeletion).toBeNull();
      expect(yield* queue).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

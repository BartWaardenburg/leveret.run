/**
 * An in-memory accounts database for API tests. It applies the committed D1
 * migrations of `packages/db/migrations`, so the tests run against the real
 * schema.
 */
import { InternalError } from "@leveret/contract/Errors";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import * as Str from "effect/String";
import { DatabaseSync } from "node:sqlite";
import { type AccountsParam, type AccountsSql, AccountsStoreError } from "../../src/auth/store.ts";
import type { ApiBackend } from "../../src/http/routes.ts";
import { makeMcpTokenService } from "../../src/mcp/tokens.ts";
import { noWeather } from "../../src/weather/WeatherKit.ts";
import type { TestPasskey } from "./passkey.ts";

/** The SQL text of every D1 migration in file name order. */
const readAccountsMigrations: Effect.Effect<ReadonlyArray<string>, PlatformError> = Effect.gen(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(
      import.meta.dirname,
      "..",
      "..",
      "..",
      "..",
      "packages",
      "db",
      "migrations",
    );
    const names = Arr.sort(
      Arr.filter(yield* fs.readDirectory(dir), Str.endsWith(".sql")),
      Order.String,
    );
    return yield* Effect.forEach(names, (name) => fs.readFileString(path.join(dir, name)));
  },
).pipe(Effect.provide(NodeServices.layer));

/** The `AccountsSql` adapter of `worker.ts` on a `node:sqlite` database. */
export const makeAccountsSql = (db: DatabaseSync): AccountsSql => {
  const run = (sql: string, params: ReadonlyArray<AccountsParam> = []) =>
    Effect.try({
      try: () => {
        const statement = db.prepare(sql);
        return statement.columns().length > 0
          ? statement.all(...params)
          : (statement.run(...params), []);
      },
      catch: (error) =>
        new AccountsStoreError({ operation: "accounts.sqlite", message: String(error) }),
    });
  const exec = (sql: string) =>
    Effect.try({
      try: () => db.exec(sql),
      catch: (error) => new AccountsStoreError({ operation: sql, message: String(error) }),
    });
  const toRows = (rows: ReadonlyArray<unknown>): ReadonlyArray<Readonly<Record<string, unknown>>> =>
    Arr.map(rows, (row) => (typeof row === "object" && row !== null ? { ...row } : {}));
  return {
    query: (sql, params = []) => Effect.map(run(sql, params), toRows),
    execute: (sql, params = []) => Effect.asVoid(run(sql, params)),
    batch: (statements) =>
      exec("BEGIN IMMEDIATE").pipe(
        Effect.andThen(
          Effect.forEach(statements, (statement) =>
            Effect.map(run(statement.sql, statement.params ?? []), toRows),
          ),
        ),
        Effect.tap(() => exec("COMMIT")),
        Effect.tapError(() => Effect.ignore(exec("ROLLBACK"))),
      ),
  };
};

/** Opens an in-memory accounts database with every migration applied. */
export const openAccountsDb: Effect.Effect<DatabaseSync, PlatformError, Scope.Scope> =
  Effect.acquireRelease(
    Effect.map(readAccountsMigrations, (migrations) => {
      const db = new DatabaseSync(":memory:");
      for (const migration of migrations) {
        db.exec(migration);
      }
      return db;
    }),
    (db) => Effect.sync(() => db.close()),
  );

/** Stores a passkey of a user, and the user when it is new. */
export const insertPasskey = (
  sql: AccountsSql,
  { id, publicKey }: TestPasskey,
  userId = "user-1",
): Effect.Effect<void> =>
  sql
    .batch([
      {
        sql: "INSERT OR IGNORE INTO users (id, created_at) VALUES (?, 1)",
        params: [userId],
      },
      {
        sql: "INSERT INTO passkeys (id, user_id, public_key, counter, transports, device_label, created_at) VALUES (?, ?, ?, 0, '[\"internal\"]', 'Laptop', 1)",
        params: [id, userId, publicKey],
      },
    ])
    .pipe(Effect.asVoid, Effect.orDie);

/**
 * The backend members for account purge, MCP tokens, and weather on one
 * accounts database. Run weather writes fail unless a test gives its own
 * `setRunWeather`.
 */
export const accountBackendParts = (
  accountsSql: AccountsSql,
): Pick<ApiBackend, "accountsSql" | "mcpTokens" | "weather" | "setRunWeather"> => ({
  accountsSql,
  mcpTokens: makeMcpTokenService(accountsSql),
  weather: noWeather,
  setRunWeather: () => Effect.fail(new InternalError({ message: "not implemented" })),
});

const notConfigured = (operation: string): Effect.Effect<never, AccountsStoreError> =>
  Effect.fail(new AccountsStoreError({ operation, message: "Not configured." }));

/** Backend members for tests that never reach the accounts database. */
export const unusedAccountBackendParts: Pick<
  ApiBackend,
  "accountsSql" | "mcpTokens" | "weather" | "setRunWeather"
> = accountBackendParts({
  query: () => notConfigured("query"),
  execute: () => notConfigured("execute"),
  batch: () => notConfigured("batch"),
});

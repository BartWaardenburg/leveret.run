import * as Cloudflare from "@alchemy.run/cloudflare";

/**
 * Resolved relative to this module so local dev and isolated stack-lane
 * working directories always point to the committed SQL migrations.
 */
const MIGRATIONS_DIR = decodeURIComponent(
  new URL("../../../packages/db/migrations", import.meta.url).pathname,
);

/**
 * The D1 accounts database (`packages/db/migrations`).
 * Holds accounts, passkeys, sessions, and devices. Per-user training data
 * lives in the `UserStore` Durable Object instead.
 */
const AccountsDatabase = Cloudflare.D1.Database("Accounts", {
  migrations: MIGRATIONS_DIR,
});

/** Binds the accounts D1 database to a Worker. */
export const bindAccountsDatabase = Cloudflare.D1.QueryDatabase(AccountsDatabase);

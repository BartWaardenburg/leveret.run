/**
 * Cloud-agnostic D1 accounts database queries for passkeys, sessions,
 * devices, WebAuthn challenges, and append-only security events (ADR 0009).
 */
import { type AccountPasskey, SessionScope } from "@leveret/contract/Auth";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { EXTENSION_STEP_MS, PASSKEY_CHECK_LIFE_MS } from "./sessionLife.ts";

export type AccountsParam = string | number | null;
type AccountsRow = Readonly<Record<string, unknown>>;

export interface AccountsStatement {
  readonly sql: string;
  readonly params?: ReadonlyArray<AccountsParam>;
}

export class AccountsStoreError extends Schema.TaggedError<AccountsStoreError>()(
  "@leveret/api/AccountsStoreError",
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

/** Cloud-agnostic SQL interface backed by Cloudflare D1 in `worker.ts`. */
export interface AccountsSql {
  readonly query: (
    sql: string,
    params?: ReadonlyArray<AccountsParam>,
  ) => Effect.Effect<ReadonlyArray<AccountsRow>, AccountsStoreError>;
  readonly execute: (
    sql: string,
    params?: ReadonlyArray<AccountsParam>,
  ) => Effect.Effect<void, AccountsStoreError>;
  readonly batch: (
    statements: ReadonlyArray<AccountsStatement>,
  ) => Effect.Effect<ReadonlyArray<ReadonlyArray<AccountsRow>>, AccountsStoreError>;
}

const ConsumedChallengeRow = Schema.Struct({
  challenge: Schema.String,
  user_id: Schema.NullOr(Schema.String),
});

type ConsumedChallenge = typeof ConsumedChallengeRow.Type;

const PasskeyRow = Schema.Struct({
  id: Schema.String,
  user_id: Schema.String,
  public_key: Schema.String,
  counter: Schema.Finite,
  transports: Schema.String,
  device_label: Schema.String,
  created_at: Schema.Finite,
  user_verified: Schema.Literals([0, 1]),
});

export interface StoredPasskey {
  readonly id: string;
  readonly userId: string;
  readonly publicKey: string;
  readonly counter: number;
  readonly transports: ReadonlyArray<string>;
  readonly deviceLabel: string;
  readonly createdAt: number;
  /** The passkey verified its user at least one time. */
  readonly hasVerifiedUser: boolean;
}

const SessionRow = Schema.Struct({
  token_hash: Schema.String,
  user_id: Schema.String,
  device_id: Schema.String,
  scope: SessionScope,
  created_at: Schema.Finite,
  expires_at: Schema.Finite,
  passkey_checked_at: Schema.NullOr(Schema.Finite),
  deletion_queued: Schema.Literals([0, 1]),
});

interface StoredSession {
  readonly tokenHash: string;
  readonly userId: string;
  readonly deviceId: string;
  readonly scope: SessionScope;
  readonly createdAt: number;
  readonly expiresAt: number;
  /** The time of the last passkey check, or `null` without one. */
  readonly passkeyCheckedAt: number | null;
  /** The account waits for its deletion, so the end of the session stays. */
  readonly deletionQueued: boolean;
}

const ClaimedDeviceRow = Schema.Struct({
  label: Schema.String,
});

const DeliveredWatchTokenRow = Schema.Struct({
  handoff_token: Schema.String,
  user_id: Schema.String,
});

const WaitingWatchCodeRow = Schema.Struct({
  expires_at: Schema.Finite,
});

const StringArrayJson = Schema.fromJsonString(Schema.Array(Schema.String));

const decodeOne = <S extends Schema.Top>(
  schema: S,
  operation: string,
  row: unknown,
): Effect.Effect<S["Type"], AccountsStoreError, S["DecodingServices"]> =>
  Schema.decodeUnknownEffect(schema)(row).pipe(
    Effect.mapError(
      (error) =>
        new AccountsStoreError({
          operation,
          message: String(error),
        }),
    ),
  );

/** The ceremony of a challenge. A challenge of one kind never passes as another. */
type ChallengeKind = "register" | "login" | "check" | "add";

export const insertChallenge = (
  sql: AccountsSql,
  input: {
    readonly id: string;
    readonly challenge: string;
    readonly kind: ChallengeKind;
    readonly userId: string | null;
    /** The session that asked for the challenge of a `check` or an `add`. Another kind has none. */
    readonly tokenHash?: string;
    readonly expiresAt: number;
  },
): Effect.Effect<void, AccountsStoreError> =>
  sql.execute(
    `INSERT INTO webauthn_challenges (id, challenge, kind, user_id, token_hash, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [input.id, input.challenge, input.kind, input.userId, input.tokenHash ?? null, input.expiresAt],
  );

/**
 * Atomically deletes and returns a valid challenge once using `DELETE ... RETURNING`.
 * Returns `null` if the challenge is missing, has the wrong kind, belongs to
 * another session, or is expired.
 */
export const consumeChallenge = (
  sql: AccountsSql,
  id: string,
  kind: ChallengeKind,
  nowMs: number,
  tokenHash: string | null = null,
): Effect.Effect<ConsumedChallenge | null, AccountsStoreError> =>
  Effect.gen(function* () {
    const rows = yield* sql.query(
      `DELETE FROM webauthn_challenges
       WHERE id = ? AND kind = ? AND expires_at > ? AND token_hash IS ?
       RETURNING challenge, user_id`,
      [id, kind, nowMs, tokenHash],
    );
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return null;
    }
    return yield* decodeOne(ConsumedChallengeRow, "consumeChallenge", first.value);
  });

const encodeTransports = (
  operation: string,
  transports: ReadonlyArray<string>,
): Effect.Effect<string, AccountsStoreError> =>
  Schema.encodeUnknownEffect(StringArrayJson)(transports).pipe(
    Effect.mapError(
      (error) =>
        new AccountsStoreError({
          operation: `${operation}.transports`,
          message: String(error),
        }),
    ),
  );

/**
 * Atomically creates the user, device, passkey, initial session, and registration
 * security event in one D1 `batch()`, preventing orphan rows on duplicate credential IDs.
 */
export const completeRegistrationBatch = (
  sql: AccountsSql,
  input: {
    readonly userId: string;
    readonly deviceId: string;
    readonly deviceLabel: string;
    readonly passkeyId: string;
    readonly publicKey: string;
    readonly counter: number;
    readonly transports: ReadonlyArray<string>;
    readonly userVerified: boolean;
    readonly tokenHash: string;
    readonly expiresAt: number;
    readonly securityEventId: string;
    readonly nowMs: number;
  },
): Effect.Effect<void, AccountsStoreError> =>
  Effect.gen(function* () {
    const transportsJson = yield* encodeTransports("completeRegistrationBatch", input.transports);
    yield* sql.batch([
      {
        sql: "INSERT INTO users (id, created_at) VALUES (?, ?)",
        params: [input.userId, input.nowMs],
      },
      {
        sql: "INSERT INTO devices (id, user_id, label, kind, created_at) VALUES (?, ?, ?, ?, ?)",
        params: [input.deviceId, input.userId, input.deviceLabel, "web", input.nowMs],
      },
      {
        sql: `INSERT INTO passkeys (id, user_id, public_key, counter, transports, device_label, created_at, user_verified)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          input.passkeyId,
          input.userId,
          input.publicKey,
          input.counter,
          transportsJson,
          input.deviceLabel,
          input.nowMs,
          input.userVerified ? 1 : 0,
        ],
      },
      {
        sql: `INSERT INTO sessions (token_hash, user_id, device_id, scope, created_at, expires_at, revoked_at, passkey_checked_at)
              VALUES (?, ?, ?, 'full', ?, ?, NULL, ?)`,
        params: [
          input.tokenHash,
          input.userId,
          input.deviceId,
          input.nowMs,
          input.expiresAt,
          input.nowMs,
        ],
      },
      {
        sql: `INSERT INTO security_events (id, user_id, kind, created_at, detail)
              VALUES (?, ?, ?, ?, ?)`,
        params: [
          input.securityEventId,
          input.userId,
          "passkey_registered",
          input.nowMs,
          input.deviceLabel,
        ],
      },
    ]);
  });

/** One accepted use of a passkey. */
interface PasskeyUse {
  readonly passkeyId: string;
  readonly newCounter: number;
  readonly userVerified: boolean;
  readonly nowMs: number;
}

/**
 * Stores a use of a passkey. The counter and the time of the last use never go
 * down, and a verified user never goes back to 0. Gives no row when the passkey
 * was removed after the check of its signature.
 */
const storePasskeyUse = (use: PasskeyUse): AccountsStatement => ({
  sql: `UPDATE passkeys
        SET counter = max(counter, ?), user_verified = max(user_verified, ?),
          last_used_at = max(coalesce(last_used_at, 0), ?)
        WHERE id = ?
        RETURNING id`,
  params: [use.newCounter, use.userVerified ? 1 : 0, use.nowMs, use.passkeyId],
});

/** The condition of a passkey that still exists. It takes the identifier of the passkey. */
const PASSKEY_EXISTS = "EXISTS (SELECT 1 FROM passkeys p WHERE p.id = ?)";

/**
 * Atomically stores the use of the passkey, records the device,
 * creates the session, and logs the login security event in one D1 `batch()`.
 * Gives `false` and stores nothing when the passkey was removed before the write.
 */
export const completeLoginBatch = (
  sql: AccountsSql,
  input: PasskeyUse & {
    readonly userId: string;
    readonly deviceId: string;
    readonly deviceLabel: string;
    readonly tokenHash: string;
    readonly expiresAt: number;
    /** The time of the sign-in when it counts as a passkey check, or `null`. */
    readonly passkeyCheckedAt: number | null;
    readonly securityEventId: string;
  },
): Effect.Effect<boolean, AccountsStoreError> =>
  Effect.map(
    sql.batch([
      storePasskeyUse(input),
      {
        sql: `INSERT INTO devices (id, user_id, label, kind, created_at)
            SELECT ?, ?, ?, ?, ? WHERE ${PASSKEY_EXISTS}`,
        params: [
          input.deviceId,
          input.userId,
          input.deviceLabel,
          "web",
          input.nowMs,
          input.passkeyId,
        ],
      },
      {
        sql: `INSERT INTO sessions (token_hash, user_id, device_id, scope, created_at, expires_at, revoked_at, passkey_checked_at)
            SELECT ?, ?, ?, 'full', ?, ?, NULL, ? WHERE ${PASSKEY_EXISTS}`,
        params: [
          input.tokenHash,
          input.userId,
          input.deviceId,
          input.nowMs,
          input.expiresAt,
          input.passkeyCheckedAt,
          input.passkeyId,
        ],
      },
      {
        sql: `INSERT INTO security_events (id, user_id, kind, created_at, detail)
            SELECT ?, ?, ?, ?, ? WHERE ${PASSKEY_EXISTS}`,
        params: [
          input.securityEventId,
          input.userId,
          "passkey_login",
          input.nowMs,
          input.deviceLabel,
          input.passkeyId,
        ],
      },
    ]),
    ([used = []]) => used.length > 0,
  );

/** The condition of an open full session. It takes the token hash and the time. */
const OPEN_FULL_SESSION = `token_hash = ? AND scope = 'full' AND revoked_at IS NULL AND expires_at > ?`;

/**
 * The condition of an open full session with a valid passkey check. A sensitive
 * write repeats it, because another request can end the check before the write.
 */
const CHECKED_SESSION = `${OPEN_FULL_SESSION} AND passkey_checked_at >= ?`;

/** The parameters of `CHECKED_SESSION`. */
const checkedSessionParams = (tokenHash: string, nowMs: number) => [
  tokenHash,
  nowMs,
  nowMs - PASSKEY_CHECK_LIFE_MS,
];

/**
 * Atomically stores the use of the passkey, logs the check, and stores its time
 * in the session. A session that ended before the write gets no check and no
 * event. A late write never moves the time back. Gives `false` and stores
 * nothing when the passkey was removed before the write.
 */
export const completeCheckBatch = (
  sql: AccountsSql,
  input: PasskeyUse & {
    readonly deviceLabel: string;
    readonly tokenHash: string;
    readonly securityEventId: string;
  },
): Effect.Effect<boolean, AccountsStoreError> =>
  Effect.map(
    sql.batch([
      storePasskeyUse(input),
      {
        sql: `INSERT INTO security_events (id, user_id, kind, created_at, detail)
            SELECT ?, user_id, 'passkey_check', ?, ? FROM sessions
            WHERE ${OPEN_FULL_SESSION} AND ${PASSKEY_EXISTS}`,
        params: [
          input.securityEventId,
          input.nowMs,
          input.deviceLabel,
          input.tokenHash,
          input.nowMs,
          input.passkeyId,
        ],
      },
      {
        sql: `UPDATE sessions SET passkey_checked_at = max(coalesce(passkey_checked_at, 0), ?)
            WHERE ${OPEN_FULL_SESSION} AND ${PASSKEY_EXISTS}`,
        params: [input.nowMs, input.tokenHash, input.nowMs, input.passkeyId],
      },
    ]),
    ([used = []]) => used.length > 0,
  );

const AccountPasskeyRow = Schema.Struct({
  id: Schema.String,
  device_label: Schema.String,
  created_at: Schema.Finite,
  last_used_at: Schema.NullOr(Schema.Finite),
});

const ACCOUNT_PASSKEY_COLUMNS = "id, device_label, created_at, last_used_at";

const decodeAccountPasskey = (
  operation: string,
  row: unknown,
): Effect.Effect<AccountPasskey, AccountsStoreError> =>
  Effect.map(decodeOne(AccountPasskeyRow, operation, row), (decoded) => ({
    id: decoded.id,
    label: decoded.device_label,
    createdAt: decoded.created_at,
    lastUsedAt: decoded.last_used_at,
  }));

/** The passkeys of a user, as the settings show them, oldest first. */
export const listAccountPasskeys = (
  sql: AccountsSql,
  userId: string,
): Effect.Effect<ReadonlyArray<AccountPasskey>, AccountsStoreError> =>
  Effect.flatMap(
    sql.query(
      `SELECT ${ACCOUNT_PASSKEY_COLUMNS} FROM passkeys WHERE user_id = ? ORDER BY created_at, id`,
      [userId],
    ),
    (rows) => Effect.forEach(rows, (row) => decodeAccountPasskey("listAccountPasskeys", row)),
  );

/**
 * Adds a passkey to the account of an open session, with one security event.
 * Gives `duplicate` when a passkey of any account has the identifier,
 * `signed-out` when the session ended before the write, and `unchecked` when its
 * passkey check ended before the write. These three store nothing.
 */
export const addPasskeyBatch = (
  sql: AccountsSql,
  input: {
    readonly passkeyId: string;
    readonly label: string;
    readonly publicKey: string;
    readonly counter: number;
    readonly transports: ReadonlyArray<string>;
    readonly userVerified: boolean;
    readonly tokenHash: string;
    readonly securityEventId: string;
    readonly nowMs: number;
  },
): Effect.Effect<AccountPasskey | "duplicate" | "signed-out" | "unchecked", AccountsStoreError> =>
  Effect.gen(function* () {
    const transportsJson = yield* encodeTransports("addPasskeyBatch", input.transports);
    const source = `FROM sessions WHERE ${CHECKED_SESSION}
      AND NOT EXISTS (SELECT 1 FROM passkeys p WHERE p.id = ?)`;
    const sourceParams = [...checkedSessionParams(input.tokenHash, input.nowMs), input.passkeyId];
    const [, added = [], known = [], open = []] = yield* sql.batch([
      {
        sql: `INSERT INTO security_events (id, user_id, kind, created_at, detail)
              SELECT ?, user_id, 'passkey_added', ?, ? ${source}`,
        params: [input.securityEventId, input.nowMs, input.label, ...sourceParams],
      },
      {
        sql: `INSERT INTO passkeys (id, user_id, public_key, counter, transports, device_label, created_at, user_verified)
              SELECT ?, user_id, ?, ?, ?, ?, ?, ? ${source}
              RETURNING ${ACCOUNT_PASSKEY_COLUMNS}`,
        params: [
          input.passkeyId,
          input.publicKey,
          input.counter,
          transportsJson,
          input.label,
          input.nowMs,
          input.userVerified ? 1 : 0,
          ...sourceParams,
        ],
      },
      { sql: "SELECT 1 FROM passkeys WHERE id = ?", params: [input.passkeyId] },
      {
        sql: `SELECT 1 FROM sessions WHERE ${OPEN_FULL_SESSION}`,
        params: [input.tokenHash, input.nowMs],
      },
    ]);
    const stored = Arr.head(added);
    if (Option.isSome(stored)) {
      return yield* decodeAccountPasskey("addPasskeyBatch", stored.value);
    }
    if (known.length > 0) {
      return "duplicate";
    }
    return open.length > 0 ? "unchecked" : "signed-out";
  });

/**
 * Renames a passkey of a user, with one security event for a new name. Gives
 * `null` when the user has no such passkey.
 */
export const renamePasskeyBatch = (
  sql: AccountsSql,
  input: {
    readonly userId: string;
    readonly passkeyId: string;
    readonly label: string;
    readonly securityEventId: string;
    readonly nowMs: number;
  },
): Effect.Effect<AccountPasskey | null, AccountsStoreError> =>
  Effect.gen(function* () {
    const [, renamed = []] = yield* sql.batch([
      {
        sql: `INSERT INTO security_events (id, user_id, kind, created_at, detail)
              SELECT ?, user_id, 'passkey_renamed', ?, ? FROM passkeys
              WHERE id = ? AND user_id = ? AND device_label <> ?`,
        params: [
          input.securityEventId,
          input.nowMs,
          input.label,
          input.passkeyId,
          input.userId,
          input.label,
        ],
      },
      {
        sql: `UPDATE passkeys SET device_label = ? WHERE id = ? AND user_id = ?
              RETURNING ${ACCOUNT_PASSKEY_COLUMNS}`,
        params: [input.label, input.passkeyId, input.userId],
      },
    ]);
    const row = Arr.head(renamed);
    return Option.isNone(row) ? null : yield* decodeAccountPasskey("renamePasskeyBatch", row.value);
  });

/**
 * Removes a passkey of a user, with one security event. The count of the
 * passkeys is part of the statements, so two removals at the same time cannot
 * take the last one. The other sessions of the user lose their passkey check, so
 * a lost device cannot add a passkey after the removal of its own. Gives
 * `unchecked` when the check of the asking session ended before the write.
 */
export const removePasskeyBatch = (
  sql: AccountsSql,
  input: {
    readonly userId: string;
    readonly passkeyId: string;
    /** The session that asks for the removal. It keeps its passkey check. */
    readonly tokenHash: string;
    readonly securityEventId: string;
    readonly nowMs: number;
  },
): Effect.Effect<"removed" | "last" | "missing" | "unchecked", AccountsStoreError> =>
  Effect.gen(function* () {
    const removable = `id = ? AND user_id = ?
      AND (SELECT count(*) FROM passkeys o WHERE o.user_id = passkeys.user_id) > 1
      AND EXISTS (SELECT 1 FROM sessions WHERE ${CHECKED_SESSION})`;
    const checkedParams = checkedSessionParams(input.tokenHash, input.nowMs);
    const removableParams = [input.passkeyId, input.userId, ...checkedParams];
    const [, , removed = [], left = [], checked = []] = yield* sql.batch([
      {
        sql: `INSERT INTO security_events (id, user_id, kind, created_at, detail)
              SELECT ?, user_id, 'passkey_removed', ?, device_label FROM passkeys WHERE ${removable}`,
        params: [input.securityEventId, input.nowMs, ...removableParams],
      },
      {
        sql: `UPDATE sessions SET passkey_checked_at = NULL
              WHERE user_id = ? AND token_hash <> ?
                AND EXISTS (SELECT 1 FROM passkeys WHERE ${removable})`,
        params: [input.userId, input.tokenHash, ...removableParams],
      },
      {
        sql: `DELETE FROM passkeys WHERE ${removable} RETURNING id`,
        params: removableParams,
      },
      {
        sql: "SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?",
        params: [input.passkeyId, input.userId],
      },
      { sql: `SELECT 1 FROM sessions WHERE ${CHECKED_SESSION}`, params: checkedParams },
    ]);
    if (removed.length > 0) {
      return "removed";
    }
    if (left.length === 0) {
      return "missing";
    }
    return checked.length > 0 ? "last" : "unchecked";
  });

const PasskeyDescriptorRow = Schema.Struct({
  id: Schema.String,
  transports: Schema.String,
  user_verified: Schema.Literals([0, 1]),
});

/** The passkeys of a user, as the options of a WebAuthn request need them. */
export const listPasskeyDescriptors = (
  sql: AccountsSql,
  userId: string,
): Effect.Effect<
  ReadonlyArray<Pick<StoredPasskey, "id" | "transports" | "hasVerifiedUser">>,
  AccountsStoreError
> =>
  Effect.gen(function* () {
    const rows = yield* sql.query(
      "SELECT id, transports, user_verified FROM passkeys WHERE user_id = ? ORDER BY created_at",
      [userId],
    );
    return yield* Effect.forEach(rows, (raw) =>
      Effect.gen(function* () {
        const row = yield* decodeOne(PasskeyDescriptorRow, "listPasskeyDescriptors", raw);
        const transports = yield* decodeOne(
          StringArrayJson,
          "listPasskeyDescriptors.transports",
          row.transports,
        );
        return { id: row.id, transports, hasVerifiedUser: row.user_verified === 1 };
      }),
    );
  });

export const findPasskeyById = (
  sql: AccountsSql,
  passkeyId: string,
): Effect.Effect<StoredPasskey | null, AccountsStoreError> =>
  Effect.gen(function* () {
    const rows = yield* sql.query(
      "SELECT id, user_id, public_key, counter, transports, device_label, created_at, user_verified FROM passkeys WHERE id = ?",
      [passkeyId],
    );
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return null;
    }
    const decoded = yield* decodeOne(PasskeyRow, "findPasskeyById", first.value);
    const transports = yield* decodeOne(
      StringArrayJson,
      "findPasskeyById.transports",
      decoded.transports,
    );
    return {
      id: decoded.id,
      userId: decoded.user_id,
      publicKey: decoded.public_key,
      counter: decoded.counter,
      transports,
      deviceLabel: decoded.device_label,
      createdAt: decoded.created_at,
      hasVerifiedUser: decoded.user_verified === 1,
    };
  });

/**
 * The unrevoked, unexpired session with `tokenHash`, or `null`. A session of
 * an account that the purge claimed is never active, also when the login
 * came after the claim.
 */
export const findActiveSession = (
  sql: AccountsSql,
  tokenHash: string,
  nowMs: number,
): Effect.Effect<StoredSession | null, AccountsStoreError> =>
  Effect.gen(function* () {
    const rows = yield* sql.query(
      `SELECT token_hash, user_id, device_id, scope, created_at, expires_at, passkey_checked_at,
         EXISTS (
           SELECT 1 FROM account_deletion_queue q WHERE q.user_id = sessions.user_id
         ) AS deletion_queued
       FROM sessions
       WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?
         AND NOT EXISTS (
           SELECT 1 FROM account_deletion_queue q
           WHERE q.user_id = sessions.user_id AND q.status = 'purging'
         )`,
      [tokenHash, nowMs],
    );
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return null;
    }
    const decoded = yield* decodeOne(SessionRow, "findActiveSession", first.value);
    return {
      tokenHash: decoded.token_hash,
      userId: decoded.user_id,
      deviceId: decoded.device_id,
      scope: decoded.scope,
      createdAt: decoded.created_at,
      expiresAt: decoded.expires_at,
      passkeyCheckedAt: decoded.passkey_checked_at,
      deletionQueued: decoded.deletion_queued === 1,
    };
  });

/**
 * Moves the end of a session to `expiresAt` in one statement. The conditions
 * hold at the time of the write, so it changes nothing when:
 *
 * - the session was revoked or purged, or reached its end, by the clock of the
 *   Worker (`nowMs`) or by the clock of the database, which also counts the
 *   time that the statement waited;
 * - another request already moved the end, or moved it further;
 * - the account waits for its deletion.
 */
export const extendSession = (
  sql: AccountsSql,
  input: { readonly tokenHash: string; readonly expiresAt: number; readonly nowMs: number },
): Effect.Effect<void, AccountsStoreError> =>
  sql.execute(
    `UPDATE sessions
     SET expires_at = ?
     WHERE token_hash = ?
       AND revoked_at IS NULL
       AND expires_at > max(?, CAST(unixepoch('subsec') * 1000 AS INTEGER))
       AND expires_at < ?
       AND NOT EXISTS (
         SELECT 1 FROM account_deletion_queue q WHERE q.user_id = sessions.user_id
       )`,
    [input.expiresAt, input.tokenHash, input.nowMs, input.expiresAt - EXTENSION_STEP_MS],
  );

export const revokeSessionBatch = (
  sql: AccountsSql,
  input: {
    readonly tokenHash: string;
    readonly userId: string;
    readonly securityEventId: string;
    readonly nowMs: number;
  },
): Effect.Effect<void, AccountsStoreError> => {
  const open = "token_hash = ? AND user_id = ? AND revoked_at IS NULL";
  const params = [input.tokenHash, input.userId];
  return Effect.asVoid(
    sql.batch([
      {
        sql: `INSERT INTO security_events (id, user_id, kind, created_at, detail)
              SELECT ?, user_id, 'session_logout', ?, 'logout' FROM sessions WHERE ${open}`,
        params: [input.securityEventId, input.nowMs, ...params],
      },
      { sql: `UPDATE sessions SET revoked_at = ? WHERE ${open}`, params: [input.nowMs, ...params] },
    ]),
  );
};

export const pruneExpiredWatchLinkCodes = (
  sql: AccountsSql,
  nowMs: number,
): Effect.Effect<void, AccountsStoreError> =>
  sql.execute("DELETE FROM watch_link_codes WHERE expires_at <= ?", [nowMs]);

/** The time that a rate limit row stays. It is longer than the window of each limit. */
const RATE_LIMIT_ROW_MS = 60 * 60 * 1000;

/**
 * Deletes the challenges and the pairing codes that nobody used in time, and
 * the counters of old rate limits. A caller without a session writes these
 * rows, so nothing else removes them.
 */
export const pruneExpiredRows = (
  sql: AccountsSql,
  nowMs: number,
): Effect.Effect<void, AccountsStoreError> =>
  Effect.asVoid(
    sql.batch([
      { sql: "DELETE FROM webauthn_challenges WHERE expires_at <= ?", params: [nowMs] },
      { sql: "DELETE FROM watch_link_codes WHERE expires_at <= ?", params: [nowMs] },
      {
        sql: "DELETE FROM rate_limits WHERE window_start <= ?",
        params: [nowMs - RATE_LIMIT_ROW_MS],
      },
    ]),
  );

/** The rate limit bucket of the passkey checks of a user. The purge of the account deletes it. */
export const passkeyCheckBucket = (userId: string): string => `passkey-check:user:${userId}`;

const RateLimitCountRow = Schema.Struct({
  count: Schema.Int,
});

/**
 * Atomically increments a fixed-window rate limit counter in D1 and returns
 * whether the request is within `maxRequests` for the current window.
 */
export const consumeRateLimitBucket = (
  sql: AccountsSql,
  input: {
    readonly key: string;
    readonly nowMs: number;
    readonly windowMs: number;
    readonly maxRequests: number;
  },
): Effect.Effect<boolean, AccountsStoreError> =>
  Effect.gen(function* () {
    const rows = yield* sql.query(
      `INSERT INTO rate_limits (bucket_key, window_start, count)
       VALUES (?, ?, 1)
       ON CONFLICT(bucket_key) DO UPDATE SET
         count = CASE WHEN window_start + ? <= ? THEN 1 ELSE count + 1 END,
         window_start = CASE WHEN window_start + ? <= ? THEN ? ELSE window_start END
       RETURNING count`,
      [
        input.key,
        input.nowMs,
        input.windowMs,
        input.nowMs,
        input.windowMs,
        input.nowMs,
        input.nowMs,
      ],
    );
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return false;
    }
    const decoded = yield* decodeOne(RateLimitCountRow, "consumeRateLimitBucket", first.value);
    return decoded.count <= input.maxRequests;
  });

export const insertWatchLinkCode = (
  sql: AccountsSql,
  input: {
    readonly code: string;
    readonly pollSecretHash: string;
    readonly deviceLabel: string;
    readonly createdAt: number;
    readonly expiresAt: number;
  },
): Effect.Effect<void, AccountsStoreError> =>
  sql.execute(
    `INSERT INTO watch_link_codes (
      code, poll_secret_hash, device_label, status, user_id,
      session_token_hash, handoff_token, created_at, expires_at
    ) VALUES (?, ?, ?, 'pending', NULL, NULL, NULL, ?, ?)`,
    [input.code, input.pollSecretHash, input.deviceLabel, input.createdAt, input.expiresAt],
  );

/**
 * Claims a pending watch link code: one batch stores the watch device, its
 * `'watch'`-scoped session and the security event, and then gives the token
 * to the code. A poll never gets a token without a session. Each statement
 * needs the pending code, so of two claims at the same time only the first
 * one stores something. Gives `null` for a code that is not pending.
 */
export const claimWatchLinkCode = (
  sql: AccountsSql,
  input: {
    readonly code: string;
    readonly userId: string;
    readonly deviceId: string;
    readonly deviceLabel: string | undefined;
    readonly sessionToken: string;
    readonly sessionTokenHash: string;
    readonly sessionExpiresAt: number;
    readonly securityEventId: string;
    readonly nowMs: number;
  },
): Effect.Effect<
  { readonly deviceId: string; readonly deviceLabel: string; readonly expiresAt: number } | null,
  AccountsStoreError
> =>
  Effect.gen(function* () {
    const pendingCode =
      "FROM watch_link_codes WHERE code = ? AND status = 'pending' AND expires_at > ?";
    const pendingParams = [input.code, input.nowMs];
    const label = input.deviceLabel ?? null;
    const results = yield* sql.batch([
      {
        sql: `INSERT INTO devices (id, user_id, label, kind, created_at)
              SELECT ?, ?, coalesce(?, device_label), 'watch', ? ${pendingCode}`,
        params: [input.deviceId, input.userId, label, input.nowMs, ...pendingParams],
      },
      {
        sql: `INSERT INTO sessions (token_hash, user_id, device_id, scope, created_at, expires_at, revoked_at)
              SELECT ?, ?, ?, 'watch', ?, ?, NULL ${pendingCode}`,
        params: [
          input.sessionTokenHash,
          input.userId,
          input.deviceId,
          input.nowMs,
          input.sessionExpiresAt,
          ...pendingParams,
        ],
      },
      {
        sql: `INSERT INTO security_events (id, user_id, kind, created_at, detail)
              SELECT ?, ?, 'watch_code_claimed', ?, coalesce(?, device_label) ${pendingCode}`,
        params: [input.securityEventId, input.userId, input.nowMs, label, ...pendingParams],
      },
      {
        sql: `UPDATE watch_link_codes
              SET status = 'claimed', user_id = ?, session_token_hash = ?, handoff_token = ?
              WHERE code = ? AND status = 'pending' AND expires_at > ?`,
        params: [input.userId, input.sessionTokenHash, input.sessionToken, ...pendingParams],
      },
      // Only the claim that won stored its device. Reading inside the batch avoids a post-commit query.
      {
        sql: "SELECT label FROM devices WHERE id = ?",
        params: [input.deviceId],
      },
    ]);
    const stored = Option.flatMap(Arr.last(results), Arr.head);
    if (Option.isNone(stored)) {
      return null;
    }
    const { label: deviceLabel } = yield* decodeOne(
      ClaimedDeviceRow,
      "claimWatchLinkCode",
      stored.value,
    );
    return { deviceId: input.deviceId, deviceLabel, expiresAt: input.sessionExpiresAt };
  });

type WatchPollLookupResult =
  | { readonly status: "pending" }
  | { readonly status: "claimed"; readonly sessionToken: string; readonly userId: string }
  | null;

/**
 * Atomically delivers a claimed watch session token exactly once using
 * `DELETE ... RETURNING`, or reports `pending` while the code waits for its
 * claim or its delivery. A claim can land after the DELETE. The row then stays,
 * and the next poll delivers the token.
 */
export const pollWatchLinkCode = (
  sql: AccountsSql,
  input: {
    readonly code: string;
    readonly pollSecretHash: string;
    readonly nowMs: number;
  },
): Effect.Effect<WatchPollLookupResult, AccountsStoreError> =>
  Effect.gen(function* () {
    const deliveredRows = yield* sql.query(
      `DELETE FROM watch_link_codes
       WHERE code = ?
         AND poll_secret_hash = ?
         AND status = 'claimed'
         AND handoff_token IS NOT NULL
         AND expires_at > ?
         AND user_id IS NOT NULL
       RETURNING handoff_token, user_id`,
      [input.code, input.pollSecretHash, input.nowMs],
    );
    const delivered = Arr.head(deliveredRows);
    if (Option.isSome(delivered)) {
      const row = yield* decodeOne(
        DeliveredWatchTokenRow,
        "pollWatchLinkCode.delivered",
        delivered.value,
      );
      return { status: "claimed", sessionToken: row.handoff_token, userId: row.user_id };
    }

    const waitingRows = yield* sql.query(
      `SELECT expires_at
       FROM watch_link_codes
       WHERE code = ? AND poll_secret_hash = ?`,
      [input.code, input.pollSecretHash],
    );
    const waiting = Arr.head(waitingRows);
    if (Option.isNone(waiting)) {
      return null;
    }
    const row = yield* decodeOne(WaitingWatchCodeRow, "pollWatchLinkCode.waiting", waiting.value);
    return row.expires_at > input.nowMs ? { status: "pending" } : null;
  });

const ActiveUserSessionRow = Schema.Struct({
  token_hash: Schema.String,
  device_id: Schema.String,
  label: Schema.String,
  scope: SessionScope,
  created_at: Schema.Finite,
  expires_at: Schema.Finite,
});

interface ActiveUserSession {
  readonly tokenHash: string;
  readonly deviceId: string;
  readonly label: string;
  readonly scope: SessionScope;
  readonly createdAt: number;
  readonly expiresAt: number;
}

const RevokedDeviceRow = Schema.Struct({
  device_id: Schema.String,
});

/** Lists all active (unrevoked, unexpired) sessions and watch credentials for a user. */
export const listActiveSessionsForUser = (
  sql: AccountsSql,
  userId: string,
  nowMs: number,
): Effect.Effect<ReadonlyArray<ActiveUserSession>, AccountsStoreError> =>
  Effect.gen(function* () {
    const rows = yield* sql.query(
      `SELECT s.token_hash, s.device_id, d.label, s.scope, s.created_at, s.expires_at
       FROM sessions s
       JOIN devices d ON d.id = s.device_id
       WHERE s.user_id = ? AND s.revoked_at IS NULL AND s.expires_at > ?
       ORDER BY s.created_at DESC`,
      [userId, nowMs],
    );
    return yield* Effect.forEach(rows, (raw) =>
      Effect.map(decodeOne(ActiveUserSessionRow, "listActiveSessionsForUser", raw), (row) => ({
        tokenHash: row.token_hash,
        deviceId: row.device_id,
        label: row.label,
        scope: row.scope,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
      })),
    );
  });

/** Revokes a single active session identified by `deviceId` for `userId`. Returns whether a row was revoked. */
export const revokeUserSessionByDeviceId = (
  sql: AccountsSql,
  input: {
    readonly userId: string;
    readonly deviceId: string;
    readonly securityEventId: string;
    readonly nowMs: number;
  },
): Effect.Effect<boolean, AccountsStoreError> =>
  Effect.gen(function* () {
    const active = "user_id = ? AND device_id = ? AND revoked_at IS NULL AND expires_at > ?";
    const params = [input.userId, input.deviceId, input.nowMs];
    const [, revoked = []] = yield* sql.batch([
      {
        sql: `INSERT INTO security_events (id, user_id, kind, created_at, detail)
              SELECT ?, user_id, 'session_revoked', ?, device_id FROM sessions WHERE ${active} LIMIT 1`,
        params: [input.securityEventId, input.nowMs, ...params],
      },
      {
        sql: `UPDATE sessions SET revoked_at = ? WHERE ${active} RETURNING device_id`,
        params: [input.nowMs, ...params],
      },
    ]);
    const first = Arr.head(revoked);
    if (Option.isNone(first)) return false;
    yield* decodeOne(RevokedDeviceRow, "revokeUserSessionByDeviceId", first.value);
    return true;
  });

/**
 * Revokes all watch credentials and all non-current sessions for `userId`,
 * deletes pending watch link codes, and records an audit event.
 */
export const revokeNonCurrentAndWatchSessions = (
  sql: AccountsSql,
  input: {
    readonly userId: string;
    readonly currentTokenHash: string;
    readonly securityEventId: string;
    readonly nowMs: number;
  },
): Effect.Effect<void, AccountsStoreError> =>
  Effect.asVoid(
    sql.batch([
      {
        sql: `UPDATE sessions
            SET revoked_at = ?
            WHERE user_id = ?
              AND revoked_at IS NULL
              AND (token_hash != ? OR scope = 'watch')`,
        params: [input.nowMs, input.userId, input.currentTokenHash],
      },
      {
        sql: "DELETE FROM watch_link_codes WHERE user_id = ?",
        params: [input.userId],
      },
      {
        sql: `INSERT INTO security_events (id, user_id, kind, created_at, detail)
            VALUES (?, ?, 'account_deletion_scheduled', ?, 'revoked_non_current_and_watch')`,
        params: [input.securityEventId, input.userId, input.nowMs],
      },
    ]),
  );

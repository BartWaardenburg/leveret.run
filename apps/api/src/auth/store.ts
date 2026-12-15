/**
 * Cloud-agnostic D1 accounts database queries for passkeys, sessions,
 * devices, WebAuthn challenges, and append-only security events (ADR 0009).
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export type AccountsParam = string | number | null;
type AccountsRow = Readonly<Record<string, unknown>>;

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
}

const ChallengeRow = Schema.Struct({
  id: Schema.String,
  challenge: Schema.String,
  kind: Schema.String,
  user_id: Schema.NullOr(Schema.String),
  expires_at: Schema.Finite,
});

type StoredChallenge = typeof ChallengeRow.Type;

const PasskeyRow = Schema.Struct({
  id: Schema.String,
  user_id: Schema.String,
  public_key: Schema.String,
  counter: Schema.Finite,
  transports: Schema.String,
  device_label: Schema.String,
  created_at: Schema.Finite,
});

interface StoredPasskey {
  readonly id: string;
  readonly userId: string;
  readonly publicKey: string;
  readonly counter: number;
  readonly transports: ReadonlyArray<string>;
  readonly deviceLabel: string;
  readonly createdAt: number;
}

const SessionRow = Schema.Struct({
  token_hash: Schema.String,
  user_id: Schema.String,
  device_id: Schema.String,
  created_at: Schema.Finite,
  expires_at: Schema.Finite,
  revoked_at: Schema.NullOr(Schema.Finite),
});

interface StoredSession {
  readonly tokenHash: string;
  readonly userId: string;
  readonly deviceId: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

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

export const insertChallenge = (
  sql: AccountsSql,
  input: {
    readonly id: string;
    readonly challenge: string;
    readonly kind: "register" | "login";
    readonly userId: string | null;
    readonly expiresAt: number;
  },
): Effect.Effect<void, AccountsStoreError> =>
  sql.execute(
    "INSERT INTO webauthn_challenges (id, challenge, kind, user_id, expires_at) VALUES (?, ?, ?, ?, ?)",
    [input.id, input.challenge, input.kind, input.userId, input.expiresAt],
  );

/** Reads and deletes a challenge once; returns `null` if missing, wrong kind, or expired. */
export const consumeChallenge = (
  sql: AccountsSql,
  id: string,
  kind: "register" | "login",
  nowMs: number,
): Effect.Effect<StoredChallenge | null, AccountsStoreError> =>
  Effect.gen(function* () {
    const rows = yield* sql.query(
      "SELECT id, challenge, kind, user_id, expires_at FROM webauthn_challenges WHERE id = ?",
      [id],
    );
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return null;
    }
    yield* sql.execute("DELETE FROM webauthn_challenges WHERE id = ?", [id]);
    const decoded = yield* decodeOne(ChallengeRow, "consumeChallenge", first.value);
    if (decoded.kind !== kind || decoded.expires_at <= nowMs) {
      return null;
    }
    return decoded;
  });

export const createUserWithPasskey = (
  sql: AccountsSql,
  input: {
    readonly userId: string;
    readonly deviceId: string;
    readonly deviceLabel: string;
    readonly passkeyId: string;
    readonly publicKey: string;
    readonly counter: number;
    readonly transports: ReadonlyArray<string>;
    readonly nowMs: number;
  },
): Effect.Effect<void, AccountsStoreError> =>
  Effect.gen(function* () {
    const transportsJson = yield* Schema.encodeUnknownEffect(StringArrayJson)(
      input.transports,
    ).pipe(
      Effect.mapError(
        (error) =>
          new AccountsStoreError({
            operation: "createUserWithPasskey.transports",
            message: String(error),
          }),
      ),
    );
    yield* sql.execute("INSERT INTO users (id, created_at) VALUES (?, ?)", [
      input.userId,
      input.nowMs,
    ]);
    yield* sql.execute(
      "INSERT INTO devices (id, user_id, label, kind, created_at) VALUES (?, ?, ?, ?, ?)",
      [input.deviceId, input.userId, input.deviceLabel, "web", input.nowMs],
    );
    yield* sql.execute(
      `INSERT INTO passkeys (id, user_id, public_key, counter, transports, device_label, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        input.passkeyId,
        input.userId,
        input.publicKey,
        input.counter,
        transportsJson,
        input.deviceLabel,
        input.nowMs,
      ],
    );
  });

export const findPasskeyById = (
  sql: AccountsSql,
  passkeyId: string,
): Effect.Effect<StoredPasskey | null, AccountsStoreError> =>
  Effect.gen(function* () {
    const rows = yield* sql.query(
      "SELECT id, user_id, public_key, counter, transports, device_label, created_at FROM passkeys WHERE id = ?",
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
    };
  });

export const updatePasskeyCounter = (
  sql: AccountsSql,
  passkeyId: string,
  counter: number,
): Effect.Effect<void, AccountsStoreError> =>
  sql.execute("UPDATE passkeys SET counter = ? WHERE id = ?", [counter, passkeyId]);

export const createDevice = (
  sql: AccountsSql,
  input: {
    readonly id: string;
    readonly userId: string;
    readonly label: string;
    readonly kind: string;
    readonly createdAt: number;
  },
): Effect.Effect<void, AccountsStoreError> =>
  sql.execute("INSERT INTO devices (id, user_id, label, kind, created_at) VALUES (?, ?, ?, ?, ?)", [
    input.id,
    input.userId,
    input.label,
    input.kind,
    input.createdAt,
  ]);

export const createSession = (
  sql: AccountsSql,
  input: {
    readonly tokenHash: string;
    readonly userId: string;
    readonly deviceId: string;
    readonly createdAt: number;
    readonly expiresAt: number;
  },
): Effect.Effect<void, AccountsStoreError> =>
  sql.execute(
    "INSERT INTO sessions (token_hash, user_id, device_id, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)",
    [input.tokenHash, input.userId, input.deviceId, input.createdAt, input.expiresAt],
  );

export const findActiveSession = (
  sql: AccountsSql,
  tokenHash: string,
  nowMs: number,
): Effect.Effect<StoredSession | null, AccountsStoreError> =>
  Effect.gen(function* () {
    const rows = yield* sql.query(
      `SELECT token_hash, user_id, device_id, created_at, expires_at, revoked_at
       FROM sessions
       WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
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
      createdAt: decoded.created_at,
      expiresAt: decoded.expires_at,
    };
  });

export const revokeSession = (
  sql: AccountsSql,
  tokenHash: string,
  nowMs: number,
): Effect.Effect<void, AccountsStoreError> =>
  sql.execute("UPDATE sessions SET revoked_at = ? WHERE token_hash = ?", [nowMs, tokenHash]);

export const appendSecurityEvent = (
  sql: AccountsSql,
  input: {
    readonly id: string;
    readonly userId: string;
    readonly kind: string;
    readonly createdAt: number;
    readonly detail: string;
  },
): Effect.Effect<void, AccountsStoreError> =>
  sql.execute(
    "INSERT INTO security_events (id, user_id, kind, created_at, detail) VALUES (?, ?, ?, ?, ?)",
    [input.id, input.userId, input.kind, input.createdAt, input.detail],
  );

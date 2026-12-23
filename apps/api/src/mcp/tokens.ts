/**
 * MCP access tokens in the D1 accounts database. A token is `lvr_mcp_` and
 * 32 hex characters. The database keeps only its SHA-256 hash and the first
 * 12 characters, so the plaintext leaves the API one time, in the create
 * response. Each tool call adds a row to `mcp_audit`.
 */
import { ConflictError, InternalError } from "@leveret/contract/Errors";
import {
  MCP_TOKEN_PREFIX,
  type McpAuditEntry,
  McpAuditOutcome,
  McpScope,
  type McpToken,
} from "@leveret/contract/Mcp";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { randomId, sha256HexString } from "../auth/crypto.ts";
import type { AccountsSql } from "../auth/store.ts";

/** The number of audit rows that `GET /account/mcp-tokens` returns. */
const MCP_AUDIT_LIMIT = 50;

/** The length of the stored token prefix: `lvr_mcp_` and four hex characters. */
const PREFIX_LENGTH = MCP_TOKEN_PREFIX.length + 4;

/** The user and the scopes of a verified token. */
export interface McpPrincipal {
  readonly tokenId: string;
  readonly userId: string;
  readonly scopes: ReadonlyArray<McpScope>;
}

/** MCP token storage for the account endpoints and the `/mcp` endpoint. */
export interface McpTokenService {
  readonly list: (userId: string) => Effect.Effect<
    {
      readonly tokens: ReadonlyArray<McpToken>;
      readonly audit: ReadonlyArray<McpAuditEntry>;
    },
    InternalError
  >;
  /** Creates a token. An identifier that is in use conflicts: the text of its token is gone. */
  readonly create: (
    userId: string,
    label: string,
    scopes: ReadonlyArray<McpScope>,
    clientId?: string,
  ) => Effect.Effect<
    { readonly token: McpToken; readonly plaintext: string },
    ConflictError | InternalError
  >;
  readonly revoke: (
    userId: string,
    tokenId: string,
  ) => Effect.Effect<McpToken | null, InternalError>;
  readonly revokeAll: (userId: string) => Effect.Effect<void, InternalError>;
  readonly verify: (plaintext: string) => Effect.Effect<McpPrincipal | null, InternalError>;
  readonly recordCall: (
    principal: McpPrincipal,
    tool: string,
    outcome: McpAuditOutcome,
  ) => Effect.Effect<void, InternalError>;
}

const ScopesJson = Schema.fromJsonString(Schema.Array(McpScope));

const TokenRow = Schema.Struct({
  id: Schema.String,
  user_id: Schema.String,
  label: Schema.String,
  prefix: Schema.String,
  scopes: ScopesJson,
  created_at: Schema.Finite,
  last_used_at: Schema.NullOr(Schema.Finite),
  revoked_at: Schema.NullOr(Schema.Finite),
});

type TokenRow = typeof TokenRow.Type;

const AuditRow = Schema.Struct({
  id: Schema.String,
  token_id: Schema.String,
  label: Schema.NullOr(Schema.String),
  tool: Schema.String,
  outcome: McpAuditOutcome,
  created_at: Schema.Finite,
});

const TOKEN_COLUMNS = "id, user_id, label, prefix, scopes, created_at, last_used_at, revoked_at";

const toInternal = (error: unknown): InternalError =>
  Schema.is(InternalError)(error) ? error : new InternalError({ message: String(error) });

const decodeAll = <S extends Schema.Decoder<unknown, never>>(
  schema: S,
  rows: ReadonlyArray<unknown>,
): Effect.Effect<ReadonlyArray<S["Type"]>, InternalError> =>
  Effect.forEach(rows, (row) =>
    Schema.decodeUnknownEffect(schema)(row).pipe(Effect.mapError(toInternal)),
  );

const toToken = (row: TokenRow): McpToken => ({
  id: row.id,
  label: row.label,
  prefix: row.prefix,
  scopes: row.scopes,
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
  revokedAt: row.revoked_at,
});

/** `true` when `value` has the form of an MCP token. */
const isMcpTokenText = (value: string): boolean => /^lvr_mcp_[0-9a-f]{32}$/u.test(value);

/** Builds the MCP token service on the accounts database. */
export const makeMcpTokenService = (sql: AccountsSql): McpTokenService => {
  const tokenById = (
    userId: string,
    tokenId: string,
  ): Effect.Effect<TokenRow | null, InternalError> =>
    Effect.gen(function* () {
      const rows = yield* sql
        .query(`SELECT ${TOKEN_COLUMNS} FROM mcp_tokens WHERE id = ? AND user_id = ?`, [
          tokenId,
          userId,
        ])
        .pipe(Effect.mapError(toInternal));
      const [row] = yield* decodeAll(TokenRow, rows);
      return row ?? null;
    });

  /** The error of a refused insert: a conflict when a token has the identifier. */
  const createFailure = (
    id: string,
    error: unknown,
  ): Effect.Effect<never, ConflictError | InternalError> =>
    Effect.gen(function* () {
      const rows = yield* sql
        .query("SELECT id FROM mcp_tokens WHERE id = ?", [id])
        .pipe(Effect.mapError(toInternal));
      return yield* rows.length === 0
        ? toInternal(error)
        : new ConflictError({ message: `MCP token ${id} exists. The API cannot repeat its text.` });
    });

  return {
    list: (userId) =>
      Effect.gen(function* () {
        const tokenRows = yield* sql
          .query(
            `SELECT ${TOKEN_COLUMNS} FROM mcp_tokens WHERE user_id = ? ORDER BY created_at DESC`,
            [userId],
          )
          .pipe(Effect.mapError(toInternal));
        const auditRows = yield* sql
          .query(
            `SELECT a.id, a.token_id, t.label, a.tool, a.outcome, a.created_at
             FROM mcp_audit a LEFT JOIN mcp_tokens t ON t.id = a.token_id
             WHERE a.user_id = ?
             ORDER BY a.created_at DESC, a.id DESC
             LIMIT ?`,
            [userId, MCP_AUDIT_LIMIT],
          )
          .pipe(Effect.mapError(toInternal));
        const tokens = yield* decodeAll(TokenRow, tokenRows);
        const audit = yield* decodeAll(AuditRow, auditRows);
        return {
          tokens: Arr.map(tokens, toToken),
          audit: Arr.map(audit, (row) => ({
            id: row.id,
            tokenId: row.token_id,
            tokenLabel: row.label ?? "",
            tool: row.tool,
            outcome: row.outcome,
            createdAt: row.created_at,
          })),
        };
      }),

    create: (userId, label, scopes, clientId) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const plaintext = `${MCP_TOKEN_PREFIX}${randomId()}`;
        const tokenHash = yield* sha256HexString(plaintext).pipe(Effect.mapError(toInternal));
        const id = clientId ?? `mcp_${Str.slice(0, 16)(randomId())}`;
        const uniqueScopes = Arr.dedupe(scopes);
        const scopesJson = yield* Schema.encodeUnknownEffect(ScopesJson)(uniqueScopes).pipe(
          Effect.mapError(toInternal),
        );
        const prefix = Str.slice(0, PREFIX_LENGTH)(plaintext);
        yield* sql
          .batch([
            {
              sql: `INSERT INTO mcp_tokens (id, user_id, label, token_hash, prefix, scopes, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)`,
              params: [id, userId, label, tokenHash, prefix, scopesJson, nowMs],
            },
            {
              sql: `INSERT INTO security_events (id, user_id, kind, created_at, detail)
                    VALUES (?, ?, 'mcp_token_created', ?, ?)`,
              params: [randomId(), userId, nowMs, id],
            },
          ])
          .pipe(Effect.catch((error) => createFailure(id, error)));
        return {
          plaintext,
          token: {
            id,
            label,
            prefix,
            scopes: uniqueScopes,
            createdAt: nowMs,
            lastUsedAt: null,
            revokedAt: null,
          },
        };
      }),

    revoke: (userId, tokenId) =>
      Effect.gen(function* () {
        const existing = yield* tokenById(userId, tokenId);
        if (existing === null) {
          return null;
        }
        if (existing.revoked_at !== null) {
          return toToken(existing);
        }
        const nowMs = yield* Clock.currentTimeMillis;
        yield* sql
          .batch([
            {
              sql: "UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
              params: [nowMs, tokenId, userId],
            },
            {
              sql: `INSERT INTO security_events (id, user_id, kind, created_at, detail)
                    VALUES (?, ?, 'mcp_token_revoked', ?, ?)`,
              params: [randomId(), userId, nowMs, tokenId],
            },
          ])
          .pipe(Effect.mapError(toInternal));
        return toToken({ ...existing, revoked_at: nowMs });
      }),

    revokeAll: (userId) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        yield* sql
          .execute(
            "UPDATE mcp_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
            [nowMs, userId],
          )
          .pipe(Effect.mapError(toInternal));
      }),

    verify: (plaintext) =>
      Effect.gen(function* () {
        if (!isMcpTokenText(plaintext)) {
          return null;
        }
        const tokenHash = yield* sha256HexString(plaintext).pipe(Effect.mapError(toInternal));
        const rows = yield* sql
          .query(
            `SELECT ${TOKEN_COLUMNS} FROM mcp_tokens WHERE token_hash = ? AND revoked_at IS NULL`,
            [tokenHash],
          )
          .pipe(Effect.mapError(toInternal));
        const row = Arr.head(yield* decodeAll(TokenRow, rows));
        if (Option.isNone(row)) {
          return null;
        }
        const nowMs = yield* Clock.currentTimeMillis;
        yield* sql
          .execute("UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?", [nowMs, row.value.id])
          .pipe(Effect.mapError(toInternal));
        return { tokenId: row.value.id, userId: row.value.user_id, scopes: row.value.scopes };
      }),

    recordCall: (principal, tool, outcome) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        yield* sql
          .execute(
            `INSERT INTO mcp_audit (id, user_id, token_id, tool, outcome, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [randomId(), principal.userId, principal.tokenId, tool, outcome, nowMs],
          )
          .pipe(Effect.mapError(toInternal));
      }),
  };
};

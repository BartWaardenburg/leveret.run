/**
 * MCP access tokens and their audit trail. A token gives one MCP client
 * scoped access to the data of one user through the `/mcp` endpoint of the
 * API Worker. The API keeps only the SHA-256 hash of a token.
 */
import * as Schema from "effect/Schema";
import { EpochMillis } from "./Time.ts";
import { EntityId } from "./Workouts.ts";

/** Version of the MCP token documents. */
export const MCP_DOCUMENT_VERSION = 1;

const Version = Schema.Literal(MCP_DOCUMENT_VERSION).check(Schema.isInt());

/** The fixed start of every MCP token. */
export const MCP_TOKEN_PREFIX = "lvr_mcp_";

/**
 * One permission of an MCP token:
 * - `read_runs`: list runs, read one run, and read the fitness report;
 * - `read_plan`: read the training plan, the workouts and the scheduled runs;
 * - `write_plan`: replace the training plan, and write workouts and scheduled runs.
 *
 * The race prediction holds values of the runs and of the plan, so it needs both read permissions.
 */
export const McpScope = Schema.Literals(["read_runs", "read_plan", "write_plan"]).annotate({
  identifier: "McpScope",
});

export type McpScope = typeof McpScope.Type;

/** The scopes of a new token when the request names none. No write scope is on by default. */
export const DEFAULT_MCP_SCOPES: ReadonlyArray<McpScope> = ["read_runs", "read_plan"];

/** The metadata of one MCP token. The plaintext token is never part of it. */
export const McpToken = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  /** The first characters of the token, for example `lvr_mcp_8f3a`. */
  prefix: Schema.NonEmptyString,
  scopes: Schema.Array(McpScope),
  createdAt: EpochMillis,
  lastUsedAt: Schema.NullOr(EpochMillis),
  revokedAt: Schema.NullOr(EpochMillis),
}).annotate({ identifier: "McpToken" });

export type McpToken = typeof McpToken.Type;

/** The result of one MCP tool call: done, refused for a missing scope, or failed. */
export const McpAuditOutcome = Schema.Literals(["ok", "denied", "error"]).annotate({
  identifier: "McpAuditOutcome",
});

export type McpAuditOutcome = typeof McpAuditOutcome.Type;

/** One MCP tool call in the audit trail. */
export const McpAuditEntry = Schema.Struct({
  id: Schema.NonEmptyString,
  tokenId: Schema.NonEmptyString,
  tokenLabel: Schema.String,
  tool: Schema.NonEmptyString,
  outcome: McpAuditOutcome,
  createdAt: EpochMillis,
}).annotate({ identifier: "McpAuditEntry" });

export type McpAuditEntry = typeof McpAuditEntry.Type;

/** Response returned by `GET /account/mcp-tokens`: the tokens and the latest tool calls. */
export const McpTokensDocument = Schema.Struct({
  version: Version,
  tokens: Schema.Array(McpToken),
  audit: Schema.Array(McpAuditEntry),
}).annotate({ identifier: "McpTokensDocument" });

export type McpTokensDocument = typeof McpTokensDocument.Type;

/**
 * Request body of `POST /account/mcp-tokens`. Without `scopes`, the token gets `DEFAULT_MCP_SCOPES`.
 * Each new token needs a passkey check, because it keeps its access after the session ends.
 */
export const CreateMcpTokenRequest = Schema.Struct({
  /**
   * The identifier that the client makes. A repeat conflicts, because the API
   * holds only the hash and cannot give the text again. Absent: the server
   * makes one.
   */
  id: Schema.optionalKey(EntityId),
  label: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  scopes: Schema.optionalKey(Schema.Array(McpScope).check(Schema.isMinLength(1))),
}).annotate({ identifier: "CreateMcpTokenRequest" });

export type CreateMcpTokenRequest = typeof CreateMcpTokenRequest.Type;

/** Response returned by `POST /account/mcp-tokens`. The API returns `plaintext` only this one time. */
export const CreateMcpTokenResponse = Schema.Struct({
  version: Version,
  token: McpToken,
  plaintext: Schema.String.check(Schema.isPattern(/^lvr_mcp_[0-9a-f]{32}$/u)),
}).annotate({ identifier: "CreateMcpTokenResponse" });

export type CreateMcpTokenResponse = typeof CreateMcpTokenResponse.Type;

/** Response returned by `DELETE /account/mcp-tokens/:tokenId`. */
export const RevokeMcpTokenResponse = Schema.Struct({
  version: Version,
  token: McpToken,
}).annotate({ identifier: "RevokeMcpTokenResponse" });

export type RevokeMcpTokenResponse = typeof RevokeMcpTokenResponse.Type;

/** The shape of one MCP tool and the decode step that each tool starts with. */
import type { InternalError } from "@leveret/contract/Errors";
import type { McpScope } from "@leveret/contract/Mcp";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** A tool result for the client, or a tool error that the client sees with `isError`. */
export type ToolOutcome =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly message: string };

/** One tool of the endpoint on the storage that it needs. */
export interface ToolDefinition<Backend> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  /** The scopes that a token needs, all of them. */
  readonly scopes: ReadonlyArray<McpScope>;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly run: (
    backend: Backend,
    userId: string,
    args: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<ToolOutcome, InternalError>;
}

/** The arguments of a tool without arguments. */
export const NoArguments = Schema.Struct({});

const invalidArguments = (error: Schema.SchemaError): ToolOutcome => ({
  ok: false,
  message: `Invalid arguments: ${error.message}`,
});

/** Decodes the arguments, and gives the client a tool error when they do not decode. */
export const decodeArguments = <S extends Schema.Decoder<unknown, never>>(
  schema: S,
  args: Readonly<Record<string, unknown>>,
  use: (decoded: S["Type"]) => Effect.Effect<ToolOutcome, InternalError>,
): Effect.Effect<ToolOutcome, InternalError> =>
  Schema.decodeEffect(schema)(args).pipe(
    Effect.matchEffect({
      onFailure: (error) => Effect.succeed(invalidArguments(error)),
      onSuccess: use,
    }),
  );

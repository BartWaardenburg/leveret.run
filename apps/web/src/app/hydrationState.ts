import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * The state that `HtmlServer.serializeState` embeds in the page. The keys
 * with a `~` prefix belong to Effect UI; every other key is the path of a
 * component instance.
 */
const HydrationState = Schema.fromJsonString(
  Schema.StructWithRest(
    Schema.Struct({
      "~deferred": Schema.optionalKey(Schema.Array(Schema.String)),
      "~reported": Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
      "~static": Schema.optionalKey(Schema.Boolean),
      "~key": Schema.optionalKey(Schema.String),
    }),
    [Schema.Record(Schema.String, Schema.Unknown)],
  ),
);

type HydrationState = Schema.Schema.Type<typeof HydrationState>;

/**
 * Decodes embedded hydration JSON. Falls back to an empty state when the
 * script tag is missing or malformed so client hydration still attaches
 * interactive handlers instead of leaving inert controls.
 */
export const decodeHydrationState = (
  raw: string | null | undefined,
): Effect.Effect<HydrationState> => {
  if (raw === null || raw === undefined || raw.length === 0) {
    return Effect.logWarning("Hydration state missing; falling back to empty state.").pipe(
      Effect.as({}),
    );
  }
  return Schema.decodeEffect(HydrationState)(raw).pipe(
    Effect.catch(() =>
      Effect.logWarning("Hydration state malformed; falling back to empty state.").pipe(
        Effect.as({}),
      ),
    ),
  );
};

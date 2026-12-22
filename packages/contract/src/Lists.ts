/** The key that each list of stored items shares. */
import * as Schema from "effect/Schema";

/**
 * The stored items that the server could not read. They are not in the list
 * and they are not deleted, so a client keeps what it has for them. Absent
 * when the list holds each item.
 */
export const UnreadableIds = Schema.optionalKey(Schema.Array(Schema.String));

/**
 * The items of the list with a stored part that the server could not read,
 * for example one best power of a run. The item stands in the list without
 * that part. Absent when each item is complete.
 */
export const IncompleteIds = Schema.optionalKey(Schema.Array(Schema.String));

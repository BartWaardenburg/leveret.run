/**
 * The parts that the plan documents share: identifiers, dates, revisions,
 * and planned totals (docs/architecture/decisions/0006-sync-and-offline.md).
 */
import * as Schema from "effect/Schema";

/** An identifier that a client makes for a workout or a scheduled run. */
export const EntityId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._~=,-]{0,95}$/u),
);

/** A calendar day, `YYYY-MM-DD`. */
export const IsoDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));

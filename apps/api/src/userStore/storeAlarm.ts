/**
 * The one alarm of the user store. It runs the search for stretch attempts
 * and the purge of the trash, and it is set for the first of the two.
 */
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type { UserStoreError, UserStoreMigrationError, UserStoreSql } from "./schema.ts";
import { matchNextRuns } from "./stretchMatching.ts";
import { nextSearchMs } from "./stretchQueue.ts";
import { nextPurgeAt, purgeExpiredRuns } from "./trash.ts";

/** The alarm of the user store. */
export interface StoreAlarm<R> {
  readonly get: Effect.Effect<number | null, never, R>;
  readonly set: (atMs: number) => Effect.Effect<void, never, R>;
}

/** What the work of the alarm needs from the object store. */
interface AlarmObjects<E, R> {
  readonly read: (key: string) => Effect.Effect<Uint8Array | null, E, R>;
  readonly remove: (key: string) => Effect.Effect<unknown, E, R>;
}

/** Sets the alarm for the next work, when work waits and no earlier alarm is set. */
export const armAlarm = <R>(
  sql: UserStoreSql<R>,
  alarm: StoreAlarm<R>,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const waitMs = yield* nextSearchMs(sql);
    const purgeAt = yield* nextPurgeAt(sql);
    const times = Arr.filter(
      [waitMs === null ? null : nowMs + waitMs, purgeAt === null ? null : Math.max(purgeAt, nowMs)],
      Predicate.isNotNull,
    );
    if (times.length === 0) {
      return;
    }
    const atMs = Math.min(...times);
    const current = yield* alarm.get;
    if (current === null || current > atMs) {
      yield* alarm.set(atMs);
    }
  });

/** Runs a write and sets the alarm for the work that it made, in one transaction. */
export const withAlarm = <A, E, R>(
  sql: UserStoreSql<R>,
  alarm: StoreAlarm<R>,
  write: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | UserStoreError, R> =>
  sql.transaction(Effect.tap(write, () => armAlarm(sql, alarm)));

/** Does the work of one alarm, and sets the next one. */
export const runAlarm = <E, R>(
  sql: UserStoreSql<R>,
  alarm: StoreAlarm<R>,
  objects: AlarmObjects<E, R>,
): Effect.Effect<void, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* matchNextRuns(sql, objects.read);
    yield* purgeExpiredRuns(sql, objects.remove, yield* Clock.currentTimeMillis);
    yield* armAlarm(sql, alarm);
  });

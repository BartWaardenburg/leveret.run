/** The alarm of the user store for pending uploads. */
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { openUpload } from "../src/userStore/runFiles.ts";
import { runAlarm, type StoreAlarm, withAlarm } from "../src/userStore/storeAlarm.ts";
import { clockAt } from "./support/plan.ts";
import { openMemoryStore } from "./support/userStore.ts";

const NOW = Date.parse("2026-12-23T09:00:00Z");
const HOUR_MS = 60 * 60 * 1000;

describe("the store alarm", () => {
  it.effect("sets the alarm for an upload without a run", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const times: Array<number> = [];
      const alarm: StoreAlarm<never> = {
        get: Effect.sync(() => times.at(-1) ?? null),
        set: (atMs) =>
          Effect.sync(() => {
            times.push(atMs);
          }),
      };
      const at = (nowMs: number) => Effect.provideService(Clock.Clock, clockAt(nowMs));
      yield* withAlarm(
        sql,
        alarm,
        openUpload(sql, [{ key: "u/1/original", bytes: 10, sha256: "a" }]),
      ).pipe(at(NOW));
      expect(times).toEqual([NOW + HOUR_MS]);
      const removed: Array<string> = [];
      const store = {
        read: () => Effect.succeed(null),
        remove: (key: string) =>
          Effect.sync(() => {
            removed.push(key);
          }),
      };
      yield* runAlarm(sql, alarm, store).pipe(at(NOW + HOUR_MS));
      expect(removed).toEqual(["u/1/original"]);
      expect(yield* sql.exec("SELECT key FROM run_files WHERE key = ?", ["u/1/original"])).toEqual(
        [],
      );
    }).pipe(Effect.scoped),
  );
});

/** Verifies `readLatestFittedCpWatts` index plan, same-day tie-breaking, and corrupt-row fallback. */
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { DatabaseSync } from "node:sqlite";
import { updateSettings } from "../src/userStore/entities.ts";
import { LATEST_CP_QUERY } from "../src/userStore/latestCp.ts";
import { getPlanContext } from "../src/userStore/scheduledRuns.ts";
import { LATEST_SCHEMA_VERSION, type UserStoreSql } from "../src/userStore/schema.ts";
import { migrateStore } from "../src/userStore/store.ts";
import { makeMemorySql } from "./support/userStore.ts";

const NOW_MS = Date.UTC(2026, 11, 25, 12, 0, 0);

const openStore = Effect.gen(function* () {
  const db = yield* Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(":memory:")),
    (opened) => Effect.sync(() => opened.close()),
  );
  const sql = makeMemorySql(db);
  yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
  db.exec("PRAGMA foreign_keys = OFF");
  return sql;
});

describe("latest fitted critical power query", () => {
  it.effect("uses idx_cp_history_date instead of scanning the full table", () =>
    Effect.gen(function* () {
      const sql = yield* openStore;
      const plan = yield* sql.exec(`EXPLAIN QUERY PLAN ${LATEST_CP_QUERY}`);
      const details = Arr.join(
        Arr.map(plan, (row) => (typeof row["detail"] === "string" ? row["detail"] : "")),
        " | ",
      );
      expect(details).toContain("USING INDEX idx_cp_history_date");
    }).pipe(Effect.scoped),
  );

  it.effect("breaks same-day ties by change_seq DESC then rowid DESC", () =>
    Effect.gen(function* () {
      const sql = yield* openStore;
      yield* sql.exec(
        `INSERT INTO cp_history (id, date, run_id, leveret_cp_watts, stryd_cp_watts, w_prime_joules, change_seq)
         VALUES ('cp-1', '2026-12-20', 'run-1', 290, NULL, 15000, 1),
                ('cp-2', '2026-12-20', 'run-2', 310, NULL, 15000, 2),
                ('cp-3', '2026-12-20', 'run-3', 305, NULL, 15000, 2)`,
      );
      const context = yield* getPlanContext(sql, NOW_MS);
      expect(context.cpWatts).toBe(305);
    }).pipe(Effect.scoped),
  );

  it.effect("skips cp_history in manual CP mode and falls back when newest fit is unreadable", () =>
    Effect.gen(function* () {
      const baseSql = yield* openStore;
      yield* baseSql.exec(
        `INSERT INTO cp_history (id, date, run_id, leveret_cp_watts, stryd_cp_watts, w_prime_joules, change_seq)
         VALUES ('cp-1', '2026-12-19', 'run-1', 295, NULL, 15000, 1),
                ('cp-2', '2026-12-20', 'run-2', 9e999, NULL, 15000, 2)`,
      );

      let cpQueries = 0;
      const counted: UserStoreSql = {
        exec: (query, params) => {
          if (Str.includes("cp_history")(query)) {
            cpQueries += 1;
          }
          return baseSql.exec(query, params);
        },
        transaction: (eff) => baseSql.transaction(eff),
      };

      // Corrupt newest row falls back to earlier readable fit (295).
      const autoContext = yield* getPlanContext(counted, NOW_MS);
      expect(autoContext.cpWatts).toBe(295);

      // Manual CP mode reads no rows from cp_history.
      yield* updateSettings(baseSql, { cpMode: "manual", manualCpWatts: 320 }, null);
      cpQueries = 0;
      const manualContext = yield* getPlanContext(counted, NOW_MS);
      expect(manualContext.cpWatts).toBe(320);
      expect(cpQueries).toBe(0);
    }).pipe(Effect.scoped),
  );
});

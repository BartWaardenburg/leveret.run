/**
 * The critical power settings by day. The store keeps the setting of each
 * day, so a run of the past keeps the critical power of its day.
 */
import { PowerSource } from "@leveret/contract/Recording";
import { CpMode } from "@leveret/contract/Settings";
import { IsoDate } from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { UserStoreError, UserStoreSql } from "./schema.ts";

/** A row of `cp_settings`: the setting from `date` on. */
export const CpSettingRow = Schema.Struct({
  date: IsoDate,
  cp_mode: CpMode,
  manual_cp_watts: Schema.NullOr(Schema.Finite),
  manual_cp_source: Schema.NullOr(PowerSource),
});

type CpSettingRow = typeof CpSettingRow.Type;

/** The critical power setting of a day. */
export interface DayCpSetting {
  readonly cpMode: CpMode;
  readonly manualCpWatts: number | null;
  /** The power source of the manual value, or `null` when the store does not have it. */
  readonly source: PowerSource | null;
}

/** The setting that uses the fit. */
export const FITTED_CP: DayCpSetting = { cpMode: "auto", manualCpWatts: null, source: null };

/** The rows of the settings by day. */
export const readCpSettingRows = <R>(sql: UserStoreSql<R>): ReturnType<UserStoreSql<R>["exec"]> =>
  sql.exec(
    "SELECT date, cp_mode, manual_cp_watts, manual_cp_source FROM cp_settings ORDER BY date ASC",
  );

/** The settings that read. `GET /prediction` names the days of the others in `unreadableCpDates`. */
export const readUsableCpSettings = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ReadonlyArray<CpSettingRow>, UserStoreError, R> => {
  const decode = Schema.decodeUnknownOption(CpSettingRow);
  return Effect.map(readCpSettingRows(sql), (rows) =>
    Arr.getSomes(Arr.map(rows, (row) => decode(row))),
  );
};

/** Gives the setting of a day. A day before each setting uses the fit. */
export const cpSettingOn =
  (settings: ReadonlyArray<CpSettingRow>) =>
  (date: string): DayCpSetting =>
    Option.match(
      Arr.findLast(settings, (entry) => entry.date <= date),
      {
        onNone: () => FITTED_CP,
        onSome: (entry) => ({
          cpMode: entry.cp_mode,
          manualCpWatts: entry.manual_cp_watts,
          source: entry.manual_cp_source,
        }),
      },
    );

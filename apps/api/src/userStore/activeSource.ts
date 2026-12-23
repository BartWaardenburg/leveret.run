/**
 * The active power source of a runner, and the critical power fits on the
 * scale of a source (docs/architecture/decisions/0010-models.md).
 */
import { RunPowerSource } from "@leveret/contract/Runs";
import { PowerSourceMode } from "@leveret/contract/Settings";
import {
  CRITICAL_POWER_MAX_DURATION_SECONDS,
  CRITICAL_POWER_MIN_DURATION_SECONDS,
  CRITICAL_POWER_WINDOW_DAYS,
  type DatedPowerCurve,
  fitCriticalPower,
  fitCriticalPowerFromWindow,
  isInCriticalPowerWindow,
} from "@leveret/models/CriticalPower";
import { parseIsoDateToEpochDay } from "@leveret/models/IsoDate";
import {
  isFromEasyRuns,
  isOnActiveScale,
  type MeasuredPowerSource,
  MIN_SOURCE_RUNS,
  MIN_SWITCH_LEAD,
  SOURCE_WINDOW_DAYS,
} from "@leveret/models/PowerSource";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import { DEFAULT_TIME_ZONE, localDateOf, StoredMoment } from "../time/localDate.ts";
import { decodeRow, UserStoreError, type UserStoreSql } from "./schema.ts";

const epochDayOf = (date: string): number => parseIsoDateToEpochDay(date) ?? Number.NaN;

const ModeRow = Schema.Struct({
  power_source_mode: PowerSourceMode,
  time_zone: Schema.String,
});

const MeasuredSource = Schema.Literals(["pod", "watch"]);

const SourceRow = Schema.Struct({ power_source: MeasuredSource });

const MeasuredRunRow = Schema.Struct({
  id: Schema.String,
  started_at: StoredMoment,
  local_date: Schema.NullOr(Schema.String),
  power_source: MeasuredSource,
  average_power_w: Schema.NullOr(Schema.Finite),
});

const RunIds = Schema.fromJsonString(Schema.Array(Schema.String));

const BestPointRow = Schema.Struct({ duration_sec: Schema.Finite, watts: Schema.Finite });

/** The runs with power whose source is known. */
const MEASURED = "power_source IN ('pod', 'watch') AND load_base > 0";

/** A run with power and a known source, on its epoch day. */
interface MeasuredRun {
  readonly id: string;
  readonly day: number;
  readonly source: MeasuredPowerSource;
  readonly averagePowerW: number | null;
}

const otherSource = (source: MeasuredPowerSource): MeasuredPowerSource =>
  source === "pod" ? "watch" : "pod";

/** The runs of `runs` on `lastDay` and on the `days - 1` days before it. */
const runsUpTo = (
  runs: ReadonlyArray<MeasuredRun>,
  lastDay: number,
  days: number,
): ReadonlyArray<MeasuredRun> =>
  Arr.filter(runs, ({ day }) => day <= lastDay && day > lastDay - days);

/**
 * The runs by day, start and identifier. A run that does not read does not
 * count, and `GET /fitness` names it in `unreadableIds`.
 */
const readMeasuredRuns = <R>(
  sql: UserStoreSql<R>,
  settingsZone: string,
): Effect.Effect<ReadonlyArray<MeasuredRun>, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* sql.exec(
      `SELECT id, started_at, local_date, power_source, average_power_w FROM runs
       WHERE ${MEASURED} ORDER BY started_at ASC, id ASC`,
    );
    const decode = Schema.decodeUnknownOption(MeasuredRunRow);
    const runs = Arr.flatMap(rows, (raw) =>
      Option.match(decode(raw), {
        onNone: () => [],
        onSome: (row) => [
          {
            id: row.id,
            day: epochDayOf(row.local_date ?? localDateOf(row.started_at, settingsZone)),
            source: row.power_source,
            averagePowerW: row.average_power_w,
          },
        ],
      }),
    );
    return Arr.sortBy(Order.mapInput(Order.Number, (run: MeasuredRun) => run.day))(
      Arr.filter(runs, ({ day }) => Number.isFinite(day)),
    );
  });

/** The critical power of one source on a day, and if it comes from easy runs only. */
interface SourceFit {
  readonly cpWatts: number | null;
  readonly isEasy: boolean;
}

/**
 * Fits the runs of one source on a day. SQLite reads only the curves of the
 * window. A point without a finite power does not count, and `GET /fitness`
 * names its run in `unreadableCpIds`.
 */
const fitSource = <R>(
  sql: UserStoreSql<R>,
  runs: ReadonlyArray<MeasuredRun>,
  source: MeasuredPowerSource,
  day: number,
): Effect.Effect<SourceFit, UserStoreError, R> =>
  Effect.gen(function* () {
    const own = Arr.filter(runs, (run) => run.source === source);
    const ids = Arr.map(runsUpTo(own, day, CRITICAL_POWER_WINDOW_DAYS + 1), ({ id }) => id);
    const idsJson = yield* Schema.encodeEffect(RunIds)(ids).pipe(
      Effect.mapError(
        (error) =>
          new UserStoreError({ operation: "readActiveSource.ids", message: String(error) }),
      ),
    );
    const rows = yield* sql.exec(
      `SELECT duration_sec, MAX(watts) AS watts FROM run_best_powers
       WHERE run_id IN (SELECT value FROM json_each(?))
         AND duration_sec BETWEEN ? AND ?
         AND abs(watts) < 9e999
       GROUP BY duration_sec ORDER BY duration_sec ASC`,
      [idsJson, CRITICAL_POWER_MIN_DURATION_SECONDS, CRITICAL_POWER_MAX_DURATION_SECONDS],
    );
    const points = yield* Effect.forEach(rows, (raw) =>
      decodeRow(BestPointRow, "readActiveSource.curve", raw),
    );
    const fit = fitCriticalPower(
      Arr.map(points, (point) => ({ durationSeconds: point.duration_sec, watts: point.watts })),
    );
    if (fit.status !== "fitted") {
      return { cpWatts: null, isEasy: false };
    }
    const averages = Arr.flatMap(runsUpTo(own, day, SOURCE_WINDOW_DAYS), ({ averagePowerW }) =>
      averagePowerW === null ? [] : [averagePowerW],
    );
    return { cpWatts: fit.cpWatts, isEasy: isFromEasyRuns(averages, fit.cpWatts) };
  });

/**
 * Tells if a source can be active on a day: it has a critical power. One from
 * easy runs only counts when the other source has none that is better.
 */
const canBeActive = <R>(
  sql: UserStoreSql<R>,
  runs: ReadonlyArray<MeasuredRun>,
  source: MeasuredPowerSource,
  day: number,
): Effect.Effect<boolean, UserStoreError, R> =>
  Effect.gen(function* () {
    const own = yield* fitSource(sql, runs, source, day);
    if (own.cpWatts === null || !own.isEasy) {
      return own.cpWatts !== null;
    }
    const other = yield* fitSource(sql, runs, otherSource(source), day);
    return other.cpWatts === null || other.isEasy;
  });

type SourceCounts = Readonly<Record<MeasuredPowerSource, number>>;

/** The source with more runs, or `null` for the same number. */
const leaderOf = ({ pod, watch }: SourceCounts): MeasuredPowerSource | null =>
  pod === watch ? null : pod > watch ? "pod" : "watch";

interface SourceDay {
  readonly day: number;
  readonly counts: SourceCounts;
}

/** The number of runs of each source in the window, after each day with a run. */
const dailyCounts = (runs: ReadonlyArray<MeasuredRun>): ReadonlyArray<SourceDay> => {
  const counts = { pod: 0, watch: 0 };
  const days: Array<SourceDay> = [];
  let first = 0;
  for (const [index, run] of runs.entries()) {
    counts[run.source] += 1;
    for (let old = runs[first]; old !== undefined && old.day <= run.day - SOURCE_WINDOW_DAYS;) {
      counts[old.source] -= 1;
      first += 1;
      old = runs[first];
    }
    if (runs[index + 1]?.day !== run.day) {
      days.push({ day: run.day, counts: { ...counts } });
    }
  }
  return days;
};

/**
 * The source that can become active on the first of `days` that has one, or
 * `null`. It has `MIN_SOURCE_RUNS` runs or more in the window, at least `lead`
 * more than the other source, and a critical power.
 */
const firstActiveOf = <R>(
  sql: UserStoreSql<R>,
  runs: ReadonlyArray<MeasuredRun>,
  days: ReadonlyArray<SourceDay>,
  lead: number,
): Effect.Effect<MeasuredPowerSource | null, UserStoreError, R> =>
  Effect.gen(function* () {
    for (const { counts, day } of days) {
      const leader = leaderOf(counts);
      if (
        leader !== null &&
        counts[leader] >= MIN_SOURCE_RUNS &&
        Math.abs(counts.pod - counts.watch) >= lead &&
        (yield* canBeActive(sql, runs, leader, day))
      ) {
        return leader;
      }
    }
    return null;
  });

/**
 * The active source of a runner with runs of both sources. The first source
 * with the most runs in the window, `MIN_SOURCE_RUNS` or more, and a critical
 * power becomes active. Another source replaces it on a day when it has
 * `MIN_SWITCH_LEAD` runs more. So the newest day with that lead decides, and
 * without one the first day. When no source can become active, the last day
 * decides: the source with a critical power, then the most runs, then the
 * newest run. The result depends on the runs only, and not on the clock.
 */
const sourceOfHistory = <R>(
  sql: UserStoreSql<R>,
  runs: ReadonlyArray<MeasuredRun>,
): Effect.Effect<MeasuredPowerSource | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const days = dailyCounts(runs);
    const active =
      (yield* firstActiveOf(sql, runs, Arr.reverse(days), MIN_SWITCH_LEAD)) ??
      (yield* firstActiveOf(sql, runs, days, 1));
    const last = days.at(-1);
    if (active !== null || last === undefined) {
      return active;
    }
    const pod = yield* canBeActive(sql, runs, "pod", last.day);
    const watch = yield* canBeActive(sql, runs, "watch", last.day);
    if (pod !== watch) {
      return pod ? "pod" : "watch";
    }
    return leaderOf(last.counts) ?? runs.at(-1)?.source ?? null;
  });

/**
 * The source whose scale the models use: the choice of the runner, else the
 * source of the runs (`sourceOfHistory`). `null` without a run that tells one.
 */
export const readActiveSource = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<MeasuredPowerSource | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const [stored] = yield* sql.exec(
      "SELECT power_source_mode, time_zone FROM user_settings WHERE id = 1",
    );
    const settings =
      stored === undefined
        ? { power_source_mode: "auto" as const, time_zone: DEFAULT_TIME_ZONE }
        : yield* decodeRow(ModeRow, "readActiveSource.mode", stored);
    if (settings.power_source_mode !== "auto") {
      return settings.power_source_mode;
    }
    const sources = yield* sql.exec(`SELECT DISTINCT power_source FROM runs WHERE ${MEASURED}`);
    const [only, ...others] = yield* Effect.forEach(sources, (raw) =>
      decodeRow(SourceRow, "readActiveSource.sources", raw),
    );
    return only === undefined || others.length === 0
      ? (only?.power_source ?? null)
      : yield* sourceOfHistory(sql, yield* readMeasuredRuns(sql, settings.time_zone));
  });

/** The power curve of a stored run with its day and its source. */
export interface StoredPowerCurve extends DatedPowerCurve {
  readonly runId: string;
  readonly powerSource: RunPowerSource;
}

/** The values of a fit as `cp_history` holds them. Both are `null` for a refused fit. */
export interface StoredFit {
  readonly cpWatts: number | null;
  readonly wPrimeJoules: number | null;
}

/** The fits of the runs of one store. The order of the curves does not change a fit. */
export interface CpFits {
  /** The fit on the scale of the active source: its runs and the runs with an unknown source. */
  readonly onActiveScale: (date: string) => StoredFit;
  /** The fit from only the runs that tell `source`. */
  readonly ofSource: (source: MeasuredPowerSource, date: string) => StoredFit;
}

const byDayAndRun = Order.combine(
  Order.mapInput(Order.String, (curve: StoredPowerCurve) => curve.date),
  Order.mapInput(Order.String, (curve: StoredPowerCurve) => curve.runId),
);

/** Fits each day one time, because the runs of one day share their fit. */
const fitOncePerDay = (curves: ReadonlyArray<StoredPowerCurve>): ((date: string) => StoredFit) => {
  const dated = Arr.map(curves, (curve) => ({ curve, day: epochDayOf(curve.date) }));
  const byDay = new Map<string, StoredFit>();
  return (date) => {
    const known = byDay.get(date);
    if (known !== undefined) {
      return known;
    }
    // Reads each date one time, so the fits of many runs stay fast.
    const lastDay = epochDayOf(date);
    const inWindow = Arr.filter(dated, ({ day }) => isInCriticalPowerWindow(day, lastDay));
    const fit = fitCriticalPowerFromWindow(
      Arr.map(inWindow, ({ curve }) => curve),
      date,
    );
    const stored =
      fit.status === "fitted"
        ? { cpWatts: Math.round(fit.cpWatts * 10) / 10, wPrimeJoules: Math.round(fit.wPrimeJoules) }
        : { cpWatts: null, wPrimeJoules: null };
    byDay.set(date, stored);
    return stored;
  };
};

/** Prepares the fits of `curves` for the active source. */
export const makeCpFits = (
  curves: ReadonlyArray<StoredPowerCurve>,
  active: MeasuredPowerSource | null,
): CpFits => {
  const sorted = Arr.sort(curves, byDayAndRun);
  const fitsOf = (source: MeasuredPowerSource): ((date: string) => StoredFit) =>
    fitOncePerDay(Arr.filter(sorted, (curve) => curve.powerSource === source));
  const strict = { pod: fitsOf("pod"), watch: fitsOf("watch") };
  return {
    onActiveScale: fitOncePerDay(
      Arr.filter(sorted, (curve) => isOnActiveScale(curve.powerSource, active)),
    ),
    ofSource: (source, date) => strict[source](date),
  };
};

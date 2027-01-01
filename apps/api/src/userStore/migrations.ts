/** Versioned SQLite migrations for each per-user Durable Object store. */
interface UserStoreMigration {
  readonly version: number;
  readonly statements: ReadonlyArray<string>;
}

export const LATEST_SCHEMA_VERSION = 23;

/**
 * Forward-only SQLite migrations for each per-user store.
 * Version 1 creates `store_meta`, `workouts`, and `planned_runs`.
 * Version 2 adds the `family` column to `workouts` with a safe default for existing rows.
 * Version 3 adds `runs`, `run_best_powers`, `fitness_daily`, and `cp_history`.
 * Version 4 adds `run_step_results` for planned-versus-actual workout step execution.
 * Version 5 adds the nullable `family` column to `runs` for comparisons within one run family.
 * Version 6 adds `shoes`, `routes`, `stretches`, `stretch_attempts`, `user_settings`,
 * `best_efforts`, and editable metadata/efficiency columns on `runs`.
 * Version 7 adds non-destructive trim columns on `runs`, `training_plan`, and `account_deletion`.
 * Version 8 adds the nullable `weather_json` column to `runs` for the WeatherKit conditions at the start.
 * Version 9 adds the control points, the watch line, the elevation profile and the routing
 * preference of a drawn route to `routes`.
 * Version 10 replaces `workouts` and `planned_runs` with the saved workouts and `scheduled_runs`,
 * adds the tombstones of deleted scheduled runs and of deleted runs, adds the plan link, the time
 * zone and the local date to `runs`, and adds the time zone and the power zone boundaries to
 * `user_settings`.
 * Version 11 adds the stored race predictions, the critical power settings by day, the W' on
 * `cp_history`, and on `runs` the race choice of the runner and the load base. Each prediction starts
 * old, so the first read computes it. `completeMigration` in `store.ts` fills the values that need
 * code.
 * Version 12 adds the origin, the lock and the plan slot to `scheduled_runs`, and the revision and
 * the last generation to `training_plan`. Two runs never have the same slot. Each run of an older store is a run of the runner.
 * Version 13 adds `run_files`: the size, the hash and the owner of each file in the object store.
 * Version 14 adds the power source and the load basis to `runs`, and the choice of the power source to
 * `user_settings`. A run of an older store with a Stryd critical power is a run of a pod. Each other run
 * has an unknown source.
 * Version 15 adds the deleted scheduled runs that a restore can bring back, and the critical power
 * of the day to `runs`.
 * Version 16 adds the line and the source to `stretches`, the start to `stretch_attempts`, the ground
 * of each run, and the pairs of a run and a stretch that wait for the search for attempts. A stretch of
 * an older store has no line, because its attempts do not tell where in the run they are. A later
 * version of the search needs a migration that puts each pair in `stretch_matches` again.
 * Version 17 adds the lap mark to `run_step_results`. A step of an older store is a step of a plan.
 * Version 18 makes the climb of `routes` nullable. A route of an older store with a synthetic profile,
 * or with neither a profile nor a climb, has an unknown climb.
 * Version 19 adds the trash to `deleted_runs`. A run that an older store deleted stays deleted.
 * Version 20 adds the elevation profile and the archive time to `stretches`. Each stretch waits for its
 * source run again, because the search takes the profile from the samples of that run.
 * Version 21 puts each pair of a run and a stretch in `stretch_matches` again. An older search could
 * count a pass two times, leave out a lap, or fail, when the runner had a long rest near an end of the
 * stretch.
 * Version 22 indexes `cp_history` by `run_id` so critical power updates and joins find a run directly.
 * Version 23 indexes shoe mileage, route cleanups, prediction deletes and ordering, pending stretch
 * matches, and active workouts, and drops the redundant `idx_predictions_distance_date` prefix index.
 */
export const USER_STORE_MIGRATIONS: ReadonlyArray<UserStoreMigration> = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS store_meta (
        key TEXT PRIMARY KEY NOT NULL,
        value INTEGER NOT NULL
      ) STRICT`,
      `INSERT OR IGNORE INTO store_meta (key, value) VALUES ('schema_version', 0), ('change_seq', 0)`,
      `CREATE TABLE IF NOT EXISTS workouts (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS planned_runs (
        id TEXT PRIMARY KEY NOT NULL,
        workout_id TEXT NOT NULL REFERENCES workouts(id),
        scheduled_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
    ],
  },
  {
    version: 2,
    statements: [`ALTER TABLE workouts ADD COLUMN family TEXT NOT NULL DEFAULT 'easy'`],
  },
  {
    version: 3,
    statements: [
      `CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY NOT NULL,
        source_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        duration_sec INTEGER NOT NULL,
        distance_m REAL NOT NULL,
        average_power_w REAL,
        max_power_w REAL,
        average_heart_rate_bpm REAL,
        max_heart_rate_bpm REAL,
        average_speed_mps REAL,
        average_cadence_spm REAL,
        elevation_gain_m REAL,
        stryd_cp_watts REAL,
        load REAL NOT NULL DEFAULT 0,
        signature_64 TEXT NOT NULL,
        sample_object_key TEXT NOT NULL,
        sample_sha256 TEXT NOT NULL,
        original_object_key TEXT NOT NULL,
        original_sha256 TEXT NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE INDEX IF NOT EXISTS idx_runs_started_at ON runs (started_at DESC)`,
      `CREATE TABLE IF NOT EXISTS run_best_powers (
        run_id TEXT NOT NULL REFERENCES runs(id),
        duration_sec INTEGER NOT NULL,
        watts REAL NOT NULL,
        PRIMARY KEY (run_id, duration_sec)
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS fitness_daily (
        date TEXT PRIMARY KEY NOT NULL,
        load REAL NOT NULL,
        fitness REAL NOT NULL,
        fatigue REAL NOT NULL,
        form REAL NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS cp_history (
        id TEXT PRIMARY KEY NOT NULL,
        date TEXT NOT NULL,
        run_id TEXT NOT NULL REFERENCES runs(id),
        leveret_cp_watts REAL,
        stryd_cp_watts REAL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE INDEX IF NOT EXISTS idx_cp_history_date ON cp_history (date ASC)`,
    ],
  },
  {
    version: 4,
    statements: [
      `CREATE TABLE IF NOT EXISTS run_step_results (
        run_id TEXT NOT NULL REFERENCES runs(id),
        step_index INTEGER NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        started_at_sec INTEGER NOT NULL,
        ended_at_sec INTEGER NOT NULL,
        actual_duration_sec INTEGER NOT NULL,
        actual_distance_m REAL NOT NULL,
        average_power_w REAL,
        average_heart_rate_bpm REAL,
        average_speed_mps REAL,
        planned_duration_sec REAL,
        planned_distance_m REAL,
        planned_min_power_w REAL,
        planned_max_power_w REAL,
        in_target_pct REAL,
        PRIMARY KEY (run_id, step_index)
      ) STRICT`,
    ],
  },
  {
    version: 5,
    statements: [`ALTER TABLE runs ADD COLUMN family TEXT`],
  },
  {
    version: 6,
    statements: [
      `CREATE TABLE IF NOT EXISTS shoes (
        id TEXT PRIMARY KEY NOT NULL,
        brand TEXT NOT NULL,
        model TEXT NOT NULL,
        custom_name TEXT,
        starting_km REAL NOT NULL DEFAULT 0,
        limit_km REAL,
        default_families TEXT NOT NULL DEFAULT '[]',
        retired_at INTEGER,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS routes (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        distance_m REAL NOT NULL,
        elevation_gain_m REAL NOT NULL,
        shape TEXT NOT NULL,
        surface_breakdown TEXT NOT NULL DEFAULT '[]',
        waytype_breakdown TEXT NOT NULL DEFAULT '[]',
        polyline TEXT NOT NULL DEFAULT '',
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS stretches (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        route_id TEXT,
        distance_m REAL NOT NULL,
        elevation_gain_m REAL NOT NULL,
        avg_grade_pct REAL NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS stretch_attempts (
        id TEXT PRIMARY KEY NOT NULL,
        stretch_id TEXT NOT NULL REFERENCES stretches(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        date TEXT NOT NULL,
        elapsed_seconds REAL NOT NULL,
        average_power_w REAL,
        average_heart_rate_bpm REAL,
        efficiency_w_per_bpm REAL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE INDEX IF NOT EXISTS idx_stretch_attempts_stretch_id ON stretch_attempts (stretch_id)`,
      `CREATE TABLE IF NOT EXISTS user_settings (
        id INTEGER PRIMARY KEY NOT NULL,
        distance_unit TEXT NOT NULL DEFAULT 'km',
        power_display TEXT NOT NULL DEFAULT 'watts',
        temp_unit TEXT NOT NULL DEFAULT 'c',
        power_smoothing_sec INTEGER NOT NULL DEFAULT 3,
        auto_pause_easy INTEGER NOT NULL DEFAULT 1,
        cp_mode TEXT NOT NULL DEFAULT 'auto',
        manual_cp_watts REAL,
        change_seq INTEGER NOT NULL DEFAULT 0
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS best_efforts (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        distance_m INTEGER NOT NULL,
        elapsed_seconds REAL NOT NULL,
        date TEXT NOT NULL,
        avg_power REAL,
        avg_hr REAL,
        PRIMARY KEY (run_id, distance_m)
      ) STRICT`,
      `CREATE INDEX IF NOT EXISTS idx_best_efforts_distance ON best_efforts (distance_m, elapsed_seconds ASC)`,
      `ALTER TABLE runs ADD COLUMN title TEXT`,
      `ALTER TABLE runs ADD COLUMN shoe_id TEXT`,
      `ALTER TABLE runs ADD COLUMN effort INTEGER`,
      `ALTER TABLE runs ADD COLUMN note TEXT`,
      `ALTER TABLE runs ADD COLUMN surface TEXT`,
      `ALTER TABLE runs ADD COLUMN decoupling_pct REAL`,
      `ALTER TABLE runs ADD COLUMN efficiency_w_per_bpm REAL`,
    ],
  },
  {
    version: 7,
    statements: [
      `ALTER TABLE runs ADD COLUMN trim_start_sec INTEGER`,
      `ALTER TABLE runs ADD COLUMN trim_end_sec INTEGER`,
      `ALTER TABLE runs ADD COLUMN original_duration_sec INTEGER`,
      `ALTER TABLE runs ADD COLUMN original_summary_json TEXT`,
      `CREATE TABLE IF NOT EXISTS training_plan (
        id INTEGER PRIMARY KEY NOT NULL,
        goal_race TEXT,
        block_weeks TEXT NOT NULL DEFAULT '[]',
        adaptations TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS account_deletion (
        id INTEGER PRIMARY KEY NOT NULL,
        scheduled_for INTEGER,
        updated_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
    ],
  },
  {
    version: 8,
    statements: [`ALTER TABLE runs ADD COLUMN weather_json TEXT`],
  },
  {
    version: 9,
    statements: [
      `ALTER TABLE routes ADD COLUMN control_points TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE routes ADD COLUMN watch_polyline TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE routes ADD COLUMN elevation_profile TEXT`,
      `ALTER TABLE routes ADD COLUMN preference TEXT`,
    ],
  },
  {
    version: 10,
    statements: [
      `DROP TABLE IF EXISTS planned_runs`,
      `DROP TABLE IF EXISTS workouts`,
      `CREATE TABLE workouts (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        family TEXT NOT NULL,
        document TEXT NOT NULL,
        template_id TEXT,
        auto_name INTEGER NOT NULL DEFAULT 1,
        revision INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE scheduled_runs (
        id TEXT PRIMARY KEY NOT NULL,
        date TEXT NOT NULL,
        source_json TEXT NOT NULL,
        workout_id TEXT,
        workout_revision INTEGER,
        workout_json TEXT NOT NULL,
        route_id TEXT,
        status TEXT NOT NULL DEFAULT 'planned',
        run_id TEXT,
        revision INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE deleted_scheduled_runs (
        id TEXT PRIMARY KEY NOT NULL,
        deleted_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE deleted_runs (
        id TEXT PRIMARY KEY NOT NULL,
        original_sha256 TEXT NOT NULL,
        original_object_key TEXT NOT NULL,
        sample_object_key TEXT NOT NULL,
        deleted_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE INDEX idx_scheduled_runs_date ON scheduled_runs (date)`,
      `CREATE INDEX idx_scheduled_runs_workout ON scheduled_runs (workout_id)`,
      `CREATE UNIQUE INDEX idx_scheduled_runs_run ON scheduled_runs (run_id) WHERE run_id IS NOT NULL`,
      `ALTER TABLE runs ADD COLUMN scheduled_run_id TEXT`,
      `ALTER TABLE runs ADD COLUMN time_zone TEXT`,
      `ALTER TABLE runs ADD COLUMN local_date TEXT`,
      `CREATE INDEX idx_runs_local_date ON runs (local_date)`,
      `ALTER TABLE user_settings ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'UTC'`,
      `ALTER TABLE user_settings ADD COLUMN zone_boundaries_pct TEXT NOT NULL DEFAULT '[75,85,93,100]'`,
    ],
  },
  {
    version: 11,
    statements: [
      `ALTER TABLE cp_history ADD COLUMN w_prime_joules REAL`,
      `ALTER TABLE runs ADD COLUMN race_choice TEXT`,
      `ALTER TABLE runs ADD COLUMN load_base REAL`,
      `CREATE TABLE predictions (
        date TEXT NOT NULL,
        distance_m REAL NOT NULL,
        run_id TEXT,
        started_at INTEGER NOT NULL,
        seconds REAL NOT NULL,
        low_seconds REAL NOT NULL,
        high_seconds REAL NOT NULL,
        power_watts REAL NOT NULL,
        cp_watts REAL NOT NULL,
        cp_source TEXT NOT NULL,
        range_source TEXT NOT NULL,
        riegel_seconds REAL,
        daniels_seconds REAL,
        model_version TEXT NOT NULL
      ) STRICT`,
      `CREATE INDEX idx_predictions_distance_date ON predictions (distance_m, date)`,
      // A row without a run is the state at the start of a day.
      `CREATE UNIQUE INDEX idx_predictions_run ON predictions (run_id, distance_m)
       WHERE run_id IS NOT NULL`,
      `CREATE UNIQUE INDEX idx_predictions_state ON predictions (date, distance_m)
       WHERE run_id IS NULL`,
      `CREATE TABLE race_predictions (
        run_id TEXT PRIMARY KEY NOT NULL,
        date TEXT NOT NULL,
        distance_m REAL NOT NULL,
        actual_seconds REAL NOT NULL,
        seconds REAL NOT NULL,
        low_seconds REAL NOT NULL,
        high_seconds REAL NOT NULL,
        power_watts REAL NOT NULL,
        cp_watts REAL NOT NULL,
        cp_source TEXT NOT NULL,
        range_source TEXT NOT NULL,
        riegel_seconds REAL,
        daniels_seconds REAL,
        model_version TEXT NOT NULL
      ) STRICT`,
      `CREATE TABLE cp_settings (
        date TEXT PRIMARY KEY NOT NULL,
        cp_mode TEXT NOT NULL,
        manual_cp_watts REAL
      ) STRICT`,
      `CREATE TABLE prediction_state (
        id INTEGER PRIMARY KEY NOT NULL,
        stale_from TEXT,
        model_version TEXT,
        computed_at INTEGER NOT NULL DEFAULT 0,
        cp_watts REAL,
        cp_source TEXT,
        refusal TEXT
      ) STRICT`,
      `INSERT INTO prediction_state (id, stale_from) VALUES (1, '0001-01-01')`,
    ],
  },
  {
    version: 12,
    statements: [
      `ALTER TABLE scheduled_runs ADD COLUMN origin TEXT NOT NULL DEFAULT 'user'`,
      `ALTER TABLE scheduled_runs ADD COLUMN locked INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE scheduled_runs ADD COLUMN plan_slot TEXT`,
      `CREATE UNIQUE INDEX scheduled_runs_plan_slot ON scheduled_runs(plan_slot)
        WHERE plan_slot IS NOT NULL`,
      `ALTER TABLE training_plan ADD COLUMN revision INTEGER NOT NULL DEFAULT 1`,
      `ALTER TABLE training_plan ADD COLUMN generation TEXT`,
    ],
  },
  {
    version: 13,
    statements: [
      `CREATE TABLE run_files (
        key TEXT PRIMARY KEY NOT NULL,
        bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'kept', 'dropped')),
        delete_after INTEGER,
        CHECK ((state = 'kept') = (delete_after IS NULL))
      ) STRICT`,
      `CREATE INDEX idx_run_files_delete_after ON run_files (delete_after)
        WHERE delete_after IS NOT NULL`,
    ],
  },
  {
    version: 14,
    statements: [
      `ALTER TABLE runs ADD COLUMN power_source TEXT NOT NULL DEFAULT 'unknown'`,
      `ALTER TABLE runs ADD COLUMN load_basis TEXT`,
      `ALTER TABLE user_settings ADD COLUMN power_source_mode TEXT NOT NULL DEFAULT 'auto'`,
      `ALTER TABLE user_settings ADD COLUMN manual_cp_source TEXT`,
      `ALTER TABLE cp_settings ADD COLUMN manual_cp_source TEXT`,
      // Only a Stryd pod gives a run this value, and the store holds no other sign of the source.
      `UPDATE runs SET power_source = 'pod' WHERE stryd_cp_watts IS NOT NULL`,
    ],
  },
  {
    version: 15,
    statements: [
      // `day_run_ids` names the other scheduled runs of the day at the moment of the delete.
      `CREATE TABLE removed_scheduled_runs (
        id TEXT PRIMARY KEY NOT NULL,
        date TEXT NOT NULL,
        source_json TEXT NOT NULL,
        workout_id TEXT,
        workout_revision INTEGER,
        workout_json TEXT NOT NULL,
        route_id TEXT,
        status TEXT NOT NULL,
        run_id TEXT,
        origin TEXT NOT NULL,
        locked INTEGER NOT NULL,
        plan_slot TEXT,
        revision INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL,
        removed_at INTEGER NOT NULL,
        day_run_ids TEXT NOT NULL
      ) STRICT`,
      `CREATE INDEX idx_removed_scheduled_runs_time ON removed_scheduled_runs (removed_at)`,
      `ALTER TABLE runs ADD COLUMN cp_watts REAL`,
    ],
  },
  {
    version: 16,
    statements: [
      // The ends of the line are also columns, because the search for candidates compares them.
      `ALTER TABLE stretches ADD COLUMN line TEXT`,
      `ALTER TABLE stretches ADD COLUMN start_lat REAL`,
      `ALTER TABLE stretches ADD COLUMN start_lon REAL`,
      `ALTER TABLE stretches ADD COLUMN end_lat REAL`,
      `ALTER TABLE stretches ADD COLUMN end_lon REAL`,
      `ALTER TABLE stretches ADD COLUMN source_run_id TEXT`,
      `ALTER TABLE stretches ADD COLUMN source_start_sec REAL`,
      `ALTER TABLE stretches ADD COLUMN source_end_sec REAL`,
      `ALTER TABLE stretch_attempts ADD COLUMN start_sec REAL`,
      `CREATE INDEX idx_stretch_attempts_run_id ON stretch_attempts (run_id)`,
      // Four empty columns stand for a run without GPS. A run without a row is not known yet.
      `CREATE TABLE run_boxes (
        run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        min_lat REAL,
        min_lon REAL,
        max_lat REAL,
        max_lon REAL
      ) STRICT`,
      `CREATE TABLE stretch_matches (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        stretch_id TEXT NOT NULL REFERENCES stretches(id) ON DELETE CASCADE,
        state TEXT NOT NULL CHECK (state IN ('pending', 'unreadable')),
        tries INTEGER NOT NULL,
        PRIMARY KEY (run_id, stretch_id)
      ) STRICT`,
      `CREATE INDEX idx_stretch_matches_stretch_id ON stretch_matches (stretch_id)`,
    ],
  },
  {
    version: 17,
    statements: [`ALTER TABLE run_step_results ADD COLUMN is_lap INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 18,
    statements: [
      // A new column takes the values, because SQLite cannot drop NOT NULL from a column.
      `ALTER TABLE routes ADD COLUMN climb_m REAL`,
      `UPDATE routes SET climb_m = elevation_gain_m
        WHERE CASE
          WHEN elevation_profile IS NULL THEN elevation_gain_m > 0
          ELSE elevation_profile NOT LIKE '%"source":"synthetic"%'
        END`,
      `ALTER TABLE routes DROP COLUMN elevation_gain_m`,
      `ALTER TABLE routes RENAME COLUMN climb_m TO elevation_gain_m`,
    ],
  },
  {
    version: 19,
    statements: [
      // A run in the trash has each value, except a revision without a scheduled run. A run that is gone for good has none.
      `ALTER TABLE deleted_runs ADD COLUMN purge_after INTEGER`,
      `ALTER TABLE deleted_runs ADD COLUMN rows_json TEXT`,
      // The scheduled run and the duplicates as the delete left them, so a restore sees a later change.
      `ALTER TABLE deleted_runs ADD COLUMN scheduled_revision INTEGER`,
      `ALTER TABLE deleted_runs ADD COLUMN duplicate_ids_json TEXT`,
      `CREATE INDEX idx_deleted_runs_purge_after ON deleted_runs (purge_after)
        WHERE purge_after IS NOT NULL`,
    ],
  },
  {
    version: 20,
    statements: [
      `ALTER TABLE stretches ADD COLUMN elevation_profile TEXT`,
      `ALTER TABLE stretches ADD COLUMN archived_at INTEGER`,
      `INSERT INTO stretch_matches (run_id, stretch_id, state, tries)
        SELECT r.id, s.id, 'pending', 0
        FROM stretches s JOIN runs r ON r.id = s.source_run_id
        WHERE true
        ON CONFLICT (run_id, stretch_id) DO UPDATE SET state = 'pending', tries = 0`,
    ],
  },
  {
    version: 21,
    statements: [
      // A run whose known ground is outside a stretch gets no pair, as in `stretchQueue.ts`.
      `INSERT INTO stretch_matches (run_id, stretch_id, state, tries)
        SELECT r.id, s.id, 'pending', 0
        FROM stretches s CROSS JOIN runs r LEFT JOIN run_boxes b ON b.run_id = r.id
        WHERE s.source_run_id = r.id OR (
          s.line IS NOT NULL AND (
            b.run_id IS NULL OR (
              s.start_lat BETWEEN b.min_lat AND b.max_lat
              AND s.start_lon BETWEEN b.min_lon AND b.max_lon
              AND s.end_lat BETWEEN b.min_lat AND b.max_lat
              AND s.end_lon BETWEEN b.min_lon AND b.max_lon
            )
          )
        )
        ON CONFLICT (run_id, stretch_id) DO UPDATE SET state = 'pending', tries = 0`,
    ],
  },
  {
    version: 22,
    statements: [`CREATE INDEX IF NOT EXISTS idx_cp_history_run ON cp_history (run_id)`],
  },
  {
    version: 23,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_runs_shoe_id ON runs (shoe_id) WHERE shoe_id IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS idx_stretches_route_id ON stretches (route_id)
        WHERE route_id IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS idx_scheduled_runs_route_id ON scheduled_runs (route_id)
        WHERE route_id IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS idx_predictions_date ON predictions (date)`,
      `CREATE INDEX IF NOT EXISTS idx_predictions_distance_order
        ON predictions (distance_m, date, started_at, run_id)`,
      `DROP INDEX IF EXISTS idx_predictions_distance_date`,
      `CREATE INDEX IF NOT EXISTS idx_race_predictions_date ON race_predictions (date)`,
      `CREATE INDEX IF NOT EXISTS idx_stretch_matches_pending
        ON stretch_matches (tries, run_id) WHERE state = 'pending'`,
      `CREATE INDEX IF NOT EXISTS idx_workouts_active_updated
        ON workouts (updated_at DESC, id ASC) WHERE deleted_at IS NULL`,
    ],
  },
];

/**
 * Values that isolate one stack lane run from other worktrees and across
 * parallel test files. `test/stack/vite.config.ts` computes them once before
 * test modules load and passes them through the environment.
 *
 * Each parallel file gets its own stage name and working directory
 * (`STACK_LANE_CWD`) so local workerd and SQLite state never collide.
 */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";
import * as Str from "effect/String";

/** A 13-char test stage: `test_` and a short hash of `seed`. */
const laneStage = (seed: string): string =>
  `test_${Str.padStart(8, "0")((Hash.string(seed) >>> 0).toString(16))}`;

/** Normalizes a caller-supplied stage override to DNS-safe characters. */
const normalizeStageOverride = (raw: Option.Option<string>): Option.Option<string> =>
  Option.flatMap(raw, (value) => {
    const cleaned = Str.replace(
      /^-+|-+$/g,
      "",
    )(Str.replace(/[^a-z0-9-]+/g, "-")(Str.toLowerCase(Str.trim(value))));
    return cleaned === "" ? Option.none() : Option.some(cleaned);
  });

/** Stage name for one parallel test file (at most 20 chars, always `test_`-prefixed). */
const stageForFile = (root: string, file: string, override: Option.Option<string>): string => {
  if (Option.isNone(override)) {
    return laneStage(`${root}:${file}`);
  }
  const hash = Str.slice(
    0,
    6,
  )(Str.padStart(8, "0")((Hash.string(`${override.value}:${file}`) >>> 0).toString(16)));
  const stripped = Str.replace(/^test[_-]?/, "")(override.value);
  const label = Str.slice(0, 8)(stripped);
  return label === "" ? `test_${hash}` : `test_${label}_${hash}`;
};

/** Unique project name derived from a relative test file path. */
const fileProjectName = (file: string): string =>
  Str.replaceAll("/", ":")(Str.replace(/\.test\.ts$/, "")(Str.replace(/^test\/stack\//, "")(file)));

interface LaneEnvOptions {
  readonly file: string;
  readonly laneCwdBase: string;
}

const laneEnv = (
  root: string,
  options: LaneEnvOptions,
): Effect.Effect<Readonly<Record<string, string>>> =>
  Effect.gen(function* () {
    const rawOverride = yield* Config.option(Config.String("ALCHEMY_TEST_STAGE")).pipe(
      Effect.orDie,
    );
    const stageOverride = normalizeStageOverride(rawOverride);
    const stage = stageForFile(root, options.file, stageOverride);
    const laneCwd = `${options.laneCwdBase}/${stage}`;
    return {
      ALCHEMY_STAGE: stage,
      ALCHEMY_STATE: "local",
      ALCHEMY_TEST_STAGE: stage,
      STACK_LANE_CWD: laneCwd,
      USER_STORE_TEST_HOOKS: "1",
    };
  });

interface ParallelLaneOptions {
  readonly files: ReadonlyArray<string>;
  readonly maxWorkers: number;
  readonly testTimeout: number;
  readonly hookTimeout: number;
  readonly setupFiles: ReadonlyArray<string>;
}

interface ParallelLaneProject {
  readonly test: {
    readonly name: string;
    readonly include: Array<string>;
    readonly environment: "node";
    readonly testTimeout: number;
    readonly hookTimeout: number;
    readonly setupFiles: Array<string>;
    readonly env: Record<string, string>;
  };
}

interface ParallelLaneConfig {
  readonly test: {
    readonly root: string;
    readonly pool: "forks";
    readonly fileParallelism: true;
    readonly maxWorkers: number;
    readonly projects: Array<ParallelLaneProject>;
  };
}

export const parallelLaneConfig = (
  root: string,
  options: ParallelLaneOptions,
): Effect.Effect<ParallelLaneConfig> => {
  const laneCwdBase = `${Str.replace(/\/+$/, "")(root)}/.alchemy/lanes`;
  return Effect.map(
    Effect.forEach(options.files, (file) =>
      Effect.map(laneEnv(root, { file, laneCwdBase }), (lane) => ({
        test: {
          name: fileProjectName(file),
          include: [file],
          environment: "node" as const,
          testTimeout: options.testTimeout,
          hookTimeout: options.hookTimeout,
          setupFiles: [...options.setupFiles],
          env: { ...lane },
        },
      })),
    ),
    (projects) => ({
      test: {
        root,
        pool: "forks" as const,
        fileParallelism: true as const,
        maxWorkers: options.maxWorkers,
        projects,
      },
    }),
  );
};

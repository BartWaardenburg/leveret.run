import { effectNative, strict } from "@effect/tsgo/oxlint-presets";
import { defineConfig } from "vite-plus";

/** Prose follows short sentences in plain English. The formatter does not rewrap it. */
const prosePaths = ["**/*.md"];

/**
 * The paths of other toolchains. The Xcode project and the Swift packages
 * have their own builds, and the design studies are not product code.
 */
const otherPaths = ["apps/ios/**", "swift/**", "design/**"];

/** Scripts write these files. A new run of the script replaces them. */
const writtenPaths = [
  "packages/contract/openapi.json",
  "packages/tokens/generated/**",
  "packages/ui/vectors/**",
];

/** The packages that run in Workers and in the browser: no Node built-in module or global. */
const runtimeNeutralPaths = [
  "packages/models/src/**",
  "packages/contract/src/**",
  "packages/tokens/src/**",
  "packages/ui/src/**",
  "packages/workouts/src/**",
];

export default defineConfig({
  fmt: {
    ignorePatterns: [...prosePaths, ...otherPaths, ...writtenPaths],
  },
  lint: {
    extends: [strict, effectNative],
    jsPlugins: ["./tooling/oxlint/leveret.ts"],
    plugins: ["eslint", "typescript", "unicorn", "oxc", "import", "effecttsgo"],
    categories: { correctness: "error" },
    options: {
      typeAware: true,
      typeCheck: true,
    },
    rules: {
      "typescript/no-explicit-any": "error",
      "typescript/explicit-module-boundary-types": "error",
      "typescript/consistent-type-assertions": ["error", { assertionStyle: "never" }],
      "leveret/no-throw": "error",
      "leveret/no-try-catch": "error",
      "effecttsgo/prefer-schema-tagged-error": "error",
      "func-style": ["error", "expression"],
      "import/no-default-export": "error",
      // Effect 4 marks HttpApi, Effect UI and SQL as unstable. Version bumps show breakage.
      "effecttsgo/unstable-api-usage": "off",
      // Schema classes differ by their fields and their `_tag`. A brand on each class adds no safety.
      "effecttsgo/schema-class-missing-brand": "off",
    },
    ignorePatterns: [...otherPaths, ...writtenPaths],
    overrides: [
      {
        // Alchemy loads a Worker from its default export.
        // Vite+ loads its config, and oxlint loads a plugin, the same way.
        files: [
          "alchemy.run.ts",
          "commitlint.config.mjs",
          "**/vite.config.ts",
          "apps/api/src/worker.ts",
          "apps/web/src/server.ts",
          "tooling/oxlint/*.ts",
        ],
        rules: { "import/no-default-export": "off" },
      },
      {
        // The stack file reads the process environment before the Effect runtime starts.
        files: ["alchemy.run.ts"],
        rules: { "effecttsgo/process-env": "off" },
      },
      {
        // Cloudflare Durable Object RPC exposes callable methods, including zero-argument ones.
        files: ["apps/api/src/userStore/shape.ts"],
        rules: { "effecttsgo/lazy-effect": "off" },
      },
      {
        // The client gets the message of an internal error, and never the text of a store or a library.
        files: ["apps/api/src/**"],
        rules: { "leveret/internal-error-text": "error" },
      },
      {
        // Standalone Node scripts run in hooks and CI using only Node built-ins without Effect.
        files: ["scripts/**/*.mjs"],
        rules: {
          "effecttsgo/async-function": "off",
          "effecttsgo/global-console": "off",
          "effecttsgo/global-json": "off",
          "effecttsgo/global-timers": "off",
          "effecttsgo/new-promise": "off",
          "effecttsgo/node-builtin-import": "off",
          "effecttsgo/prefer-effect-array": "off",
          "effecttsgo/prefer-effect-record": "off",
          "effecttsgo/prefer-effect-string": "off",
          "effecttsgo/process-env": "off",
        },
      },
      {
        files: runtimeNeutralPaths,
        rules: {
          "import/no-nodejs-modules": "error",
          "no-restricted-globals": ["error", "Buffer", "process", "global"],
        },
      },
    ],
  },
  test: {
    projects: ["packages/*/vite.config.ts", "apps/*/vite.config.ts", "tooling/*/vite.config.ts"],
  },
});

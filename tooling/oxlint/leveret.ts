import { definePlugin, defineRule } from "vite-plus/lint/plugins";

/**
 * Errors are values. A failure is a `Schema.TaggedError` in the error channel
 * of an Effect, not an exception. Oxlint has no `no-restricted-syntax`, so
 * this plugin bans the statement kinds.
 */
const noThrow = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow `throw`. Fail with a `Schema.TaggedError`." },
  },
  create: (context) => ({
    ThrowStatement: (node) => {
      context.report({
        node,
        message: "Do not throw. Fail with a Schema.TaggedError in the error channel.",
      });
    },
  }),
});

const noTryCatch = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow `try` statements. Use `Effect.try` or `Effect.tryPromise`." },
  },
  create: (context) => ({
    TryStatement: (node) => {
      context.report({
        node,
        message: "Do not use try. Use Effect.try or Effect.tryPromise with a typed error.",
      });
    },
  }),
});

export default definePlugin({
  meta: { name: "leveret" },
  rules: { "no-throw": noThrow, "no-try-catch": noTryCatch },
});

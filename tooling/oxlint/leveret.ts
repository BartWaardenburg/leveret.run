import { definePlugin, defineRule, type ESTree } from "vite-plus/lint/plugins";
import * as Arr from "effect/Array";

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

const ERRORS_MODULE = "@leveret/contract/Errors";

/** The names in one file that reach `InternalError`: the class, and the module that holds it. */
interface ErrorNames {
  readonly classes: Set<string>;
  readonly modules: Set<string>;
}

const importedName = ({ imported }: ESTree.ImportSpecifier): string =>
  imported.type === "Identifier" ? imported.name : imported.value;

const addImport = (names: ErrorNames, specifier: ESTree.ImportDeclarationSpecifier): void => {
  if (specifier.type === "ImportNamespaceSpecifier") {
    names.modules.add(specifier.local.name);
  } else if (specifier.type === "ImportSpecifier" && importedName(specifier) === "InternalError") {
    names.classes.add(specifier.local.name);
  }
};

const isNameIn = (expression: ESTree.Expression, names: ReadonlySet<string>): boolean =>
  expression.type === "Identifier" && names.has(expression.name);

/** The property of `object.property`, or `null` for another expression. */
const propertyOf = (
  expression: ESTree.Expression,
): { readonly object: ESTree.Expression; readonly name: string } | null =>
  expression.type === "MemberExpression" && expression.property.type === "Identifier"
    ? { object: expression.object, name: expression.property.name }
    : null;

const isInternalError = (names: ErrorNames, expression: ESTree.Expression): boolean => {
  const member = propertyOf(expression);
  return member === null
    ? isNameIn(expression, names.classes)
    : member.name === "InternalError" && isNameIn(member.object, names.modules);
};

/** The static methods of a `Schema` class that make a value. */
const CONSTRUCTORS: ReadonlySet<string> = new Set(["make", "makeEffect", "makeOption"]);

const makesInternalError = (names: ErrorNames, callee: ESTree.Expression): boolean => {
  const member = propertyOf(callee);
  return member !== null && CONSTRUCTORS.has(member.name) && isInternalError(names, member.object);
};

const isText = (field: ESTree.ObjectPropertyKind): boolean =>
  field.type === "Property" &&
  field.value.type === "Literal" &&
  typeof field.value.value === "string";

const hasOnlyText = (fields: ESTree.Argument | undefined): boolean =>
  fields?.type === "ObjectExpression" && Arr.every(fields.properties, isText);

/**
 * The client shows the message of an `InternalError`. A message from a variable
 * or a template can bring the text of a database or a library to the client.
 */
export const internalErrorText = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Allow only a string literal as the message of an `InternalError`." },
  },
  create: (context) => {
    const names: ErrorNames = { classes: new Set(), modules: new Set() };
    const check = (node: ESTree.NewExpression | ESTree.CallExpression): void => {
      if (!hasOnlyText(node.arguments[0])) {
        context.report({
          node,
          message:
            "The client gets this message. Write a string literal, or use orInternal or failInternal, which log the cause.",
        });
      }
    };
    return {
      ImportDeclaration: (node) => {
        if (node.source.value === ERRORS_MODULE) {
          Arr.forEach(node.specifiers, (specifier) => {
            addImport(names, specifier);
          });
        }
      },
      NewExpression: (node) => {
        if (isInternalError(names, node.callee)) {
          check(node);
        }
      },
      CallExpression: (node) => {
        if (makesInternalError(names, node.callee)) {
          check(node);
        }
      },
    };
  },
});

export default definePlugin({
  meta: { name: "leveret" },
  rules: {
    "no-throw": noThrow,
    "no-try-catch": noTryCatch,
    "internal-error-text": internalErrorText,
  },
});

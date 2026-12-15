/**
 * The configuration contract between the code and `.env.schema`.
 *
 * - `declaredItems` reads the items of a Varlock schema file and their tags.
 * - `readNames` finds the configuration names that a source file reads: the
 *   argument of a `Config` constructor, a property of `process.env`, and a
 *   property of a Worker `env` with an underscore in its name.
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Str from "effect/String";

interface SchemaItem {
  readonly name: string;
  /** `@tag(external)` for a value that a tool reads, not the code. `@internal` for a Varlock item. */
  readonly exempt: boolean;
}

const ITEM = /^([A-Z][A-Z0-9_]*)=/u;

/** The items of a schema file. The comment lines above an item hold its decorators. */
export const declaredItems = (schema: string): ReadonlyArray<SchemaItem> => {
  const items: Array<SchemaItem> = [];
  let comments: Array<string> = [];
  for (const line of Str.split("\n")(schema)) {
    const item = ITEM.exec(line);
    if (item !== null) {
      const decorators = Arr.join(comments, " ");
      items.push({
        name: item[1] ?? "",
        exempt: Arr.some(["@tag(external)", "@internal"], (tag) => Str.includes(tag)(decorators)),
      });
      comments = [];
    } else if (Str.startsWith("#")(line)) {
      comments.push(line);
    } else {
      comments = [];
    }
  }
  return items;
};

const PATTERNS: ReadonlyArray<RegExp> = [
  /Config\.[A-Za-z]+\(\s*"([A-Z][A-Z0-9_]*)"/gu,
  /process\.env\.([A-Z][A-Z0-9_]*)/gu,
  // A Worker env name without an underscore is a binding (`env.API`), and
  // `import.meta.env` is Vite, so both stay out.
  /(?<!meta\.)\benv\.([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)/gu,
];

/** The configuration names that one source file reads. */
export const readNames = (source: string): ReadonlyArray<string> =>
  Arr.dedupe(
    Arr.flatMap(PATTERNS, (pattern) =>
      Arr.flatMap(Arr.fromIterable(Str.matchAll(pattern)(source)), (match) =>
        match[1] === undefined ? [] : [match[1]],
      ),
    ),
  );

interface ContractReport {
  /** Read by the code, not declared in the schema. */
  readonly undeclared: ReadonlyArray<string>;
  /** Declared in the schema, read by no code, and not exempt. */
  readonly unread: ReadonlyArray<string>;
}

export const compareContract = (
  schema: ReadonlyArray<SchemaItem>,
  read: ReadonlyArray<string>,
): ContractReport => {
  const declared = Arr.map(schema, (item) => item.name);
  return {
    undeclared: Arr.sort(
      Arr.filter(Arr.dedupe(read), (name) => !Arr.contains(declared, name)),
      Str.Order,
    ),
    unread: Arr.sort(
      Arr.flatMap(schema, (item) =>
        item.exempt || Arr.contains(read, item.name) ? [] : [item.name],
      ),
      Str.Order,
    ),
  };
};

/** A source file of the contract: TypeScript outside the tests. */
const isContractSource = (file: string): boolean =>
  Str.endsWith(".ts")(file) && !Str.endsWith(".test.ts")(file) && !Str.includes("/test/")(file);

/**
 * Reads `alchemy.run.ts`, the `src` folder of each app and package, and
 * `.env.schema` from the repository root. No `node_modules` folder is read.
 */
export const readContract = (
  root: string,
): Effect.Effect<ContractReport, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const read = (file: string): Effect.Effect<string, PlatformError.PlatformError> =>
      fs.readFileString(path.join(root, file));
    const sourcesIn = (
      dir: string,
    ): Effect.Effect<ReadonlyArray<string>, PlatformError.PlatformError> =>
      Effect.flatMap(fs.exists(path.join(root, dir)), (exists) =>
        exists
          ? Effect.map(fs.readDirectory(path.join(root, dir), { recursive: true }), (files) =>
              Arr.map(files, (file) => `${dir}/${file}`),
            )
          : Effect.succeed([]),
      );
    const sourceDirs = Arr.flatten(
      yield* Effect.forEach(["apps", "packages"], (top) =>
        Effect.map(fs.readDirectory(path.join(root, top)), (names) =>
          Arr.map(names, (name) => `${top}/${name}/src`),
        ),
      ),
    );
    const files = Arr.filter(
      ["alchemy.run.ts", ...Arr.flatten(yield* Effect.forEach(sourceDirs, sourcesIn))],
      isContractSource,
    );
    const names = Arr.flatten(
      yield* Effect.forEach(files, (file) => Effect.map(read(file), readNames)),
    );
    return compareContract(declaredItems(yield* read(".env.schema")), names);
  });

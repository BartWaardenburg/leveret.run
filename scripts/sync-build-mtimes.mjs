#!/usr/bin/env node
/**
 * Preserves source file mtimes across CI build caches by content hash.
 *
 * `actions/checkout` stamps every checked-out file with the current wall-clock
 * time, which invalidates restored `.build` and `DerivedData` caches in SwiftPM
 * and Xcode. `llbuild` requires exact nanosecond mtime equality, whereas JS
 * float timestamps lose sub-microsecond precision. Before every build, `restore`
 * floors source mtimes to exact whole integer seconds (`.000000000` ns) and
 * restores recorded whole-second timestamps only when file bytes match bit for
 * bit. Changed or new files keep a floored current timestamp so compilers
 * always rebuild them.
 */

import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MANIFEST_VERSION = 2;
const SKIPPED_DIRS = new Set([".build", ".git", ".swiftpm", "DerivedData", "node_modules"]);

const toPosix = (filePath) => filePath.split("\\").join("/");

const hashFile = (absPath) => createHash("sha256").update(readFileSync(absPath)).digest("hex");

const parseJsonSafe = async (raw) =>
  Promise.resolve(raw)
    .then((text) => JSON.parse(text))
    .catch(() => null);

/**
 * Sets `absPath` to an exact whole-second timestamp (`.000000000` ns) so
 * `llbuild` records a timestamp that round-trips identically through caches.
 */
const floorToWholeSecond = (absPath, minExclusiveSec) => {
  const stat = lstatSync(absPath);
  let sec = Math.floor(stat.mtimeMs / 1000);
  if (minExclusiveSec !== undefined && sec <= minExclusiveSec) {
    sec = minExclusiveSec + 1;
  }
  utimesSync(absPath, sec, sec);
  return sec;
};

/** Walks `roots` relative to `baseDir` and returns sorted repo-relative paths. */
export const collectFiles = (baseDir, roots) => {
  const found = [];
  const visit = (absPath) => {
    if (!existsSync(absPath)) {
      return;
    }
    const stat = lstatSync(absPath);
    if (stat.isSymbolicLink()) {
      return;
    }
    if (stat.isFile()) {
      found.push(toPosix(relative(baseDir, absPath)));
      return;
    }
    if (!stat.isDirectory()) {
      return;
    }
    for (const entry of readdirSync(absPath, { withFileTypes: true })) {
      if (entry.isDirectory() && SKIPPED_DIRS.has(entry.name)) {
        continue;
      }
      visit(join(absPath, entry.name));
    }
  };
  for (const root of roots) {
    visit(resolve(baseDir, root));
  }
  found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return found;
};

/** Writes a content-hash and integer-second mtime manifest for all files under `roots`. */
export const saveMtimes = (baseDir, manifestPath, roots) => {
  const files = {};
  for (const relPath of collectFiles(baseDir, roots)) {
    const absPath = join(baseDir, relPath);
    const stat = lstatSync(absPath);
    files[relPath] = {
      sha256: hashFile(absPath),
      mtimeSec: Math.floor(stat.mtimeMs / 1000),
    };
  }
  const absManifest = resolve(baseDir, manifestPath);
  mkdirSync(dirname(absManifest), { recursive: true });
  writeFileSync(
    absManifest,
    `${JSON.stringify({ version: MANIFEST_VERSION, files }, null, 2)}\n`,
    "utf8",
  );
  return { saved: Object.keys(files).length };
};

/**
 * Restores recorded whole-second mtimes for files whose bytes match the
 * manifest SHA-256, and floors all other files (including on cold cache misses
 * or corrupt manifests) to whole seconds before the build starts.
 */
export const restoreMtimes = async (baseDir, manifestPath, roots) => {
  const collected = collectFiles(baseDir, roots);
  const absManifest = resolve(baseDir, manifestPath);
  const parsed = existsSync(absManifest)
    ? await parseJsonSafe(readFileSync(absManifest, "utf8"))
    : null;

  if (
    parsed === null ||
    typeof parsed !== "object" ||
    parsed.version !== MANIFEST_VERSION ||
    parsed.files === null ||
    typeof parsed.files !== "object"
  ) {
    for (const relPath of collected) {
      floorToWholeSecond(join(baseDir, relPath));
    }
    return {
      manifestFound: false,
      restored: 0,
      floored: collected.length,
      changed: collected.length,
    };
  }

  let restored = 0;
  let floored = 0;
  let changed = 0;
  for (const relPath of collected) {
    const absPath = join(baseDir, relPath);
    const entry = parsed.files[relPath];
    const hasValidEntry =
      entry !== null &&
      typeof entry === "object" &&
      typeof entry.sha256 === "string" &&
      Number.isInteger(entry.mtimeSec);

    if (hasValidEntry && hashFile(absPath) === entry.sha256) {
      utimesSync(absPath, entry.mtimeSec, entry.mtimeSec);
      restored += 1;
      continue;
    }

    const minExclusive =
      entry !== null && typeof entry === "object" && Number.isInteger(entry.mtimeSec)
        ? entry.mtimeSec
        : undefined;
    floorToWholeSecond(absPath, minExclusive);
    floored += 1;
    changed += 1;
  }
  return { manifestFound: true, restored, floored, changed };
};

const runCli = async (argv) => {
  const [command, manifestPath, ...roots] = argv;
  if ((command !== "save" && command !== "restore") || !manifestPath || roots.length === 0) {
    console.error("Usage: node scripts/sync-build-mtimes.mjs <save|restore> <manifest> <paths...>");
    process.exitCode = 1;
    return;
  }
  const baseDir = process.cwd();
  if (command === "save") {
    const { saved } = saveMtimes(baseDir, manifestPath, roots);
    console.log(`Saved mtime manifest for ${saved} files to ${manifestPath}.`);
    return;
  }
  const result = await restoreMtimes(baseDir, manifestPath, roots);
  if (!result.manifestFound) {
    console.log(
      `No valid mtime manifest at ${manifestPath}; floored ${result.floored} files to whole seconds.`,
    );
    return;
  }
  console.log(
    `Restored mtimes for ${result.restored} unchanged files (floored ${result.changed} changed or new).`,
  );
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli(process.argv.slice(2));
}

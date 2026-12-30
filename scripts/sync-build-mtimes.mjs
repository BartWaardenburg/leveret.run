#!/usr/bin/env node
/**
 * Preserves source file mtimes across CI build caches by content hash.
 *
 * `actions/checkout` stamps every checked-out file with the current wall-clock
 * time, which is newer than restored `.build` or `DerivedData` caches and
 * forces SwiftPM and Xcode to recompile unchanged targets. This script records
 * each file's SHA-256 and mtime inside the cache directory, then restores the
 * recorded mtime only when the file bytes match bit for bit. Any changed or
 * new file keeps its checkout timestamp so compilers always rebuild it.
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

const MANIFEST_VERSION = 1;
const SKIPPED_DIRS = new Set([".build", ".git", ".swiftpm", "DerivedData", "node_modules"]);

const toPosix = (filePath) => filePath.split("\\").join("/");

const hashFile = (absPath) => createHash("sha256").update(readFileSync(absPath)).digest("hex");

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

/** Writes a content-hash and mtime manifest for all files under `roots`. */
export const saveMtimes = (baseDir, manifestPath, roots) => {
  const files = {};
  for (const relPath of collectFiles(baseDir, roots)) {
    const absPath = join(baseDir, relPath);
    const stat = lstatSync(absPath);
    files[relPath] = {
      sha256: hashFile(absPath),
      mtimeMs: stat.mtimeMs,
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
 * Restores recorded mtimes for files whose bytes match the manifest SHA-256.
 * Files whose bytes differ or that are absent from the manifest keep their
 * current checkout mtime.
 */
export const restoreMtimes = (baseDir, manifestPath, roots) => {
  const absManifest = resolve(baseDir, manifestPath);
  if (!existsSync(absManifest)) {
    return { manifestFound: false, restored: 0, unchangedSkipped: 0, changed: 0 };
  }
  const parsed = JSON.parse(readFileSync(absManifest, "utf8"));
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    parsed.version !== MANIFEST_VERSION ||
    parsed.files === null ||
    typeof parsed.files !== "object"
  ) {
    return { manifestFound: false, restored: 0, unchangedSkipped: 0, changed: 0 };
  }

  let restored = 0;
  let unchangedSkipped = 0;
  let changed = 0;
  for (const relPath of collectFiles(baseDir, roots)) {
    const entry = parsed.files[relPath];
    if (
      entry === undefined ||
      typeof entry.sha256 !== "string" ||
      typeof entry.mtimeMs !== "number"
    ) {
      changed += 1;
      continue;
    }
    const absPath = join(baseDir, relPath);
    if (hashFile(absPath) !== entry.sha256) {
      changed += 1;
      continue;
    }
    const current = lstatSync(absPath).mtimeMs;
    if (Math.abs(current - entry.mtimeMs) < 1) {
      unchangedSkipped += 1;
      continue;
    }
    const seconds = entry.mtimeMs / 1000;
    utimesSync(absPath, seconds, seconds);
    restored += 1;
  }
  return { manifestFound: true, restored, unchangedSkipped, changed };
};

const runCli = (argv) => {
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
  const result = restoreMtimes(baseDir, manifestPath, roots);
  if (!result.manifestFound) {
    console.log(`No mtime manifest at ${manifestPath}; skipping restore.`);
    return;
  }
  console.log(
    `Restored mtimes for ${result.restored} unchanged files (${result.unchangedSkipped} already matched, ${result.changed} changed or new).`,
  );
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}

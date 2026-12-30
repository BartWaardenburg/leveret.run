import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { restoreMtimes, saveMtimes } from "./sync-build-mtimes.mjs";

const scriptPath = fileURLToPath(new URL("./sync-build-mtimes.mjs", import.meta.url));

test("restores mtimes only for files with identical content hashes", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-mtimes-"));
  const srcDir = join(dir, "swift", "Pkg", "Sources");
  const buildDir = join(dir, "swift", "Pkg", ".build");
  mkdirSync(srcDir, { recursive: true });
  mkdirSync(buildDir, { recursive: true });

  const unchanged = join(srcDir, "Unchanged.swift");
  const edited = join(srcDir, "Edited.swift");
  const added = join(srcDir, "Added.swift");
  const ignoredBuild = join(buildDir, "cached.o");
  writeFileSync(unchanged, "let a = 1\n", "utf8");
  writeFileSync(edited, "let b = 1\n", "utf8");
  writeFileSync(ignoredBuild, "binary", "utf8");

  const oldSec = 1_767_225_600;
  utimesSync(unchanged, oldSec, oldSec);
  utimesSync(edited, oldSec, oldSec);

  const manifest = join("swift", "Pkg", ".build", ".source-mtimes.json");
  const saved = saveMtimes(dir, manifest, ["swift/Pkg"]);
  assert.equal(saved.saved, 2);

  // Simulate a fresh checkout that stamps every file with a newer timestamp.
  const checkoutSec = 1_798_632_000;
  utimesSync(unchanged, checkoutSec, checkoutSec);
  writeFileSync(edited, "let b = 2\n", "utf8");
  utimesSync(edited, checkoutSec, checkoutSec);
  writeFileSync(added, "let c = 3\n", "utf8");
  utimesSync(added, checkoutSec, checkoutSec);

  const restored = restoreMtimes(dir, manifest, ["swift/Pkg"]);
  assert.deepEqual(restored, {
    manifestFound: true,
    restored: 1,
    unchangedSkipped: 0,
    changed: 2,
  });
  assert.equal(Math.trunc(statSync(unchanged).mtimeMs), oldSec * 1000);
  assert.equal(Math.trunc(statSync(edited).mtimeMs), checkoutSec * 1000);
  assert.equal(Math.trunc(statSync(added).mtimeMs), checkoutSec * 1000);

  rmSync(dir, { recursive: true, force: true });
});

test("skips cleanly when no manifest exists", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-mtimes-empty-"));
  const result = spawnSync(
    process.execPath,
    [scriptPath, "restore", ".build/.source-mtimes.json", "swift"],
    { cwd: dir, encoding: "utf8" },
  );
  assert.equal(result.status, 0);
  assert.match(result.stdout, /skipping restore/i);
  rmSync(dir, { recursive: true, force: true });
});

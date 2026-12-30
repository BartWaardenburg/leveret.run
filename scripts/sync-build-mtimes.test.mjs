import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { restoreMtimes, saveMtimes } from "./sync-build-mtimes.mjs";

const scriptPath = fileURLToPath(new URL("./sync-build-mtimes.mjs", import.meta.url));

test("floors sub-second mtimes before build and restores exact nanosecond equality for unchanged files", async () => {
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

  // Give files sub-second timestamps like a real git checkout on ext4 or APFS.
  utimesSync(unchanged, 1_767_225_626.625, 1_767_225_626.625);
  utimesSync(edited, 1_767_225_626.875, 1_767_225_626.875);

  const manifest = join("swift", "Pkg", ".build", ".source-mtimes.json");
  // Cold run: restore floors all files to exact whole seconds before the build.
  const cold = await restoreMtimes(dir, manifest, ["swift/Pkg"]);
  assert.deepEqual(cold, { manifestFound: false, restored: 0, floored: 2, changed: 2 });

  const buildMtimeNs = statSync(unchanged, { bigint: true }).mtimeNs;
  assert.equal(buildMtimeNs, 1_767_225_626_000_000_000n);

  const saved = saveMtimes(dir, manifest, ["swift/Pkg"]);
  assert.equal(saved.saved, 2);

  // Simulate a fresh checkout that stamps every file with a newer sub-second timestamp.
  const checkoutFloat = 1_798_632_000.375;
  utimesSync(unchanged, checkoutFloat, checkoutFloat);
  writeFileSync(edited, "let b = 2\n", "utf8");
  utimesSync(edited, checkoutFloat, checkoutFloat);
  writeFileSync(added, "let c = 3\n", "utf8");
  utimesSync(added, checkoutFloat, checkoutFloat);

  const restored = await restoreMtimes(dir, manifest, ["swift/Pkg"]);
  assert.deepEqual(restored, {
    manifestFound: true,
    restored: 1,
    floored: 2,
    changed: 2,
  });
  // Unchanged file must match the build-time timestamp to the exact nanosecond.
  assert.equal(statSync(unchanged, { bigint: true }).mtimeNs, buildMtimeNs);
  assert.equal(statSync(edited, { bigint: true }).mtimeNs, 1_798_632_000_000_000_000n);
  assert.equal(statSync(added, { bigint: true }).mtimeNs, 1_798_632_000_000_000_000n);

  rmSync(dir, { recursive: true, force: true });
});

test("treats corrupt manifests and null file entries as missing without failing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-mtimes-corrupt-"));
  const srcDir = join(dir, "swift", "Pkg");
  mkdirSync(srcDir, { recursive: true });
  const source = join(srcDir, "App.swift");
  writeFileSync(source, "let x = 1\n", "utf8");

  const truncated = join(dir, "truncated.json");
  writeFileSync(truncated, "{bad json", "utf8");
  const r1 = await restoreMtimes(dir, truncated, ["swift/Pkg"]);
  assert.equal(r1.manifestFound, false);
  assert.equal(r1.floored, 1);

  const nullEntry = join(dir, "null-entry.json");
  writeFileSync(
    nullEntry,
    JSON.stringify({ version: 2, files: { "swift/Pkg/App.swift": null } }),
    "utf8",
  );
  const r2 = await restoreMtimes(dir, nullEntry, ["swift/Pkg"]);
  assert.equal(r2.manifestFound, true);
  assert.equal(r2.restored, 0);
  assert.equal(r2.changed, 1);

  const cli = spawnSync(process.execPath, [scriptPath, "restore", truncated, "swift/Pkg"], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(cli.status, 0);
  assert.match(cli.stdout, /floored 1 files/i);

  rmSync(dir, { recursive: true, force: true });
});

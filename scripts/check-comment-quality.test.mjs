import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { scanProposedEdit, scanSourceText, scanUnifiedDiff } from "./check-comment-quality.mjs";

const emDash = String.fromCodePoint(0x2014);
const scriptPath = fileURLToPath(new URL("./check-comment-quality.mjs", import.meta.url));

test("flags narration, edit history, and em-dash comments across TypeScript and Swift", () => {
  const tsSource = [
    "// Here we load the workout",
    "// Previously this returned null",
    `// One ${emDash} two`,
    "// Avoid division by zero when duration is 0",
  ].join("\n");
  assert.deepEqual(
    scanSourceText("packages/models/src/Fitness.ts", tsSource).map(({ kind, line }) => ({
      kind,
      line,
    })),
    [
      { kind: "narration", line: 1 },
      { kind: "history", line: 2 },
      { kind: "em-dash", line: 3 },
    ],
  );

  const swiftSource = "// Step 1 build the step state machine\nlet x = 1\n";
  assert.equal(scanSourceText("swift/LeveretCore/Sources/Workout.swift", swiftSource).length, 1);
});

test("ignores comments inside multiline template strings", () => {
  const source = "const text = `\n// Here we are inside a string\n`;\n";
  assert.deepEqual(scanSourceText("apps/web/src/app/App.ts", source), []);
});

test("scans unified diffs and proposed Claude edits", () => {
  const diff = [
    "+++ b/apps/api/src/routes.ts",
    "@@ -1,0 +1,2 @@",
    "+// Here we handle the request",
    "+export const ok = true;",
  ].join("\n");
  assert.equal(scanUnifiedDiff(diff).length, 1);

  const findings = scanProposedEdit(
    {
      tool_input: {
        file_path: "apps/api/src/routes.ts",
        old_string: "export const ok = true;",
        new_string: "// Previously this threw\nexport const ok = true;",
      },
    },
    () => "export const ok = true;\n",
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.kind, "history");
});

test("fails with a non-zero exit status when git fails", (context) => {
  const emptyDir = mkdtempSync(join(tmpdir(), "leveret-comment-quality-"));
  context.after(() => {
    rmSync(emptyDir, { recursive: true, force: true });
  });
  const result = spawnSync(process.execPath, [scriptPath, "--all"], {
    cwd: emptyDir,
    encoding: "utf8",
    env: { ...process.env, GIT_DIR: "/nonexistent" },
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /\bgit\b/i);
});

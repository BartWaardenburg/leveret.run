import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { validateKnowledgeArchitecture } from "./check-knowledge-architecture.mjs";

const tempDirs = [];

const makeTempDir = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const writeRepoFile = (root, relativePath, content) => {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content);
};

const createMinimalRepo = ({
  overviewContent = null,
  overviewLayout = "apps/api              API Worker\npackages/models       Pure models\n",
  repoMapRows = [
    "| `apps/api/` | API Worker | None |",
    "| `packages/models/` | Pure models | None |",
  ],
  extraFiles = [],
  untrackedFiles = [],
} = {}) => {
  const root = makeTempDir("leveret-knowledge-arch-");

  writeRepoFile(
    root,
    "scripts/knowledge-surfaces.json",
    JSON.stringify(
      {
        schemaVersion: 2,
        entryPoints: [],
        maintainerDocs: {
          index: "docs/README.md",
          rootDocuments: [],
          documents: [
            { path: "docs/README.md", section: "entry-point" },
            { path: "docs/architecture/overview.md", section: "architecture" },
            { path: "docs/development/repo-map.md", section: "development" },
          ],
          ignoredWorktreePrefixes: [],
        },
        skills: {
          canonicalRoot: ".agents/skills",
          adapterRoots: [],
          generator: "scripts/generate-agent-adapters.mjs",
        },
        agents: {
          canonicalRoot: ".agents/agents",
          adapterRoots: [],
        },
        hostRules: [],
        trustBoundary: {
          automatedPrivateToPublic: false,
          forbiddenRoutePrefixes: [],
          forbiddenReferencePatterns: [],
        },
      },
      null,
      2,
    ),
  );
  writeRepoFile(root, "scripts/generate-agent-adapters.mjs", "// stub\n");
  writeRepoFile(
    root,
    ".agents/skills/review/SKILL.md",
    "---\nname: review\ndescription: Review changes.\n---\n\n# Review\n",
  );
  writeRepoFile(
    root,
    ".agents/agents/reviewer.md",
    "---\nname: reviewer\ndescription: Review code.\n---\n\n# Reviewer\n",
  );
  writeRepoFile(root, ".agents/rules/core.md", '---\npaths:\n  - "apps/**"\n---\n\n# Core\n');
  writeRepoFile(
    root,
    "docs/README.md",
    [
      "# Docs",
      "",
      "- [Overview](architecture/overview.md)",
      "- [Repo map](development/repo-map.md)",
      "",
    ].join("\n"),
  );
  writeRepoFile(
    root,
    "docs/architecture/overview.md",
    overviewContent ??
      [
        "# Architecture overview",
        "",
        "## Repository layout",
        "",
        "```text",
        overviewLayout.trimEnd(),
        "```",
        "",
      ].join("\n"),
  );
  writeRepoFile(
    root,
    "docs/development/repo-map.md",
    [
      "# Repository map",
      "",
      "## Workspace layout",
      "",
      "| Path | Ownership | Key constraints |",
      "|---|---|---|",
      ...repoMapRows,
      "",
    ].join("\n"),
  );
  writeRepoFile(root, "apps/api/index.ts", "export const ok = true;\n");
  writeRepoFile(root, "packages/models/index.ts", "export const ok = true;\n");
  for (const file of extraFiles) {
    writeRepoFile(root, file, "export const ok = true;\n");
  }

  const init = spawnSync("git", ["-c", "core.excludesFile=/dev/null", "init", "--quiet"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(init.status, 0, init.stderr);
  const add = spawnSync("git", ["-c", "core.excludesFile=/dev/null", "add", "-f", "--", "."], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(add.status, 0, add.stderr);
  for (const file of untrackedFiles) {
    writeRepoFile(root, file, "export const untracked = true;\n");
  }
  return root;
};

test("validates the live repository knowledge architecture", () => {
  assert.deepEqual(validateKnowledgeArchitecture(), []);
});

test("fails when docs/architecture/overview.md names a missing path", () => {
  const root = createMinimalRepo({
    overviewLayout: [
      "apps/api              API Worker",
      "apps/router           Container: Valhalla",
      "packages/models       Pure models",
    ].join("\n"),
  });
  assert.deepEqual(validateKnowledgeArchitecture({ root }), [
    "docs/architecture/overview.md names a missing path: apps/router",
  ]);
});

test("fails when docs/development/repo-map.md omits a tracked workspace directory", () => {
  const root = createMinimalRepo({
    extraFiles: ["packages/extra/index.ts"],
  });
  assert.deepEqual(validateKnowledgeArchitecture({ root }), [
    "docs/development/repo-map.md does not list packages/extra",
  ]);
});

test("fails when docs/development/repo-map.md names a missing or untracked path", () => {
  const root = createMinimalRepo({
    repoMapRows: [
      "| `apps/api/` | API Worker | None |",
      "| `apps/untracked/` | Untracked dir | None |",
      "| `packages/models/` | Pure models | None |",
    ],
    untrackedFiles: ["apps/untracked/index.ts"],
  });
  assert.deepEqual(validateKnowledgeArchitecture({ root }), [
    "docs/development/repo-map.md names a missing path: apps/untracked/",
  ]);
});

test("fails when docs/architecture/overview.md has a missing or empty Repository layout block", () => {
  const missingBlock = createMinimalRepo({
    overviewContent: [
      "# Architecture overview",
      "",
      "## Repository layout",
      "",
      "## Later section",
      "",
      "```text",
      "apps/api              API Worker",
      "```",
      "",
    ].join("\n"),
  });
  assert.deepEqual(validateKnowledgeArchitecture({ root: missingBlock }), [
    "docs/architecture/overview.md is missing a text block under Repository layout",
  ]);

  const emptyBlock = createMinimalRepo({
    overviewContent: [
      "# Architecture overview",
      "",
      "## Repository layout",
      "",
      "```text",
      "```",
      "",
    ].join("\n"),
  });
  assert.deepEqual(validateKnowledgeArchitecture({ root: emptyBlock }), [
    "docs/architecture/overview.md is missing a text block under Repository layout",
  ]);
});

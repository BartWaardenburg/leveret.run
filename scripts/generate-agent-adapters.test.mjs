import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { generateAgentAdapters } from "./generate-agent-adapters.mjs";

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

const createRepo = (root = makeTempDir("leveret-agent-adapters-")) => {
  const skill = join(root, ".agents", "skills", "review");
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, "SKILL.md"),
    "---\nname: review\ndescription: Review a Leveret change.\n---\n\n# Review\n",
  );
  const agents = join(root, ".agents", "agents");
  mkdirSync(agents, { recursive: true });
  writeFileSync(
    join(agents, "effect-backend-reviewer.md"),
    "---\nname: effect-backend-reviewer\ndescription: Reviews Effect backend changes.\ntools: Glob, Grep, Read, Bash\n---\n\nReview backend code.\n",
  );
  writeFileSync(
    join(agents, "_template.md"),
    "---\nname: agent-name\ndescription: Template.\n---\n\nTemplate body.\n",
  );
  const rules = join(root, ".agents", "rules");
  mkdirSync(rules, { recursive: true });
  writeFileSync(
    join(rules, "contract.md"),
    '---\npaths:\n  - "packages/contract/**"\n---\n\n# Contract rules\n',
  );
  return root;
};

const git = (cwd, args) => {
  const result = spawnSync("git", ["-c", "core.excludesFile=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
};

const createTrackedRepo = () => {
  const root = createRepo();
  git(root, ["init", "--quiet"]);
  git(root, ["add", "-f", "--", ".agents"]);
  return root;
};

test("generates Claude and Codex adapters from canonical .agents sources", () => {
  const repoRoot = createRepo();
  const result = generateAgentAdapters({ repoRoot });
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, [
    ".claude/agents/effect-backend-reviewer.md",
    ".claude/rules/contract.md",
    ".claude/skills/review/SKILL.md",
    ".codex/agents/effect-backend-reviewer.toml",
  ]);
  const generatedSkill = readFileSync(
    join(repoRoot, ".claude", "skills", "review", "SKILL.md"),
    "utf8",
  );
  assert.match(generatedSkill, /Generated from \.agents\/skills/);
  assert.match(generatedSkill, /# Review/);
  assert.equal(existsSync(join(repoRoot, ".claude", "agents", "_template.md")), false);
  assert.equal(existsSync(join(repoRoot, ".codex", "agents", "_template.toml")), false);
  const checkResult = generateAgentAdapters({ check: true, repoRoot });
  assert.deepEqual(checkResult, { ok: true, value: [] });
});

test("check mode reports drift without overwriting files", () => {
  const repoRoot = createRepo();
  generateAgentAdapters({ repoRoot });
  const target = join(repoRoot, ".claude", "skills", "review", "SKILL.md");
  writeFileSync(target, "manually edited\n");
  assert.deepEqual(generateAgentAdapters({ check: true, repoRoot }), {
    ok: true,
    value: [".claude/skills/review/SKILL.md"],
  });
  assert.equal(readFileSync(target, "utf8"), "manually edited\n");
});

test("rejects skill directory and frontmatter name drift", () => {
  const repoRoot = createRepo();
  const target = join(repoRoot, ".agents", "skills", "review", "SKILL.md");
  writeFileSync(
    target,
    "---\nname: ship\ndescription: Review a Leveret change.\n---\n\n# Review\n",
  );
  const result = generateAgentAdapters({ repoRoot });
  assert.equal(result.ok, false);
  assert.match(result.error, /name ship does not match directory review/);
});

test("generates Codex custom agent TOML and rejects invalid descriptions or bodies", () => {
  const repoRoot = createRepo();
  generateAgentAdapters({ repoRoot });
  const destination = join(repoRoot, ".codex", "agents", "effect-backend-reviewer.toml");
  assert.equal(
    readFileSync(destination, "utf8"),
    [
      "# Generated from .agents/agents. Do not edit.",
      'name = "effect-backend-reviewer"',
      'description = "Reviews Effect backend changes."',
      "developer_instructions = '''",
      "Review backend code.",
      "'''",
      "",
    ].join("\n"),
  );

  const source = join(repoRoot, ".agents", "agents", "effect-backend-reviewer.md");
  writeFileSync(
    source,
    '---\nname: effect-backend-reviewer\ndescription: "Quoted"\n---\n\nBody.\n',
  );
  const quoted = generateAgentAdapters({ repoRoot });
  assert.equal(quoted.ok, false);
  assert.match(quoted.error, /plain one-line value/);

  writeFileSync(
    source,
    "---\nname: effect-backend-reviewer\ndescription: Plain.\n---\n\nA ''' B\n",
  );
  const tripleQuote = generateAgentAdapters({ repoRoot });
  assert.equal(tripleQuote.ok, false);
  assert.match(tripleQuote.error, /contains '''/);
});

test("retires tracked stale adapters and leaves untracked adapters alone", () => {
  const repoRoot = createTrackedRepo();
  generateAgentAdapters({ repoRoot });
  rmSync(join(repoRoot, ".agents", "rules", "contract.md"));

  const skipped = [];
  assert.deepEqual(
    generateAgentAdapters({ check: true, onSkip: (path) => skipped.push(path), repoRoot }),
    { ok: true, value: [] },
  );
  assert.deepEqual(skipped, [".claude/rules/contract.md"]);

  git(repoRoot, ["add", "-f", "--", ".claude", ".codex"]);
  assert.deepEqual(generateAgentAdapters({ check: true, repoRoot }), {
    ok: true,
    value: [".claude/rules/contract.md"],
  });
  generateAgentAdapters({ repoRoot });
  assert.equal(existsSync(join(repoRoot, ".claude", "rules", "contract.md")), false);
});

test("copies and retires skill companion files", () => {
  const repoRoot = createTrackedRepo();
  const refPath = join(repoRoot, ".agents", "skills", "review", "references", "guide.md");
  mkdirSync(dirname(refPath), { recursive: true });
  writeFileSync(refPath, "# Guide\n");
  generateAgentAdapters({ repoRoot });
  assert.equal(
    readFileSync(join(repoRoot, ".claude", "skills", "review", "references", "guide.md"), "utf8"),
    "# Guide\n",
  );
  git(repoRoot, ["add", "-f", "--", ".claude", ".codex"]);
  rmSync(refPath);
  generateAgentAdapters({ repoRoot });
  assert.equal(
    existsSync(join(repoRoot, ".claude", "skills", "review", "references", "guide.md")),
    false,
  );
});

test("CLI rejects unknown arguments", () => {
  const result = spawnSync(
    process.execPath,
    ["scripts/generate-agent-adapters.mjs", "--check", "--unknown"],
    {
      cwd: join(import.meta.dirname, ".."),
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "" },
    },
  );
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "generate-agent-adapters: unknown argument: --unknown\n");
});

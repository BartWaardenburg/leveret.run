#!/usr/bin/env node
/**
 * Generate skill, reviewer-agent, and rule adapters from the client-neutral
 * `.agents/skills`, `.agents/agents`, and `.agents/rules` source trees.
 *
 * Codex and other Agent Skills clients consume `.agents/skills` directly.
 * Claude receives byte-stable generated copies under `.claude/skills`,
 * `.claude/agents`, and `.claude/rules`. Codex loads custom agents only from
 * `.codex/agents/*.toml`, so each reviewer agent also gets a generated TOML
 * file there.
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_GENERATED_MARKER = "<!-- Generated from .agents/skills. Do not edit. -->";
const AGENT_GENERATED_MARKER = "<!-- Generated from .agents/agents. Do not edit. -->";
const RULE_GENERATED_MARKER = "<!-- Generated from .agents/rules. Do not edit. -->";
const CODEX_AGENT_GENERATED_MARKER = "# Generated from .agents/agents. Do not edit.";
const ADAPTER_ROOTS = [".claude", ".codex"];
const AGENT_TEMPLATE_NAME = "_template.md";

const ok = (value) => ({ ok: true, value });
const err = (error) => ({ ok: false, error });

const parseFrontmatter = (text, sourcePath, requireName) => {
  const match = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) {
    return err(`${sourcePath}: missing YAML frontmatter`);
  }
  if (!requireName) {
    return ok({ body: match[2], frontmatter: match[1] });
  }
  const nameMatch = match[1].match(/^name:\s*([a-z0-9-]+)\s*$/m);
  if (!nameMatch) {
    return err(`${sourcePath}: missing valid name`);
  }
  return ok({ body: match[2], frontmatter: match[1], name: nameMatch[1] });
};

const renderAdapter = ({ body, frontmatter }, marker) =>
  `---\n${frontmatter}\n---\n${marker}\n${body}`;

const gitEnv = () => {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return env;
};

const repoPath = (repoRoot, path) => relative(repoRoot, path).replaceAll("\\", "/");

/**
 * Repository-relative paths under the adapter roots that Git tracks, or `null`
 * when git cannot answer.
 */
const trackedAdapterPaths = (repoRoot) => {
  const result = spawnSync("git", ["ls-files", "-z", "--", ...ADAPTER_ROOTS], {
    cwd: repoRoot,
    encoding: "utf8",
    env: gitEnv(),
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    return null;
  }
  return new Set(result.stdout.split("\0").filter((path) => path.length > 0));
};

const isTracked = (tracked, relativePath) => tracked === null || tracked.has(relativePath);

const pruneEmptyDirs = (dir) => {
  if (!existsSync(dir)) {
    return;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      pruneEmptyDirs(join(dir, entry.name));
    }
  }
  if (readdirSync(dir).length === 0) {
    rmdirSync(dir);
  }
};

const companionFiles = (skillDir, prefix = "") => {
  const root = join(skillDir, prefix);
  if (!existsSync(root)) {
    return [];
  }
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      return companionFiles(skillDir, relativePath);
    }
    return relativePath === "SKILL.md" ? [] : [relativePath];
  });
};

const canonicalSkills = (repoRoot) => {
  const sourceRoot = join(repoRoot, ".agents", "skills");
  if (!existsSync(sourceRoot)) {
    return err(`missing canonical skill root: ${repoPath(repoRoot, sourceRoot)}`);
  }
  const items = [];
  for (const entry of readdirSync(sourceRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const sourcePath = join(sourceRoot, entry.name, "SKILL.md");
    if (!existsSync(sourcePath)) {
      return err(`missing canonical skill: ${repoPath(repoRoot, sourcePath)}`);
    }
    const parsed = parseFrontmatter(
      readFileSync(sourcePath, "utf8"),
      repoPath(repoRoot, sourcePath),
      true,
    );
    if (!parsed.ok) {
      return parsed;
    }
    if (parsed.value.name !== entry.name) {
      return err(
        `${repoPath(repoRoot, sourcePath)}: name ${parsed.value.name} does not match directory ${entry.name}`,
      );
    }
    items.push({ ...parsed.value, sourcePath });
  }
  return ok(items.toSorted((left, right) => left.name.localeCompare(right.name)));
};

const skillAdapterPath = (repoRoot, name) => join(repoRoot, ".claude", "skills", name, "SKILL.md");

const staleGeneratedSkillAdapters = (repoRoot, names) => {
  const root = join(repoRoot, ".claude", "skills");
  if (!existsSync(root)) {
    return [];
  }
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !names.has(entry.name))
    .map((entry) => join(root, entry.name, "SKILL.md"))
    .filter(
      (path) => existsSync(path) && readFileSync(path, "utf8").includes(SKILL_GENERATED_MARKER),
    );
};

const retireStaleSkillAdapters = (repoRoot, names, check, tracked, onSkip) => {
  const drifted = [];
  for (const stalePath of staleGeneratedSkillAdapters(repoRoot, names)) {
    const staleRelative = repoPath(repoRoot, stalePath);
    if (!isTracked(tracked, staleRelative)) {
      onSkip(staleRelative);
      continue;
    }
    const staleDir = dirname(stalePath);
    for (const file of [...companionFiles(staleDir), "SKILL.md"]) {
      const fileRelative = repoPath(repoRoot, join(staleDir, file));
      const owned = file === "SKILL.md" || (tracked !== null && tracked.has(fileRelative));
      if (!owned) {
        onSkip(fileRelative);
        continue;
      }
      drifted.push(fileRelative);
      if (!check) {
        rmSync(join(staleDir, file), { force: true });
      }
    }
    if (!check) {
      pruneEmptyDirs(staleDir);
    }
  }
  return drifted;
};

const syncFile = (repoRoot, destination, expected, check) => {
  const current = existsSync(destination) ? readFileSync(destination, "utf8") : null;
  if (current === expected) {
    return null;
  }
  if (!check) {
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, expected);
  }
  return repoPath(repoRoot, destination);
};

const syncSkillCompanions = (repoRoot, skill, destination, check, tracked, onSkip) => {
  const drifted = [];
  const sourceDir = dirname(skill.sourcePath);
  const expectedCompanions = companionFiles(sourceDir);
  for (const companion of expectedCompanions) {
    const companionSource = readFileSync(join(sourceDir, companion), "utf8");
    const companionChanged = syncFile(
      repoRoot,
      join(dirname(destination), companion),
      companionSource,
      check,
    );
    if (companionChanged !== null) {
      drifted.push(companionChanged);
    }
  }

  const expectedSet = new Set(expectedCompanions);
  for (const orphan of companionFiles(dirname(destination))) {
    if (expectedSet.has(orphan)) {
      continue;
    }
    const orphanPath = join(dirname(destination), orphan);
    const orphanRelative = repoPath(repoRoot, orphanPath);
    if (!isTracked(tracked, orphanRelative)) {
      onSkip(orphanRelative);
      continue;
    }
    drifted.push(orphanRelative);
    if (!check) {
      rmSync(orphanPath, { force: true });
    }
  }
  return drifted;
};

const generateSkillAdapters = (repoRoot, check, tracked, onSkip) => {
  const result = canonicalSkills(repoRoot);
  if (!result.ok) {
    return result;
  }
  const skills = result.value;
  const drifted = [];
  for (const skill of skills) {
    const destination = skillAdapterPath(repoRoot, skill.name);
    const changed = syncFile(
      repoRoot,
      destination,
      renderAdapter(skill, SKILL_GENERATED_MARKER),
      check,
    );
    if (changed !== null) {
      drifted.push(changed);
    }
    drifted.push(...syncSkillCompanions(repoRoot, skill, destination, check, tracked, onSkip));
  }

  const names = new Set(skills.map(({ name }) => name));
  drifted.push(...retireStaleSkillAdapters(repoRoot, names, check, tracked, onSkip));
  return ok(drifted);
};

const canonicalAgents = (repoRoot) => {
  const sourceRoot = join(repoRoot, ".agents", "agents");
  if (!existsSync(sourceRoot)) {
    return err(`missing canonical agent root: ${repoPath(repoRoot, sourceRoot)}`);
  }
  const items = [];
  for (const entry of readdirSync(sourceRoot, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name === AGENT_TEMPLATE_NAME) {
      continue;
    }
    const sourcePath = join(sourceRoot, entry.name);
    const expectedName = basename(entry.name, ".md");
    const parsed = parseFrontmatter(
      readFileSync(sourcePath, "utf8"),
      repoPath(repoRoot, sourcePath),
      true,
    );
    if (!parsed.ok) {
      return parsed;
    }
    if (parsed.value.name !== expectedName) {
      return err(
        `${repoPath(repoRoot, sourcePath)}: name ${parsed.value.name} does not match file ${expectedName}`,
      );
    }
    items.push({ ...parsed.value, sourcePath });
  }
  return ok(items.toSorted((left, right) => left.name.localeCompare(right.name)));
};

const codexDescription = (frontmatter, sourcePath) => {
  const description = frontmatter.match(/^description:\s*(.+?)\s*$/m)?.[1];
  if (description === undefined) {
    return err(`${sourcePath}: missing description`);
  }
  if (/^["'>|]/.test(description)) {
    return err(`${sourcePath}: description must be a plain one-line value`);
  }
  return ok(description);
};

const hasForbiddenTomlControl = (text) => {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const allowed = code === 0x09 || code === 0x0a || (code >= 0x20 && code !== 0x7f);
    if (!allowed) {
      return true;
    }
  }
  return false;
};

const codexInstructions = (body, sourcePath) => {
  const instructions = body.replace(/^\n+/, "");
  if (instructions.includes("'''")) {
    return err(`${sourcePath}: body contains ''', which ends a TOML literal string`);
  }
  if (hasForbiddenTomlControl(instructions)) {
    return err(`${sourcePath}: body contains a control character, which TOML does not allow`);
  }
  return ok(instructions);
};

const renderCodexAgent = ({ body, frontmatter, name }, sourcePath) => {
  const description = codexDescription(frontmatter, sourcePath);
  if (!description.ok) {
    return description;
  }
  const instructions = codexInstructions(body, sourcePath);
  if (!instructions.ok) {
    return instructions;
  }
  const terminated = instructions.value.endsWith("\n")
    ? instructions.value
    : `${instructions.value}\n`;
  return ok(
    [
      CODEX_AGENT_GENERATED_MARKER,
      `name = ${JSON.stringify(name)}`,
      `description = ${JSON.stringify(description.value)}`,
      `developer_instructions = '''\n${terminated}'''`,
      "",
    ].join("\n"),
  );
};

const AGENT_TARGETS = [
  {
    extension: ".md",
    marker: AGENT_GENERATED_MARKER,
    render: (agent) => ok(renderAdapter(agent, AGENT_GENERATED_MARKER)),
    root: [".claude", "agents"],
  },
  {
    extension: ".toml",
    marker: CODEX_AGENT_GENERATED_MARKER,
    render: renderCodexAgent,
    root: [".codex", "agents"],
  },
];

const staleMarkedFiles = (repoRoot, names, target) => {
  const root = join(repoRoot, ...target.root);
  if (!existsSync(root)) {
    return [];
  }
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(target.extension))
    .filter((entry) => !names.has(basename(entry.name, target.extension)))
    .map((entry) => join(root, entry.name))
    .filter((path) => readFileSync(path, "utf8").includes(target.marker));
};

const retireStaleMarkedFiles = (repoRoot, names, target, check, tracked, onSkip) => {
  const drifted = [];
  for (const stalePath of staleMarkedFiles(repoRoot, names, target)) {
    const staleRelative = repoPath(repoRoot, stalePath);
    if (!isTracked(tracked, staleRelative)) {
      onSkip(staleRelative);
      continue;
    }
    drifted.push(staleRelative);
    if (!check) {
      rmSync(stalePath, { force: true });
    }
  }
  return drifted;
};

const generateAgentDefinitionAdapters = (repoRoot, check, tracked, onSkip) => {
  const result = canonicalAgents(repoRoot);
  if (!result.ok) {
    return result;
  }
  const agents = result.value;
  const names = new Set(agents.map(({ name }) => name));
  const drifted = [];
  for (const target of AGENT_TARGETS) {
    for (const agent of agents) {
      const destination = join(repoRoot, ...target.root, `${agent.name}${target.extension}`);
      const rendered = target.render(agent, repoPath(repoRoot, agent.sourcePath));
      if (!rendered.ok) {
        return rendered;
      }
      const changed = syncFile(repoRoot, destination, rendered.value, check);
      if (changed !== null) {
        drifted.push(changed);
      }
    }
    drifted.push(...retireStaleMarkedFiles(repoRoot, names, target, check, tracked, onSkip));
  }
  return ok(drifted);
};

const canonicalRules = (repoRoot) => {
  const sourceRoot = join(repoRoot, ".agents", "rules");
  if (!existsSync(sourceRoot)) {
    return ok([]);
  }
  const items = [];
  for (const entry of readdirSync(sourceRoot, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) {
      continue;
    }
    const sourcePath = join(sourceRoot, entry.name);
    const parsed = parseFrontmatter(
      readFileSync(sourcePath, "utf8"),
      repoPath(repoRoot, sourcePath),
      false,
    );
    if (!parsed.ok) {
      return parsed;
    }
    items.push({ ...parsed.value, name: basename(entry.name, ".md"), sourcePath });
  }
  return ok(items.toSorted((left, right) => left.name.localeCompare(right.name)));
};

const RULE_TARGET = {
  extension: ".md",
  marker: RULE_GENERATED_MARKER,
  root: [".claude", "rules"],
};

const generateRuleAdapters = (repoRoot, check, tracked, onSkip) => {
  const result = canonicalRules(repoRoot);
  if (!result.ok) {
    return result;
  }
  const rules = result.value;
  const names = new Set(rules.map(({ name }) => name));
  const drifted = [];
  for (const rule of rules) {
    const destination = join(repoRoot, ...RULE_TARGET.root, `${rule.name}.md`);
    const changed = syncFile(
      repoRoot,
      destination,
      renderAdapter(rule, RULE_GENERATED_MARKER),
      check,
    );
    if (changed !== null) {
      drifted.push(changed);
    }
  }
  drifted.push(...retireStaleMarkedFiles(repoRoot, names, RULE_TARGET, check, tracked, onSkip));
  return ok(drifted);
};

export const generateAgentAdapters = ({
  check = false,
  onSkip = () => {},
  repoRoot = REPO_ROOT,
} = {}) => {
  const tracked = trackedAdapterPaths(repoRoot);
  const skills = generateSkillAdapters(repoRoot, check, tracked, onSkip);
  if (!skills.ok) {
    return skills;
  }
  const agents = generateAgentDefinitionAdapters(repoRoot, check, tracked, onSkip);
  if (!agents.ok) {
    return agents;
  }
  const rules = generateRuleAdapters(repoRoot, check, tracked, onSkip);
  if (!rules.ok) {
    return rules;
  }
  return ok(
    [...skills.value, ...agents.value, ...rules.value].toSorted((left, right) =>
      left.localeCompare(right),
    ),
  );
};

const main = (argv = process.argv.slice(2)) => {
  const unknown = argv.filter((arg) => arg !== "--check");
  if (unknown.length > 0) {
    console.error(`generate-agent-adapters: unknown argument: ${unknown[0]}`);
    return 1;
  }
  const check = argv.includes("--check");
  const skipped = [];
  const result = generateAgentAdapters({ check, onSkip: (path) => skipped.push(path) });
  if (!result.ok) {
    console.error(`generate-agent-adapters: ${result.error}`);
    return 1;
  }
  for (const path of skipped.toSorted((left, right) => left.localeCompare(right))) {
    console.log(`untracked, left alone: ${path}`);
  }
  for (const path of result.value) {
    console.log(`${check ? "stale" : "generated"}: ${path}`);
  }
  return check && result.value.length > 0 ? 1 : 0;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}

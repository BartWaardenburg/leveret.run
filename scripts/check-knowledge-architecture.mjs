#!/usr/bin/env node
/**
 * Validates Leveret's knowledge architecture: root routers, docs index,
 * `.agents/` skills/agents/rules frontmatter, generated `.claude/` and
 * `.codex/` adapter parity, and fresh-clone trust boundaries.
 */

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST_PATH = "scripts/knowledge-surfaces.json";
const OVERVIEW_PATH = "docs/architecture/overview.md";
const REPO_MAP_PATH = "docs/development/repo-map.md";
const WORKSPACE_ROOTS = new Set(["apps", "packages", "swift", "tooling", "test"]);
const SKILL_GENERATED_MARKER = "<!-- Generated from .agents/skills. Do not edit. -->";

const toPosix = (path) => path.split(sep).join("/");
const unique = (values) => [...new Set(values)];
const readText = (root, path) => readFileSync(join(root, path), "utf8");
const readJson = (root, path) => JSON.parse(readText(root, path));

const trackedFiles = (root) => {
  const result = spawnSync("git", ["ls-files", "-z", "--cached"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) {
    return [];
  }
  return result.stdout.split("\0").filter(Boolean).map(toPosix);
};

const localMarkdownTargets = (sourcePath, content) => {
  const targets = [];
  const pattern = /(?<!!)\[[^\]]*]\(([^)]+)\)/g;
  for (const match of content.matchAll(pattern)) {
    let target = match[1].trim();
    if (target.startsWith("<") && target.endsWith(">")) {
      target = target.slice(1, -1);
    }
    target = target.split(/\s+(?=["'])/u)[0];
    if (
      target === "" ||
      target.startsWith("#") ||
      /^(?:https?:|mailto:|tel:|data:)/u.test(target)
    ) {
      continue;
    }
    const withoutFragment = target.split("#", 1)[0].split("?", 1)[0];
    if (withoutFragment === "") {
      continue;
    }
    const decoded = decodeURIComponent(withoutFragment);
    const resolved = toPosix(normalize(join(dirname(sourcePath), decoded)));
    targets.push(resolved);
  }
  return targets;
};

const isInsideRoot = (root, path) => {
  const rootPrefix = `${realpathSync(root)}${sep}`;
  const real = realpathSync(path);
  return real === realpathSync(root) || real.startsWith(rootPrefix);
};

const isLexicallyInsideRoot = (root, path) => {
  const relativePath = relative(resolve(root), resolve(path));
  return relativePath === "" || (!relativePath.startsWith(`..${sep}`) && relativePath !== "..");
};

const skillNames = (files, root) => {
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const pattern = new RegExp(`^${escaped}/([^/]+)/SKILL\\.md$`, "u");
  return files
    .map((path) => path.match(pattern)?.[1])
    .filter((name) => name !== undefined)
    .toSorted();
};

const agentNames = (files, root, extension, templateName = null) => {
  const escapedRoot = root.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const escapedExt = extension.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const pattern = new RegExp(`^${escapedRoot}/([^/]+)${escapedExt}$`, "u");
  return files
    .map((path) => {
      if (templateName !== null && basename(path) === templateName) {
        return undefined;
      }
      return path.match(pattern)?.[1];
    })
    .filter((name) => name !== undefined)
    .toSorted();
};

const ruleNames = (files, root) => {
  const escapedRoot = root.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const pattern = new RegExp(`^${escapedRoot}/([^/]+)\\.md$`, "u");
  return files
    .map((path) => path.match(pattern)?.[1])
    .filter((name) => name !== undefined)
    .toSorted();
};

const addPathChecks = ({ errors, root, visible, path, kind, rejectSymlink = true }) => {
  const absolute = join(root, path);
  if (!existsSync(absolute)) {
    errors.push(`${kind} is missing: ${path}`);
    return;
  }
  if (!visible.has(path)) {
    errors.push(`${kind} is not tracked: ${path}`);
  }
  if (rejectSymlink && lstatSync(absolute).isSymbolicLink()) {
    errors.push(`${kind} must not be a symlink: ${path}`);
  }
  if (!isInsideRoot(root, absolute)) {
    errors.push(`${kind} escapes the repository root: ${path}`);
  }
};

const addTrustBoundaryChecks = ({ content, errors, manifest, path }) => {
  for (const forbidden of manifest.trustBoundary?.forbiddenReferencePatterns ?? []) {
    if (content.includes(forbidden.pattern)) {
      errors.push(`${path} references non-portable knowledge: ${forbidden.pattern}`);
    }
  }
};

const addDocumentChecks = ({ content, errors, manifest, path, root, visible }) => {
  addTrustBoundaryChecks({ content, errors, manifest, path });
  for (const target of localMarkdownTargets(path, content)) {
    const absolute = resolve(root, target);
    if (!isLexicallyInsideRoot(root, absolute)) {
      errors.push(`${path} links outside the repository root: ${target}`);
    } else if (!existsSync(absolute)) {
      errors.push(`${path} links to missing local path: ${target}`);
    } else if (!isInsideRoot(root, absolute)) {
      errors.push(`${path} links through a path outside the repository root: ${target}`);
    } else {
      const repositoryPath = toPosix(relative(root, absolute));
      if (
        !visible.has(repositoryPath) &&
        ![...visible].some((visiblePath) => visiblePath.startsWith(`${repositoryPath}/`))
      ) {
        errors.push(`${path} links to untracked local path: ${target}`);
      }
    }
  }
};

const entryPointRoutes = (sourcePath, content) => {
  const withoutComments = content.replace(/<!--[\s\S]*?-->/gu, "");
  const normalizeRoute = (route) =>
    toPosix(normalize(route.replace(/^@/u, ""))).replace(/\/+$/u, "");
  const routes = new Set(localMarkdownTargets(sourcePath, withoutComments).map(normalizeRoute));
  for (const match of withoutComments.matchAll(/`([^`\r\n]+)`/gu)) {
    routes.add(normalizeRoute(match[1]));
  }
  for (const match of withoutComments.matchAll(/^@([^\s\r\n]+)$/gmu)) {
    routes.add(normalizeRoute(match[1]));
  }
  return routes;
};

const checkDocument = (context, path) => {
  addDocumentChecks({
    ...context,
    content: readText(context.root, path),
    path,
  });
};

const addClassificationChecks = ({ errors, label, classified, tracked }) => {
  if (unique(classified).length !== classified.length) {
    errors.push(`knowledge manifest contains duplicate ${label} paths`);
  }
  for (const path of tracked.filter((candidate) => !classified.includes(candidate))) {
    errors.push(`${label} is not classified: ${path}`);
  }
  for (const path of classified.filter((candidate) => !tracked.includes(candidate))) {
    errors.push(`classified ${label} is not tracked: ${path}`);
  }
};

const checkFrontmatter = (errors, path, content, expectedName, requirePaths) => {
  const match = content.match(/^---\n([\s\S]*?)\n---\n/u);
  if (!match) {
    errors.push(`${path} is missing YAML frontmatter`);
    return;
  }
  const frontmatter = match[1];
  if (expectedName !== null) {
    const nameMatch = frontmatter.match(/^name:\s*([a-z0-9-]+)\s*$/m);
    if (!nameMatch) {
      errors.push(`${path} is missing valid frontmatter name`);
    } else if (nameMatch[1] !== expectedName) {
      errors.push(`${path} frontmatter name ${nameMatch[1]} does not match ${expectedName}`);
    }
    if (!/^description:\s*.+$/m.test(frontmatter)) {
      errors.push(`${path} is missing frontmatter description`);
    }
  }
  if (requirePaths && !/^paths:\s*$/m.test(frontmatter)) {
    errors.push(`${path} is missing frontmatter paths list`);
  }
};

const checkManifestHeader = (context) => {
  const { errors, manifest } = context;
  if (manifest.schemaVersion !== 2) {
    errors.push(`unsupported knowledge manifest schema: ${manifest.schemaVersion}`);
  }
  if (manifest.trustBoundary?.automatedPrivateToPublic !== false) {
    errors.push("trust boundary must forbid automated private-to-public publication");
  }
  addPathChecks({ ...context, path: MANIFEST_PATH, kind: "knowledge manifest" });
};

const checkEntryPointRoutes = (context, entryPoint, discovered) => {
  const forbiddenPrefixes = context.manifest.trustBoundary?.forbiddenRoutePrefixes ?? [];
  for (const route of entryPoint.routes ?? []) {
    if (isAbsolute(route) || route.startsWith("../")) {
      context.errors.push(`${entryPoint.path} has a non-repository route: ${route}`);
      continue;
    }
    if (forbiddenPrefixes.some((prefix) => route.startsWith(prefix))) {
      context.errors.push(`${entryPoint.path} routes across the private boundary: ${route}`);
    }
    if (!discovered.has(route)) {
      context.errors.push(`${entryPoint.path} does not route to ${route}`);
    }
  }
};

const checkEntryPoints = (context) => {
  for (const entryPoint of context.manifest.entryPoints ?? []) {
    addPathChecks({
      ...context,
      path: entryPoint.path,
      kind: `${entryPoint.client} entry point`,
    });
    if (!existsSync(join(context.root, entryPoint.path))) {
      continue;
    }
    const content = readText(context.root, entryPoint.path);
    addDocumentChecks({ ...context, content, path: entryPoint.path });
    checkEntryPointRoutes(context, entryPoint, entryPointRoutes(entryPoint.path, content));
  }
};

const checkRootDocs = (context) => {
  const { currentVisibleFiles, errors, manifest, root } = context;
  const entryPointPaths = new Set((manifest.entryPoints ?? []).map(({ path }) => path));
  const rootDocs = manifest.maintainerDocs?.rootDocuments ?? [];
  const trackedRootDocs = currentVisibleFiles
    .filter((path) => path.endsWith(".md") && !path.includes("/") && !entryPointPaths.has(path))
    .toSorted();
  addClassificationChecks({
    errors,
    label: "root document",
    classified: rootDocs.map(({ path }) => path),
    tracked: trackedRootDocs,
  });
  for (const { path } of rootDocs) {
    addPathChecks({ ...context, path, kind: "root document" });
    if (existsSync(join(root, path))) {
      checkDocument(context, path);
    }
  }
};

const checkDocsIndex = ({ errors, manifest, root }, docPaths) => {
  const indexPath = manifest.maintainerDocs?.index;
  if (!docPaths.includes(indexPath)) {
    errors.push(`maintainer docs index is not classified: ${indexPath}`);
    return;
  }
  if (!existsSync(join(root, indexPath))) {
    return;
  }
  const linked = new Set(localMarkdownTargets(indexPath, readText(root, indexPath)));
  for (const path of docPaths) {
    if (path !== indexPath && !linked.has(path)) {
      errors.push(`${indexPath} does not index ${path}`);
    }
  }
};

const checkRootAndMaintainerDocs = (context) => {
  const { currentVisibleFiles, errors, manifest, root } = context;
  checkRootDocs(context);
  const docs = manifest.maintainerDocs?.documents ?? [];
  const docPaths = docs.map(({ path }) => path);
  const trackedDocs = currentVisibleFiles
    .filter((path) => path.startsWith("docs/") && path.endsWith(".md"))
    .toSorted();
  addClassificationChecks({
    errors,
    label: "maintainer document",
    classified: docPaths,
    tracked: trackedDocs,
  });
  for (const path of docPaths) {
    addPathChecks({ ...context, path, kind: "maintainer document" });
    if (existsSync(join(root, path))) {
      checkDocument(context, path);
    }
  }
  checkDocsIndex(context, docPaths);
};

const checkIgnoredWorktreePrefixes = ({ currentVisibleFiles, errors, manifest }) => {
  for (const ignored of manifest.maintainerDocs?.ignoredWorktreePrefixes ?? []) {
    const leaked = currentVisibleFiles.find((path) => path.startsWith(ignored.path));
    if (leaked !== undefined) {
      errors.push(`${ignored.path} must remain ignored, but Git tracks ${leaked}`);
    }
  }
};

const checkSkillAdapter = (context, adapter, canonical) => {
  const { currentVisibleFiles, errors, root } = context;
  const adapters = skillNames(currentVisibleFiles, adapter.path);
  if (adapter.mode === "generated" && adapters.join("\0") !== canonical.join("\0")) {
    errors.push(
      `${adapter.client} generated skill adapters do not match canonical skills: ` +
        `canonical=[${canonical.join(", ")}], adapters=[${adapters.join(", ")}]`,
    );
  }
  for (const name of adapters) {
    const path = `${adapter.path}/${name}/SKILL.md`;
    addPathChecks({ ...context, path, kind: `${adapter.client} skill adapter` });
    if (adapter.mode === "generated" && !readText(root, path).includes(SKILL_GENERATED_MARKER)) {
      errors.push(`${path} is missing the generated adapter marker`);
    }
    checkDocument(context, path);
  }
};

const checkSkills = (context) => {
  const { currentVisibleFiles, errors, manifest, root } = context;
  const canonicalRoot = manifest.skills?.canonicalRoot;
  const canonical = skillNames(currentVisibleFiles, canonicalRoot);
  if (canonical.length === 0) {
    errors.push(`canonical skill tree is empty: ${canonicalRoot}`);
  }
  for (const name of canonical) {
    const path = `${canonicalRoot}/${name}/SKILL.md`;
    addPathChecks({ ...context, path, kind: "canonical skill" });
    const content = readText(root, path);
    checkFrontmatter(errors, path, content, name, false);
    addDocumentChecks({ ...context, content, path });
  }
  for (const adapter of manifest.skills?.adapterRoots ?? []) {
    checkSkillAdapter(context, adapter, canonical);
  }
  addPathChecks({
    ...context,
    path: manifest.skills?.generator,
    kind: "agent adapter generator",
  });
};

const checkAgentAdapter = (context, adapter, canonical) => {
  const { currentVisibleFiles, errors, manifest, root } = context;
  const adapters = agentNames(currentVisibleFiles, adapter.path, adapter.extension);
  if (adapters.join("\0") !== canonical.join("\0")) {
    errors.push(
      `${adapter.client} generated agent adapters do not match canonical agents: ` +
        `canonical=[${canonical.join(", ")}], adapters=[${adapters.join(", ")}]`,
    );
  }
  for (const name of adapters) {
    const path = `${adapter.path}/${name}${adapter.extension}`;
    addPathChecks({ ...context, path, kind: `${adapter.client} agent adapter` });
    const content = readText(root, path);
    if (!content.includes(adapter.marker)) {
      errors.push(`${path} is missing the generated adapter marker`);
    }
    addTrustBoundaryChecks({ content, errors, manifest, path });
  }
};

const checkAgents = (context) => {
  const { currentVisibleFiles, errors, manifest, root } = context;
  const canonicalRoot = manifest.agents?.canonicalRoot;
  const template = manifest.agents?.template ?? null;
  const canonical = agentNames(currentVisibleFiles, canonicalRoot, ".md", template);
  if (canonical.length === 0) {
    errors.push(`canonical agent tree is empty: ${canonicalRoot}`);
  }
  for (const name of canonical) {
    const path = `${canonicalRoot}/${name}.md`;
    addPathChecks({ ...context, path, kind: "canonical agent" });
    const content = readText(root, path);
    checkFrontmatter(errors, path, content, name, false);
    addDocumentChecks({ ...context, content, path });
  }
  for (const adapter of manifest.agents?.adapterRoots ?? []) {
    checkAgentAdapter(context, adapter, canonical);
  }
};

const checkHostRules = (context) => {
  const { currentVisibleFiles, errors, manifest, root } = context;
  const sharedRules = ruleNames(currentVisibleFiles, ".agents/rules");
  if (sharedRules.length === 0) {
    errors.push("canonical rule tree is empty: .agents/rules");
  }
  for (const name of sharedRules) {
    const path = `.agents/rules/${name}.md`;
    addPathChecks({ ...context, path, kind: "canonical rule" });
    const content = readText(root, path);
    checkFrontmatter(errors, path, content, null, true);
    addDocumentChecks({ ...context, content, path });
  }
  for (const hostRule of manifest.hostRules ?? []) {
    if (hostRule.mode !== "generated") {
      continue;
    }
    const generated = ruleNames(currentVisibleFiles, hostRule.root);
    if (generated.join("\0") !== sharedRules.join("\0")) {
      errors.push(
        `${hostRule.client} generated rules do not match canonical rules: ` +
          `canonical=[${sharedRules.join(", ")}], adapters=[${generated.join(", ")}]`,
      );
    }
    for (const name of generated) {
      const path = `${hostRule.root}/${name}.md`;
      addPathChecks({ ...context, path, kind: `${hostRule.client} rule adapter` });
      const content = readText(root, path);
      if (!content.includes(hostRule.marker)) {
        errors.push(`${path} is missing the generated rule marker`);
      }
      addDocumentChecks({ ...context, content, path });
    }
  }
};

const sectionLines = (content, headingPattern) => {
  const lines = content.split(/\r?\n/u);
  const startIndex = lines.findIndex((line) => headingPattern.test(line));
  if (startIndex === -1) {
    return null;
  }
  const nextHeading = lines.findIndex((line, index) => index > startIndex && /^##\s/u.test(line));
  return nextHeading === -1
    ? lines.slice(startIndex + 1)
    : lines.slice(startIndex + 1, nextHeading);
};

const overviewLayoutPaths = (content) => {
  const lines = sectionLines(content, /^## Repository layout\s*$/u);
  if (lines === null) {
    return null;
  }
  const blockMatch = lines.join("\n").match(/^```text\s*\n([\s\S]*?)^```$/mu);
  if (!blockMatch) {
    return null;
  }
  return blockMatch[1]
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split(/\s+/u, 1)[0]);
};

const repoMapTablePaths = (content) => {
  const lines = sectionLines(content, /^## Workspace layout\s*$/u);
  if (lines === null) {
    return null;
  }
  return lines
    .map((line) => line.match(/^\|\s*`([^`]+)`\s*\|/u)?.[1].trim())
    .filter((entry) => entry !== undefined);
};

const trackedWorkspaceDirs = (files) => {
  const dirs = new Set();
  for (const file of files) {
    const parts = file.split("/");
    if (parts.length >= 3 && WORKSPACE_ROOTS.has(parts[0])) {
      dirs.add(`${parts[0]}/${parts[1]}`);
    }
  }
  return [...dirs].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
};

const isTrackedPath = ({ currentVisibleFiles, visible }, rawPath) => {
  const normalized = toPosix(normalize(rawPath)).replace(/\/+$/u, "");
  if (
    normalized === "" ||
    normalized === "." ||
    normalized.startsWith("../") ||
    isAbsolute(normalized)
  ) {
    return false;
  }
  return (
    visible.has(normalized) || currentVisibleFiles.some((file) => file.startsWith(`${normalized}/`))
  );
};

const checkListedPaths = (context, docPath, paths) => {
  for (const rawPath of paths) {
    if (!isTrackedPath(context, rawPath)) {
      context.errors.push(`${docPath} names a missing path: ${rawPath}`);
    }
  }
};

const checkOverviewLayout = (context) => {
  if (!existsSync(join(context.root, OVERVIEW_PATH))) {
    return;
  }
  const paths = overviewLayoutPaths(readText(context.root, OVERVIEW_PATH));
  if (paths === null || paths.length === 0) {
    context.errors.push(`${OVERVIEW_PATH} is missing a text block under Repository layout`);
    return;
  }
  checkListedPaths(context, OVERVIEW_PATH, paths);
};

const checkRepoMapLayout = (context) => {
  if (!existsSync(join(context.root, REPO_MAP_PATH))) {
    return;
  }
  const paths = repoMapTablePaths(readText(context.root, REPO_MAP_PATH));
  if (paths === null || paths.length === 0) {
    context.errors.push(`${REPO_MAP_PATH} is missing a Workspace layout table`);
    return;
  }
  checkListedPaths(context, REPO_MAP_PATH, paths);
  const listed = new Set(paths.map((entry) => entry.replace(/\/+$/u, "")));
  for (const dir of trackedWorkspaceDirs(context.currentVisibleFiles)) {
    if (!listed.has(dir)) {
      context.errors.push(`${REPO_MAP_PATH} does not list ${dir}`);
    }
  }
};

const checkLayoutPaths = (context) => {
  checkOverviewLayout(context);
  checkRepoMapLayout(context);
};

export const validateKnowledgeArchitecture = ({
  root = ROOT,
  visibleFiles = trackedFiles(root),
} = {}) => {
  const errors = [];
  const currentVisibleFiles = visibleFiles
    .map(toPosix)
    .filter((path) => existsSync(join(root, path)));
  const context = {
    currentVisibleFiles,
    errors,
    manifest: readJson(root, MANIFEST_PATH),
    root,
    visible: new Set(currentVisibleFiles),
  };

  checkManifestHeader(context);
  checkEntryPoints(context);
  checkRootAndMaintainerDocs(context);
  checkIgnoredWorktreePrefixes(context);
  checkSkills(context);
  checkAgents(context);
  checkHostRules(context);
  checkLayoutPaths(context);

  return errors;
};

export const main = () => {
  const errors = validateKnowledgeArchitecture();
  if (errors.length > 0) {
    for (const error of errors) {
      process.stderr.write(`knowledge architecture: ${error}\n`);
    }
    return 1;
  }
  process.stdout.write("Knowledge architecture is consistent.\n");
  return 0;
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}

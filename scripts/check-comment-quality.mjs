#!/usr/bin/env node
/**
 * Checks source comments for routine narration, edit-history prose, and
 * em-dashes. Covers TypeScript, JavaScript, Swift, Python, Shell, SQL, and
 * config files.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SOURCE_EXTENSIONS = new Set([
  ".bash",
  ".cjs",
  ".css",
  ".htm",
  ".html",
  ".js",
  ".jsx",
  ".mjs",
  ".py",
  ".scss",
  ".sh",
  ".sql",
  ".swift",
  ".toml",
  ".ts",
  ".tsx",
  ".yaml",
  ".yml",
]);

const NARRATOR_START = /^(?:here we|now we|let's|next we|finally we|first we)\b/iu;
const STEP_START = /^step\s+\d+\b/iu;
const KEEPER_KEYWORD = /\b(?:TODO|FIXME|HACK|NOTE|SAFETY|WARN(?:ING)?|BUG|XXX|PERF)\b/u;
const TOOL_DIRECTIVE =
  /\b(?:fallow-ignore|eslint|oxlint|prettier|swiftlint|ts-expect-error|ts-ignore|istanbul ignore|c8 ignore)\b/iu;
const EXPLANATION_SIGNAL =
  /\b(?:because|since|so that|otherwise|avoid|prevent|workaround|compatib\w*|invariant|safety|performance|protocol)\b/iu;

const HISTORY_PHRASES = [
  String.raw`(?<!\b(?:is|are|be|been|data|value|values)\s)(?<![.!?]\s|^)\bused to be\b`,
  String.raw`\b(?:it|this|they|these|we) used to \w+`,
  String.raw`\bpreviously,? (?:this|it|we|the|these|those|a|an)\b`,
  String.raw`\boriginally,? (?:this|it|we)\b`,
  String.raw`\bwe changed\b`,
  String.raw`\bthe (?:old|previous) (?:behavior|code|implementation|logic)\b`,
  String.raw`\b(?:keeps?|preserves?|retains?) the (?:old|previous) behavior\b`,
  String.raw`\bas (?:requested|discussed|suggested|agreed)(?: (?:in|by|during) (?:the )?(?:review|reviewer|user|maintainer|chat|thread|discussion)\b|\s*[.!]?$)`,
  String.raw`\bper (?:the )?(?:review|reviewer|maintainer|user)(?:'s)? (?:feedback|request|comment|suggestion)s?\b`,
  String.raw`\bas per (?:the )?review\b`,
  String.raw`\bthis (?:change|fix|PR|pull request|commit|patch) exists to\b`,
  String.raw`\b(?:before|after|until) this (?:change|fix|PR|pull request|commit|patch)\b`,
];
const HISTORY_PHRASE = new RegExp(HISTORY_PHRASES.join("|"), "iu");
const EM_DASH = "\u2014";

const JAVASCRIPT_EXTENSIONS = new Set([".cjs", ".js", ".jsx", ".mjs", ".ts", ".tsx"]);

const isSourcePath = (path) => SOURCE_EXTENSIONS.has(extname(path).toLowerCase());

const REGEX_PRECEDER = /[(,=:[!&|?{};+\-*%<>~^]/u;
const REGEX_KEYWORD = /\b(?:return|typeof|case|do|else|in|of|void|yield|await)$/u;

const startsRegexLiteral = (line, index) => {
  const before = line.slice(0, index).trimEnd();
  return before.length === 0 || REGEX_PRECEDER.test(before.at(-1)) || REGEX_KEYWORD.test(before);
};

const regexLiteralEnd = (line, index) => {
  let inClass = false;
  for (let cursor = index + 1; cursor < line.length; cursor += 1) {
    const character = line[cursor];
    if (character === "\\") {
      cursor += 1;
    } else if (character === "[") {
      inClass = true;
    } else if (character === "]") {
      inClass = false;
    } else if (character === "/" && !inClass) {
      return cursor;
    }
  }
  return -1;
};

const slashConstructEnd = (line, index) => {
  const next = line[index + 1];
  if (next === "/") {
    return -1;
  }
  if (next === "*") {
    const close = line.indexOf("*/", index + 2);
    return close === -1 ? -1 : close + 1;
  }
  if (!startsRegexLiteral(line, index)) {
    return index;
  }
  const close = regexLiteralEnd(line, index);
  return close === -1 ? index : close;
};

const closingDelimiterIndex = (line, delimiter, start, escaped) => {
  let index = line.indexOf(delimiter, start);
  if (!escaped) {
    return index;
  }
  while (index !== -1) {
    let backslashes = 0;
    for (let cursor = index - 1; cursor >= 0 && line[cursor] === "\\"; cursor -= 1) {
      backslashes += 1;
    }
    if (backslashes % 2 === 0) {
      return index;
    }
    index = line.indexOf(delimiter, index + delimiter.length);
  }
  return index;
};

const skippedConstructEnd = (line, index) => {
  const character = line[index];
  if (character === '"' || character === "'") {
    return closingDelimiterIndex(line, character, index + 1, true);
  }
  return character === "/" ? slashConstructEnd(line, index) : index;
};

const templateOpenerIndex = (line, start) => {
  for (let index = start; index < line.length; index += 1) {
    if (line[index] === "`") {
      return index;
    }
    index = skippedConstructEnd(line, index);
    if (index === -1) {
      return -1;
    }
  }
  return -1;
};

const multilineOpener = (path, line, start) => {
  const extension = extname(path).toLowerCase();
  const candidates = [];

  if (JAVASCRIPT_EXTENSIONS.has(extension)) {
    const index = templateOpenerIndex(line, start);
    if (index !== -1) {
      candidates.push({ index, length: 1, delimiter: "`", escaped: true });
    }
  }

  if (extension === ".py" || extension === ".swift") {
    const delimiters = extension === ".py" ? ['"""', "'''"] : ['"""'];
    for (const delimiter of delimiters) {
      const index = line.indexOf(delimiter, start);
      if (index !== -1) {
        candidates.push({ index, length: delimiter.length, delimiter, escaped: false });
      }
    }
  }

  return candidates.toSorted((left, right) => left.index - right.index)[0] ?? null;
};

const maskOpenSegment = (path, line, masked, cursor) => {
  const opener = multilineOpener(path, line, cursor);
  if (opener === null) {
    return { cursor: line.length, state: null };
  }
  const close = closingDelimiterIndex(
    line,
    opener.delimiter,
    opener.index + opener.length,
    opener.escaped,
  );
  const end = close === -1 ? line.length : close + opener.delimiter.length;
  masked.fill(" ", opener.index, end);
  const state = close === -1 ? { delimiter: opener.delimiter, escaped: opener.escaped } : null;
  return { cursor: end, state };
};

const maskCloseSegment = (line, masked, cursor, state) => {
  const close = closingDelimiterIndex(line, state.delimiter, cursor, state.escaped);
  const end = close === -1 ? line.length : close + state.delimiter.length;
  masked.fill(" ", cursor, end);
  return { cursor: end, state: close === -1 ? state : null };
};

const maskMultilineStrings = (path, line, initialState) => {
  const masked = [...line];
  let state = initialState;
  let cursor = 0;

  while (cursor < line.length) {
    const next =
      state === null
        ? maskOpenSegment(path, line, masked, cursor)
        : maskCloseSegment(line, masked, cursor, state);
    state = next.state;
    cursor = next.cursor;
  }

  return { line: masked.join(""), state };
};

const hasClosingQuote = (line, start, quote) => {
  for (let index = start + 1; index < line.length; index += 1) {
    if (line[index] === "\\") {
      index += 1;
    } else if (line[index] === quote) {
      return true;
    }
  }
  return false;
};

const isOpeningQuote = (line, index) => {
  const character = line[index];
  return (
    (character === '"' || character === "'" || character === "`") &&
    hasClosingQuote(line, index, character)
  );
};

const extractSlashComment = (line, index, includeDocs) => {
  const directComment = line.slice(0, index).trim().length === 0;
  const docComment =
    directComment && (line.startsWith("///", index) || line.startsWith("//!", index));
  if (docComment && !includeDocs) {
    return null;
  }
  return line.slice(index + (docComment ? 3 : 2)).trim();
};

const lineCommentBodies = (line, includeDocs) => {
  const bodies = [];
  let quote = null;

  for (let index = 0; index < line.length - 1; index += 1) {
    const character = line[index];
    if (quote !== null) {
      if (character === "\\") {
        index += 1;
      } else if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (isOpeningQuote(line, index)) {
      quote = character;
      continue;
    }
    if (character === "/" && line[index + 1] === "/") {
      const body = extractSlashComment(line, index, includeDocs);
      if (body === null) {
        return [];
      }
      bodies.push(body);
      index += 1;
    }
  }

  return bodies;
};

const commentBodies = (line, includeDocs) => {
  const trimmed = line.trimStart();
  const docBlock =
    trimmed.startsWith("/**") || trimmed.startsWith("/*!") || trimmed.startsWith("*");
  if (docBlock && !includeDocs) {
    return [];
  }

  const direct = trimmed.match(/^(?:#|--|\/\*+!?|\*|<!--)\s*(.*?)(?:\s*\*\/|\s*-->)?$/u);
  return [...(direct === null ? [] : [direct[1].trim()]), ...lineCommentBodies(line, includeDocs)];
};

const isNarratorBody = (body) => {
  if (!NARRATOR_START.test(body) && !STEP_START.test(body)) {
    return false;
  }
  return !KEEPER_KEYWORD.test(body) && !TOOL_DIRECTIVE.test(body) && !EXPLANATION_SIGNAL.test(body);
};

const isHistoryBody = (body) => HISTORY_PHRASE.test(body) && !TOOL_DIRECTIVE.test(body);

const isEmDashBody = (body) => body.includes(EM_DASH);

const commentKind = (line) => {
  if (commentBodies(line, false).some(isNarratorBody)) {
    return "narration";
  }
  const allBodies = commentBodies(line, true);
  if (allBodies.some(isHistoryBody)) {
    return "history";
  }
  return allBodies.some(isEmDashBody) ? "em-dash" : null;
};

export const scanSourceText = (path, source) => {
  if (!isSourcePath(path)) {
    return [];
  }

  const findings = [];
  let multilineState = null;
  for (const [index, line] of source.split(/\r?\n/u).entries()) {
    const masked = maskMultilineStrings(path, line, multilineState);
    multilineState = masked.state;
    const kind = commentKind(masked.line);
    if (kind !== null) {
      findings.push({ path, line: index + 1, text: line.trim(), kind });
    }
  }
  return findings;
};

const diffTargetPath = (line) => {
  const candidate = line.slice(4);
  return candidate === "/dev/null" ? null : candidate.replace(/^b\//u, "");
};

const processDiffAddedLine = (path, line, newLine, findings) => {
  const kind = path !== null && isSourcePath(path) ? commentKind(line.slice(1)) : null;
  if (kind !== null) {
    findings.push({ path, line: newLine, text: line.slice(1).trim(), kind });
  }
};

export const scanUnifiedDiff = (diff) => {
  const findings = [];
  let path = null;
  let newLine = 0;

  for (const line of diff.split(/\r?\n/u)) {
    if (line.startsWith("+++ ")) {
      path = diffTargetPath(line);
      continue;
    }
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u);
    if (hunk !== null) {
      newLine = Number.parseInt(hunk[1], 10);
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      processDiffAddedLine(path, line, newLine, findings);
      newLine += 1;
    } else if (!line.startsWith("-") && !line.startsWith("\\")) {
      newLine += 1;
    }
  }

  return findings;
};

const repoRoot = () => {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : process.cwd();
};

const gitResult = (args, cwd = repoRoot()) =>
  spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

const git = (args, cwd = repoRoot()) => {
  const result = gitResult(args, cwd);
  if (result.status !== 0) {
    const detail =
      (result.stderr ?? "").trim() || result.error?.message || `status ${result.status}`;
    return { ok: false, error: `git ${args[0]} failed: ${detail}` };
  }
  return { ok: true, stdout: result.stdout };
};

const scanTrackedFiles = () => {
  const root = repoRoot();
  const listed = git(["ls-files", "-z"], root);
  if (!listed.ok) {
    return listed;
  }
  const findings = listed.stdout
    .split("\0")
    .filter(Boolean)
    .flatMap((relPath) => {
      const absPath = resolve(root, relPath);
      return isSourcePath(relPath) && existsSync(absPath)
        ? scanSourceText(relPath, readFileSync(absPath, "utf8"))
        : [];
    });
  return { ok: true, findings };
};

const scanUntrackedFiles = () => {
  const root = repoRoot();
  const listed = git(["ls-files", "--others", "--exclude-standard", "-z"], root);
  if (!listed.ok) {
    return listed;
  }
  const findings = listed.stdout
    .split("\0")
    .filter(Boolean)
    .flatMap((relPath) => {
      const absPath = resolve(root, relPath);
      return isSourcePath(relPath) && existsSync(absPath)
        ? scanSourceText(relPath, readFileSync(absPath, "utf8"))
        : [];
    });
  return { ok: true, findings };
};

const scanDiff = (args, readSource) => {
  const diff = git(["diff", "--no-ext-diff", "--unified=0", ...args]);
  if (!diff.ok) {
    return diff;
  }
  const candidates = scanUnifiedDiff(diff.stdout);
  const findingLines = new Map();
  const findings = [];

  for (const candidate of candidates) {
    if (!findingLines.has(candidate.path)) {
      const source = readSource(candidate.path);
      if (!source.ok) {
        return source;
      }
      findingLines.set(
        candidate.path,
        new Set(scanSourceText(candidate.path, source.stdout).map(({ line }) => line)),
      );
    }
    if (findingLines.get(candidate.path).has(candidate.line)) {
      findings.push(candidate);
    }
  }

  return { ok: true, findings };
};

const usage = () => {
  console.error(
    "Usage: node scripts/check-comment-quality.mjs (--all | --staged | --working-tree) [--claude-hook]",
  );
  console.error(
    "       node scripts/check-comment-quality.mjs --claude-pre-tool < hook-input.json",
  );
};

const FINDING_GUIDANCE = {
  narration: {
    title: "Narrator-style comments found:",
    advice: "Remove routine narration or replace it with non-obvious rationale.",
  },
  history: {
    title: "Comments that describe the edit history found:",
    advice:
      "Describe the code as it is now, for a reader who did not see the edit. Put history in the commit message.",
  },
  "em-dash": {
    title: "Comments containing an em-dash found:",
    advice: "Replace em-dashes with commas, colons, periods, or parentheses.",
  },
};

const reportFindings = (findings, formatLocation) => {
  for (const kind of Object.keys(FINDING_GUIDANCE)) {
    const matching = findings.filter((finding) => finding.kind === kind);
    if (matching.length === 0) {
      continue;
    }
    console.error(FINDING_GUIDANCE[kind].title);
    for (const finding of matching) {
      console.error(`  ${formatLocation(finding)}${finding.text}`);
    }
    console.error(FINDING_GUIDANCE[kind].advice);
  }
};

const readHookInput = () => {
  const raw = readFileSync(0, "utf8").trim();
  if (!raw.startsWith("{")) {
    return null;
  }
  return JSON.parse(raw);
};

const applySingleEdit = (text, edit) => {
  if (typeof edit?.old_string !== "string" || typeof edit.new_string !== "string") {
    return null;
  }
  if (!text.includes(edit.old_string)) {
    return null;
  }
  return edit.replace_all === true
    ? text.split(edit.old_string).join(edit.new_string)
    : text.replace(edit.old_string, () => edit.new_string);
};

const applyProposedEdit = (toolInput, current) => {
  if (typeof toolInput.content === "string") {
    return toolInput.content;
  }
  if (current === null) {
    return null;
  }
  const edits = Array.isArray(toolInput.edits) ? toolInput.edits : [toolInput];
  let result = current;
  for (const edit of edits) {
    const next = applySingleEdit(result, edit);
    if (next === null) {
      return null;
    }
    result = next;
  }
  return result;
};

const findingCounts = (findings) => {
  const counts = new Map();
  for (const { text } of findings) {
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return counts;
};

export const scanProposedEdit = (hookInput, readCurrent) => {
  const toolInput = hookInput?.tool_input;
  const path = toolInput?.file_path;
  if (typeof path !== "string" || !isSourcePath(path)) {
    return [];
  }
  const current = readCurrent(path);
  const after = applyProposedEdit(toolInput, current);
  if (after === null) {
    return [];
  }
  const existing = findingCounts(current === null ? [] : scanSourceText(path, current));
  return scanSourceText(path, after).filter(({ text }) => {
    const remaining = existing.get(text) ?? 0;
    existing.set(text, remaining - 1);
    return remaining <= 0;
  });
};

const readIfPresent = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);

const realPath = (path) => {
  if (existsSync(path)) {
    return realpathSync(path);
  }
  const parent = dirname(path);
  return parent === path ? path : join(realPath(parent), basename(path));
};

const isGuardedPath = (path) => {
  const rootResult = gitResult(["rev-parse", "--show-toplevel"]);
  if (rootResult.status !== 0) {
    return false;
  }
  const root = rootResult.stdout.trim();
  const absolute = realPath(resolve(path));
  const inside = relative(root, absolute);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
    return false;
  }
  const ignored = gitResult(["check-ignore", "--quiet", "--", absolute]);
  return ignored.status === 1;
};

const runPreTool = () => {
  const hookInput = readHookInput();
  const path = hookInput?.tool_input?.file_path;
  if (typeof path !== "string" || !isGuardedPath(path)) {
    return;
  }
  const findings = scanProposedEdit(hookInput, readIfPresent);
  if (findings.length === 0) {
    return;
  }
  reportFindings(findings, () => "");
  process.exitCode = 2;
};

const repeatedClaudeStop = () => {
  const parsed = readHookInput();
  return parsed?.stop_hook_active === true;
};

const collectFindings = (mode) => {
  const root = repoRoot();
  if (mode === "--all") {
    return scanTrackedFiles();
  }
  if (mode === "--staged") {
    return scanDiff(["--cached", "--diff-filter=ACMR"], (relPath) =>
      git(["show", `:${relPath}`], root),
    );
  }
  const diff = scanDiff(["HEAD", "--diff-filter=ACMR"], (relPath) => ({
    ok: true,
    stdout: readFileSync(resolve(root, relPath), "utf8"),
  }));
  if (!diff.ok) {
    return diff;
  }
  const untracked = scanUntrackedFiles();
  if (!untracked.ok) {
    return untracked;
  }
  return { ok: true, findings: [...diff.findings, ...untracked.findings] };
};

const run = () => {
  const args = new Set(process.argv.slice(2));
  if (args.size === 1 && args.has("--claude-pre-tool")) {
    runPreTool();
    return;
  }
  const modes = ["--all", "--staged", "--working-tree"].filter((mode) => args.has(mode));
  const allowed = new Set([...modes, "--claude-hook"]);
  const unknown = [...args].filter((arg) => !allowed.has(arg));

  if (modes.length !== 1 || unknown.length > 0) {
    usage();
    process.exitCode = 2;
    return;
  }
  if (args.has("--claude-hook") && repeatedClaudeStop()) {
    return;
  }

  const result = collectFindings(modes[0]);
  if (!result.ok) {
    console.error(result.error);
    process.exitCode = 2;
    return;
  }
  if (result.findings.length === 0) {
    return;
  }
  reportFindings(result.findings, (finding) => `${finding.path}:${finding.line}: `);
  process.exitCode = args.has("--claude-hook") ? 2 : 1;
};

const invokedPath =
  process.argv[1] === undefined ? null : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  run();
}

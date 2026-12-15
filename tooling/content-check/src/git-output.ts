/**
 * Pure parsers for the Git output that the content check reads. `main.ts`
 * runs the Git commands. These functions turn their output into findings.
 */
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import {
  isBinaryPath,
  privateDataPathFinding,
  scanContentLine,
  type ContentFinding,
} from "./rules.ts";

export interface TreeFinding {
  readonly check: ContentFinding["check"] | "symlink";
  readonly path: string;
  readonly detail: string;
}

interface TrackedEntry {
  readonly mode: string;
  readonly path: string;
}

/** Git file mode of a symbolic link. */
const SYMLINK_MODE = "120000";

/** Parses `git ls-files -z --stage`: `<mode> <object> <stage>\t<path>` records, split by NUL. */
export const parseStagedEntries = (output: string): ReadonlyArray<TrackedEntry> =>
  Arr.getSomes(
    Arr.map(Str.split("\0")(output), (record) =>
      Option.map(Str.indexOf("\t")(record), (tab) => ({
        mode: Str.split(" ")(Str.slice(0, tab)(record))[0] ?? "",
        path: Str.slice(tab + 1)(record),
      })),
    ),
  );

/**
 * A tracked symbolic link is a finding. The check does not follow it, because its target can be
 * outside the checkout.
 */
export const symlinkFinding = (entry: TrackedEntry): Option.Option<TreeFinding> =>
  entry.mode === SYMLINK_MODE
    ? Option.some({
        check: "symlink",
        path: entry.path,
        detail: "a tracked symbolic link: the public tree holds only regular files",
      })
    : Option.none();

const HUNK_HEADER = /^@@ -[0-9]+(?:,[0-9]+)? \+([0-9]+)(?:,[0-9]+)? @@/u;

interface PatchState {
  readonly commit: string;
  readonly path: string | null;
  readonly inHeader: boolean;
  readonly line: number;
  readonly findings: ReadonlyArray<TreeFinding>;
}

const withCommit = (commit: string, finding: ContentFinding): TreeFinding => ({
  ...finding,
  detail: `commit ${Str.slice(0, 12)(commit)}, ${finding.detail}`,
});

const targetPath = (target: string): string | null => {
  if (target === "/dev/null") {
    return null;
  }
  if (Str.startsWith("b/")(target)) {
    return Str.slice(2)(target);
  }
  return Str.startsWith('"b/')(target) && Str.endsWith('"')(target)
    ? Str.slice(3, -1)(target)
    : target;
};

const headerState = (state: PatchState, line: string): PatchState => {
  if (Str.startsWith("+++ ")(line)) {
    const path = targetPath(Str.slice(4)(line));
    const pathFindings =
      path === null
        ? []
        : Option.match(privateDataPathFinding(path), {
            onNone: () => [],
            onSome: (finding) => [withCommit(state.commit, finding)],
          });
    return { ...state, path, findings: [...state.findings, ...pathFindings] };
  }
  const hunk = HUNK_HEADER.exec(line);
  return hunk === null ? state : { ...state, inHeader: false, line: Number(hunk[1]) };
};

const addedLineState = (state: PatchState, path: string, line: string): PatchState => {
  const added = isBinaryPath(path)
    ? []
    : Arr.map(scanContentLine(path, Str.slice(1)(line), state.line), (finding) =>
        withCommit(state.commit, finding),
      );
  return { ...state, line: state.line + 1, findings: [...state.findings, ...added] };
};

const nextState = (state: PatchState, line: string): PatchState => {
  if (Str.startsWith("commit:")(line)) {
    return { ...state, commit: Str.slice(7)(line), path: null, inHeader: false };
  }
  if (Str.startsWith("diff --git ")(line)) {
    return { ...state, path: null, inHeader: true };
  }
  if (state.inHeader || Str.startsWith("@@ ")(line)) {
    return headerState(state, line);
  }
  return Str.startsWith("+")(line) && state.path !== null
    ? addedLineState(state, state.path, line)
    : state;
};

/**
 * Scans the added lines of `git log -p -U0 --format=commit:%H` output. A line that a later commit
 * removes is still a finding, because a merge keeps each commit in the public history.
 */
export const scanPatchHistory = (patch: string): ReadonlyArray<TreeFinding> =>
  Arr.reduce(
    Str.split("\n")(patch),
    { commit: "", path: null, inHeader: false, line: 0, findings: [] },
    nextState,
  ).findings;

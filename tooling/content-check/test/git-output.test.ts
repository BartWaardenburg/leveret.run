import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { parseStagedEntries, scanPatchHistory, symlinkFinding } from "../src/git-output.ts";

// Build each forbidden value from parts so this test file passes the rules itself.
const personalAddress = Arr.join(["runner", "@private.org"], "");
const opReference = Arr.join(["op:", "//vault/item/FIELD"], "");

const patch = Arr.join(
  [
    "commit:1111111111111111111111111111111111111111",
    "",
    "diff --git a/docs/note.md b/docs/note.md",
    "--- a/docs/note.md",
    "+++ b/docs/note.md",
    "@@ -3,0 +4,2 @@",
    "+first line",
    `+mail ${personalAddress}`,
    "commit:2222222222222222222222222222222222222222",
    "",
    "diff --git a/docs/new.md b/docs/new.md",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/docs/new.md",
    "@@ -0,0 +1,2 @@",
    `+++ ${opReference}`,
    "+plain",
    "diff --git a/design/data/runs.json b/design/data/runs.json",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/design/data/runs.json",
    "@@ -0,0 +1 @@",
    "+{}",
  ],
  "\n",
);

describe("scanPatchHistory", () => {
  it("finds forbidden content and private data paths in commit history", () => {
    const findings = scanPatchHistory(patch);
    expect(Arr.map(findings, (finding) => [finding.check, finding.path])).toEqual([
      ["email", "docs/note.md"],
      ["op-reference", "docs/new.md"],
      ["private-data-path", "design/data/runs.json"],
    ]);
    expect(findings[0]?.detail).toMatch(/^commit 111111111111, line 5, column 6:/u);
    expect(findings[1]?.detail).toMatch(/^commit 222222222222, line 1:/u);
  });

  it("names no part of a rejected address", () => {
    for (const finding of scanPatchHistory(patch)) {
      expect(finding.detail).not.toContain("runner");
      expect(finding.detail).not.toContain("private.org");
    }
  });
});

describe("parseStagedEntries and symlinkFinding", () => {
  it("reads the mode and path and turns only a symbolic link into a finding", () => {
    const entries = parseStagedEntries(
      Arr.join(
        ["100644 aaaa 0\tdocs/a b.md", "120000 bbbb 0\tlink", "100755 cccc 0\ttooling/run.sh", ""],
        "\0",
      ),
    );
    expect(entries).toEqual([
      { mode: "100644", path: "docs/a b.md" },
      { mode: "120000", path: "link" },
      { mode: "100755", path: "tooling/run.sh" },
    ]);
    expect(
      Arr.map(Arr.getSomes(Arr.map(entries, symlinkFinding)), (finding) => finding.path),
    ).toEqual(["link"]);
    expect(Option.isNone(symlinkFinding({ mode: "100644", path: "docs/a b.md" }))).toBe(true);
  });
});

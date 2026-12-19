import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import {
  isBinaryPath,
  isPrivateDataPath,
  privateDataPathFinding,
  scanContent,
  scanContentLine,
} from "../src/rules.ts";

// Build each forbidden value from parts so this test file passes the rules itself.
const opReference = Arr.join(["op:", "//vault/item/FIELD"], "");
const numberedHost = Arr.join(["api.leveret", "-42.workers.dev"], "");
const personalAddress = Arr.join(["runner", "@private.org"], "");
const emDash = String.fromCodePoint(0x2014);

const checksOf = (path: string, content: string): ReadonlyArray<string> =>
  Arr.map(scanContent(path, content), (finding) => finding.check);

describe("scanContent", () => {
  it("finds a 1Password secret reference", () => {
    expect(checksOf("docs/ops.md", `op read '${opReference}'`)).toEqual(["op-reference"]);
  });

  it("finds a numbered workers.dev host and allows a named one", () => {
    expect(checksOf("docs/note.md", `https://${numberedHost}/health`)).toEqual([
      "workers-subdomain",
    ]);
    expect(checksOf("docs/note.md", "https://api.example.workers.dev/health")).toEqual([]);
  });

  it("finds a personal e-mail address and allows role and example addresses", () => {
    expect(checksOf("apps/web/src/config.ts", `email = "${personalAddress}"`)).toEqual(["email"]);
    expect(
      checksOf("docs/note.md", "Mail security@leveret.run, owner@mail.example or a@example.com."),
    ).toEqual([]);
  });

  it("finds an em-dash in prose and code", () => {
    expect(checksOf("docs/note.md", `one ${emDash} two`)).toEqual(["em-dash"]);
  });

  it.each([
    ["the character", String.fromCodePoint(0xb7)],
    ["a bullet", String.fromCodePoint(0x2022)],
    ["a script escape", "\\u00b7"],
    ["a Swift escape", "\\u{b7}"],
    ["a bullet operator", String.fromCodePoint(0x2219)],
    ["a hex escape", "\\xB7"],
    ["a Swift escape with leading zeros", "\\u{0000b7}"],
    ["a CSS escape", "\\2022"],
    ["an entity", "&middot;"],
    ["a bullet entity", "&bullet;"],
    ["a decimal entity", "&#183;"],
    ["a hex entity", "&#x2022;"],
  ])("finds a dot separator in UI source as %s", (_, dot) => {
    expect(checksOf("apps/web/src/app/App.ts", `"12 km ${dot} 48 min"`)).toEqual(["dot-separator"]);
    expect(checksOf("apps/ios/Leveret/Today/TodayView.swift", `"12 km ${dot} 48 min"`)).toEqual([
      "dot-separator",
    ]);
    expect(checksOf("docs/note.md", `12 km ${dot} 48 min`)).toEqual([]);
  });

  it("allows other characters and escapes in UI source", () => {
    expect(checksOf("packages/ui/src/styles.ts", 'W\\u2032 18.6 kJ, "\\u2212"')).toEqual([]);
    expect(checksOf("packages/ui/src/styles.ts", '"\\uB700"')).toEqual([]);
    expect(checksOf("packages/ui/src/styles.ts", '"\\\\u00b7"')).toEqual([]);
  });

  it("allows package version tokens with .patch or .tgz suffixes", () => {
    expect(checksOf("docs/note.md", "See patches/alchemy@2.0.0-beta.87.patch.")).toEqual([]);
    expect(checksOf("docs/note.md", "Download pkg@1.2.3.tgz")).toEqual([]);
  });

  it("names no part of a rejected address in the finding", () => {
    const [finding] = scanContent("docs/note.md", `Mail ${personalAddress}`);
    expect(finding?.detail).toBe("line 1, column 6: non-role e-mail address");
  });

  it("gives the line number of each finding", () => {
    const findings = scanContent("docs/note.md", `first line\n${opReference}`);
    expect(findings[0]?.detail).toMatch(/^line 2:/u);
  });
});

describe("scanContentLine", () => {
  it("gives each rule of one line a finding with the given line number", () => {
    const findings = scanContentLine(
      "docs/note.md",
      `${opReference} https://${numberedHost} ${personalAddress} ${emDash}`,
      7,
    );
    expect(Arr.map(findings, (finding) => finding.check)).toEqual([
      "workers-subdomain",
      "op-reference",
      "em-dash",
      "email",
    ]);
    expect(Arr.every(findings, (finding) => Str.startsWith("line 7")(finding.detail))).toBe(true);
  });
});

describe("isPrivateDataPath and privateDataPathFinding", () => {
  it("flags private run data and local study paths", () => {
    expect(isPrivateDataPath("design/data/runs.json")).toBe(true);
    expect(isPrivateDataPath("design/study/run.html")).toBe(true);
    expect(isPrivateDataPath("design/heath-astra-1/index.html")).toBe(true);
    expect(isPrivateDataPath("fixtures/stryd-export.json")).toBe(true);
    expect(isPrivateDataPath("design/logo-final/leveret-mark.svg")).toBe(false);
    expect(Option.isSome(privateDataPathFinding("design/data/runs.json"))).toBe(true);
    expect(Option.isNone(privateDataPathFinding("docs/README.md"))).toBe(true);
  });
});

describe("isBinaryPath", () => {
  it("skips images, fonts, and FIT binaries and scans text", () => {
    expect(isBinaryPath("design/logo-final/sheet.PNG")).toBe(true);
    expect(isBinaryPath("runs/sample.fit")).toBe(true);
    expect(isBinaryPath("docs/README.md")).toBe(false);
  });
});

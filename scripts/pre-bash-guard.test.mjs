import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GUARD = resolve(ROOT, ".claude/hooks/pre-bash-guard.py");

const denial = (command) => {
  const result = spawnSync("python3", [GUARD], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: ROOT }),
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout === ""
    ? undefined
    : JSON.parse(result.stdout).hookSpecificOutput.permissionDecisionReason;
};

test("blocks a direct simulator boot", () => {
  for (const command of [
    "xcrun simctl boot leveret-pages-40",
    "simctl boot ABC && xcrun simctl bootstatus ABC -b",
    "for size in 40 46 49; do xcrun simctl boot leveret-pages-$size; done",
    "xcrun simctl --set /tmp/devices boot ABC",
    "DEVELOPER_DIR=/Applications/Xcode.app xcrun simctl boot ABC",
    "xcodebuild test -project apps/ios/Leveret.xcodeproj -scheme Leveret > /tmp/test.log 2>&1",
    "xcodebuild -scheme Leveret test-without-building > /tmp/test.log 2>&1",
  ]) {
    assert.match(denial(command) ?? "", /scripts\/sim-run\.mjs/, command);
  }
});

test("allows the guard, a build, and simctl commands that boot nothing", () => {
  for (const command of [
    "node scripts/sim-run.mjs --device leveret-pages-40 -- xcrun simctl io {udid} screenshot /tmp/a.png",
    "node scripts/sim-run.mjs --device 'iPhone 17e' -- xcodebuild test -scheme Leveret",
    "xcrun simctl list devices booted",
    "xcrun simctl shutdown all",
    "xcrun simctl install booted /tmp/Leveret.app",
    "echo 'xcrun simctl boot ABC'",
    "xcodebuild -scheme Leveret -destination 'generic/platform=iOS Simulator' build > /tmp/build.log 2>&1",
  ]) {
    assert.equal(denial(command), undefined, command);
  }
});

test("keeps the rule for unbounded xcodebuild output", () => {
  assert.match(denial("xcodebuild -scheme Leveret build") ?? "", /Redirect noisy build output/);
});

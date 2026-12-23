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

test("blocks a boot on more than one line, through xcrun, and through bootstatus", () => {
  for (const command of [
    "xcodebuild \\\n  -project apps/ios/Leveret.xcodeproj \\\n  -scheme Leveret \\\n  test > /tmp/test.log 2>&1",
    "xcrun xcodebuild test -scheme Leveret > /tmp/test.log 2>&1",
    "xcrun --sdk iphonesimulator xcodebuild test-without-building -scheme Leveret > /tmp/test.log 2>&1",
    "xcrun simctl bootstatus ABC -b",
    "xcrun simctl bootstatus ABC --boot",
    "xcrun simctl bootstatus ABC -bd",
    "xcrun \\\n  simctl boot ABC",
    "env FOO=1 xcrun simctl boot ABC",
    "xcodebuild test -scheme Leveret -destination 'platform=watchOS Simulator,name=Apple Watch SE 3 (40mm)' > /tmp/t.log 2>&1",
    "bash <<'EOF'\nxcrun simctl boot ABC\nEOF",
    'cat <<< "notes"\nxcrun simctl boot ABC',
  ]) {
    assert.match(denial(command) ?? "", /scripts\/sim-run\.mjs/, command);
  }
});

test("allows commands that only name a boot action as data", () => {
  for (const command of [
    "xcrun simctl help boot",
    "xcrun simctl bootstatus ABC",
    "xcodebuild build -scheme test -destination 'generic/platform=iOS Simulator' > /tmp/build.log 2>&1",
    "xcodebuild -scheme test -configuration test build > /tmp/build.log 2>&1",
    "xcodebuild test -scheme LeveretMac -destination 'platform=macOS' > /tmp/test.log 2>&1",
    "cat > /tmp/notes.md <<'EOF'\nRun xcrun simctl boot ABC by hand.\nxcodebuild test -scheme Leveret\nEOF",
    "cat <<EOF > /tmp/notes.md\nxcrun simctl boot ABC\nEOF\necho done",
  ]) {
    assert.equal(denial(command), undefined, command);
  }
});

test("blocks a boot that follows text which only looks like a here-document", () => {
  for (const command of [
    'echo "see << EOF"\nxcrun simctl boot ABC',
    "echo $(( 1 << 2 ))\nxcrun simctl boot ABC",
    "cat <<EOF\nnever closed\nxcrun simctl boot ABC",
    'echo "first\nsecond"\nxcrun simctl boot ABC',
    "echo 'unbalanced\nxcrun simctl boot ABC",
    "# cat <<EOF\nxcrun simctl boot ABC\nEOF",
  ]) {
    assert.match(denial(command) ?? "", /scripts\/sim-run\.mjs/, command);
  }
});

test("a test action passes only with an explicit platform that is no simulator", () => {
  for (const destination of [
    "id=AAAAAAAA-0000-0000-0000-000000000040",
    "name=iPhone 17e",
    "$DESTINATION",
    "platform=iOS Simulator,name=iPhone 17e",
    "platform=ios simulator,id=ABC",
    "generic/platform=iOS Simulator",
  ]) {
    const command = `xcodebuild test -scheme Leveret -destination '${destination}' > /tmp/t.log 2>&1`;
    assert.match(denial(command) ?? "", /scripts\/sim-run\.mjs/, destination);
  }
  for (const destination of [
    "platform=macOS",
    "platform=macOS,arch=arm64",
    "platform=iOS,id=00008030",
  ]) {
    const command = `xcodebuild test -scheme Leveret -destination '${destination}' > /tmp/t.log 2>&1`;
    assert.equal(denial(command), undefined, destination);
  }
  assert.match(
    denial(
      "xcodebuild test -scheme A -destination 'platform=macOS' -destination 'id=ABC' > /tmp/t.log 2>&1",
    ) ?? "",
    /sim-run/,
  );
});

test("keeps the rule for unbounded xcodebuild output", () => {
  assert.match(denial("xcodebuild -scheme Leveret build") ?? "", /Redirect noisy build output/);
});

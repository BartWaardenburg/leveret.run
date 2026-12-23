#!/usr/bin/env python3
"""Pre-Bash guard for Leveret agent sessions.

Detection uses a quote-aware token walk rather than raw-string regex, so a
command that only mentions `wrangler`, `simctl` or `xcodebuild` as data (a heredoc, an
echo, or a test fixture) is never flagged, while chained or env-prefixed real
invocations still are.
"""
import json
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

SEPARATORS = {";", "&&", "||", "|", "&", "|&"}
BOUNDING_PAGERS = {"tail", "head", "less", "more", "wc", "grep", "rg"}
WRAPPERS = {"npx", "bunx", "pnpx"}
XCODEBUILD_TEST_ACTIONS = {"test", "test-without-building"}
# The options of `xcodebuild` that take a value. The value is not an action.
XCODEBUILD_VALUE_OPTIONS = {
    "-project", "-workspace", "-scheme", "-target", "-configuration", "-destination",
    "-destination-timeout", "-sdk", "-arch", "-toolchain", "-jobs", "-xcconfig",
    "-derivedDataPath", "-resultBundlePath", "-resultBundleVersion", "-resultStreamPath",
    "-archivePath", "-exportPath", "-exportOptionsPlist", "-clonedSourcePackagesDirPath",
    "-packageCachePath", "-testPlan", "-only-testing", "-skip-testing", "-xctestrun",
    "-testProductsPath", "-testLanguage", "-testRegion", "-test-iterations",
    "-parallel-testing-enabled", "-parallel-testing-worker-count",
    "-maximum-parallel-testing-workers", "-maximum-concurrent-test-device-destinations",
    "-maximum-concurrent-test-simulator-destinations", "-enableCodeCoverage",
    "-test-timeouts-enabled", "-default-test-execution-time-allowance",
    "-maximum-test-execution-time-allowance", "-collect-test-diagnostics",
    "-enumerate-tests", "-test-enumeration-style", "-test-enumeration-format",
    "-test-enumeration-output-path", "-scmProvider", "-authenticationKeyPath",
    "-authenticationKeyID", "-authenticationKeyIssuerID",
}
SIMCTL_VALUE_OPTIONS = {"--set", "--profiles"}
# Words that run the command that follows them.
COMMAND_PREFIXES = {"env", "command", "exec", "nohup", "time", "caffeinate"}
XCRUN_VALUE_OPTIONS = {"-sdk", "--sdk", "-toolchain", "--toolchain"}
SHELLS = {"sh", "bash", "zsh", "dash", "ksh"}
# The platforms of a destination that is a Mac or a device. Each other destination can be a simulator.
DEVICE_PLATFORMS = {"macOS", "iOS", "watchOS", "tvOS", "visionOS"}
# The shape of a boot in text that the token walk cannot read.
RAW_BOOT = re.compile(r"\bsimctl\b[^\n]*\bboot|\bxcodebuild\b[^\n]*\btest\b")
# A loop or a condition puts these words before the command, as in `do xcrun simctl boot`.
SHELL_KEYWORDS = {"do", "then", "else", "elif", "if", "while", "until", "!", "{", "(", "time"}
ENV_ASSIGN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")


BOOT_REASON = (
    "Do not boot a simulator directly. Run the command through the guard, which "
    "allows one booted simulator on the Mac and shuts it down after the run: "
    "`node scripts/sim-run.mjs --device <name> -- <command>`. "
    "See the simulator section of `apps/ios/README.md`."
)


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except json.JSONDecodeError:
        return 0

    if payload.get("tool_name") != "Bash":
        return 0

    command = str(payload.get("tool_input", {}).get("command", "") or "")
    if not command:
        return 0

    if "SKIP_LEVERET_AGENT_GUARD=1" in command:
        return 0

    cwd = Path(str(payload.get("cwd") or os.getcwd())).resolve()
    repo = find_repo_root(cwd)
    if repo is None:
        return 0

    commands = command_positions(command)
    if commands is None:
        # A line that the token walk cannot read, for example a quoted string
        # over more than one line. The text is then checked as a whole.
        if RAW_BOOT.search("\n".join(logical_lines(command))):
            deny(BOOT_REASON)
        return 0

    if uses_global_wrangler(commands):
        deny(
            "Do not invoke global `wrangler` in Leveret. Use Alchemy (`pnpm stack:dev` or "
            "`tooling/dev-without-credentials.sh`) instead. "
            "Set `SKIP_LEVERET_AGENT_GUARD=1` only when you intentionally need wrangler."
        )
        return 0

    if boots_simulator_directly(commands):
        deny(BOOT_REASON)
        return 0

    if uses_unbounded_noisy_command(command, commands):
        deny(
            "Redirect noisy build output (`xcodebuild`) to a log "
            "file and read only the tail or matching lines, for example "
            "`xcodebuild ... > /tmp/leveret-xcode.log 2>&1; tail -80 /tmp/leveret-xcode.log`."
        )

    return 0


def find_repo_root(cwd: Path) -> Path | None:
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--show-toplevel"],
            cwd=cwd,
            text=True,
            stderr=subprocess.DEVNULL,
        ).strip()
    except (OSError, subprocess.CalledProcessError):
        return None

    root = Path(out).resolve()
    if (root / "tooling" / "oxlint" / "leveret.ts").is_file():
        return root
    return None


def logical_lines(command: str) -> list[str]:
    """Joins continued lines and drops the body of each here-document.

    The body is data for the command that reads it. A shell is the exception:
    it runs the body, so the body of a here-document for a shell stays. A body
    without its end line also stays, so text that only looks like a
    here-document hides no command.
    """
    lines = command.replace("\\\n", " ").splitlines()
    kept: list[str] = []
    index = 0
    while index < len(lines):
        line = lines[index]
        kept.append(line)
        index += 1
        for end in heredoc_ends(line):
            close = next(
                (at for at in range(index, len(lines)) if lines[at].strip() == end), None
            )
            if close is None:
                break
            if feeds_shell(line):
                kept.extend(lines[index:close])
            index = close + 1
    return kept


def heredoc_ends(line: str) -> list[str]:
    """The end words of the here-documents that start on the line.

    The token walk skips `<<` in a quoted string and in a comment, and it
    reads `<<<` as another operator.
    """
    try:
        lexer = shlex.shlex(line, posix=True, punctuation_chars=True)
        tokens = list(lexer)
    except ValueError:
        return []
    return [
        tokens[at + 1].lstrip("-")
        for at in range(len(tokens) - 1)
        if tokens[at] == "<<" and tokens[at + 1].lstrip("-")
    ]


def feeds_shell(line: str) -> bool:
    words = re.split(r"[\s;|&<>()]+", line)
    return any(Path(word).name in SHELLS for word in words if word)


def command_positions(command: str) -> list[list[str]] | None:
    segments: list[list[str]] = []
    for line in logical_lines(command):
        try:
            lexer = shlex.shlex(line, posix=True, punctuation_chars=True)
            lexer.whitespace_split = False
            tokens = list(lexer)
        except ValueError:
            return None

        current: list[str] = []
        for token in tokens:
            if token in SEPARATORS:
                if current:
                    segments.append(current)
                    current = []
            else:
                current.append(token)
        if current:
            segments.append(current)

    return [argv for argv in (unwrap(strip_env(seg)) for seg in segments) if argv]


def unwrap(argv: list[str]) -> list[str]:
    """Removes the words that only start another command, as in `env A=1 xcrun -sdk x tool`."""
    while argv:
        name = Path(argv[0]).name
        if name in COMMAND_PREFIXES:
            argv = strip_env(drop_options(argv[1:], set()))
        elif name == "xcrun":
            rest = drop_options(argv[1:], XCRUN_VALUE_OPTIONS)
            if not rest or any(arg in {"-f", "--find", "--show-sdk-path"} for arg in argv[1:]
            ):
                return argv
            argv = rest
        else:
            break
    return argv


def drop_options(args: list[str], value_options: set[str]) -> list[str]:
    index = 0
    while index < len(args) and args[index].startswith("-"):
        index += 2 if args[index] in value_options else 1
    return args[index:]


def strip_env(segment: list[str]) -> list[str]:
    index = 0
    while index < len(segment) and (
        ENV_ASSIGN.match(segment[index]) or segment[index] in SHELL_KEYWORDS
    ):
        index += 1
    return segment[index:]


def uses_global_wrangler(commands: list[list[str]]) -> bool:
    for argv in commands:
        name = Path(argv[0]).name
        if name == "wrangler":
            return True
        if name in WRAPPERS:
            rest = [arg for arg in argv[1:] if not arg.startswith("-")]
            if rest and rest[0] == "wrangler":
                return True
        if name == "pnpm" and len(argv) >= 2:
            if argv[1] == "wrangler":
                return True
            if argv[1] in {"exec", "dlx"} and len(argv) >= 3 and argv[2] == "wrangler":
                return True
    return False


def boots_simulator_directly(commands: list[list[str]]) -> bool:
    return any(simctl_boots(argv) or xcodebuild_boots(argv) for argv in commands)


def simctl_boots(argv: list[str]) -> bool:
    """True for `simctl boot`, and for `simctl bootstatus` with the boot flag."""
    if Path(argv[0]).name != "simctl":
        return False
    args = drop_options(argv[1:], SIMCTL_VALUE_OPTIONS)
    if not args:
        return False
    if args[0] == "boot":
        return True
    if args[0] != "bootstatus":
        return False
    return any(
        arg == "--boot" or (arg.startswith("-") and not arg.startswith("--") and "b" in arg)
        for arg in args[1:]
    )


def xcodebuild_boots(argv: list[str]) -> bool:
    """True for a test action that can run on a simulator.

    A test action without a destination takes the default of the scheme, which
    is a simulator for the iOS and watchOS schemes. A destination with only an
    identifier, a name or a variable can also be a simulator. Only a run where
    each destination names the platform of a Mac or a device passes.
    """
    if Path(argv[0]).name != "xcodebuild":
        return False
    actions: list[str] = []
    destinations: list[str] = []
    args = argv[1:]
    index = 0
    while index < len(args):
        arg = args[index]
        if arg in XCODEBUILD_VALUE_OPTIONS:
            if arg == "-destination" and index + 1 < len(args):
                destinations.append(args[index + 1])
            index += 2
            continue
        if not arg.startswith("-") and "=" not in arg:
            actions.append(arg)
        index += 1
    if not any(action in XCODEBUILD_TEST_ACTIONS for action in actions):
        return False
    return not destinations or not all(is_device_destination(value) for value in destinations)


def is_device_destination(value: str) -> bool:
    fields = dict(
        (key.strip(), field.strip())
        for key, _, field in (part.partition("=") for part in value.split(","))
    )
    return fields.get("platform") in DEVICE_PLATFORMS


def uses_unbounded_noisy_command(command: str, commands: list[list[str]]) -> bool:
    noisy = any(Path(argv[0]).name == "xcodebuild" for argv in commands)
    if not noisy:
        return False
    return not output_is_bounded(command, commands)


def output_is_bounded(command: str, commands: list[list[str]]) -> bool:
    # Check for file output redirection (> /path or >> /path), not fd dup like 2>&1.
    if re.search(r"(?:^|[\s\d])>{1,2}\s*(?!&)\S+", command):
        return True
    last = commands[-1]
    return Path(last[0]).name in BOUNDING_PAGERS


def deny(reason: str) -> None:
    print(
        json.dumps(
            {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": reason,
                }
            }
        )
    )


if __name__ == "__main__":
    raise SystemExit(main())

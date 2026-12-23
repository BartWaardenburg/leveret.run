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
# A loop or a condition puts these words before the command, as in `do xcrun simctl boot`.
SHELL_KEYWORDS = {"do", "then", "else", "elif", "if", "while", "until", "!", "{", "(", "time"}
ENV_ASSIGN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")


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
        return 0

    if uses_global_wrangler(commands):
        deny(
            "Do not invoke global `wrangler` in Leveret. Use Alchemy (`pnpm stack:dev` or "
            "`tooling/dev-without-credentials.sh`) instead. "
            "Set `SKIP_LEVERET_AGENT_GUARD=1` only when you intentionally need wrangler."
        )
        return 0

    if boots_simulator_directly(commands):
        deny(
            "Do not boot a simulator directly. Run the command through the guard, which "
            "allows one booted simulator on the Mac and shuts it down after the run: "
            "`node scripts/sim-run.mjs --device <name> -- <command>`. "
            "See the simulator section of `apps/ios/README.md`."
        )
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


def command_positions(command: str) -> list[list[str]] | None:
    segments: list[list[str]] = []
    for line in command.splitlines():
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

    return [argv for argv in (strip_env(seg) for seg in segments) if argv]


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
    """True for `simctl boot` and for an `xcodebuild` test action, which boots its destination."""
    for argv in commands:
        name = Path(argv[0]).name
        args = argv[1:]
        if name == "xcrun" and args and args[0] == "simctl":
            name, args = "simctl", args[1:]
        if name == "simctl":
            verbs = [arg for arg in args if not arg.startswith("-")]
            # `--set <path>` puts the path before the verb.
            if "boot" in verbs[:2]:
                return True
        if name == "xcodebuild" and any(arg in XCODEBUILD_TEST_ACTIONS for arg in args):
            return True
    return False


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

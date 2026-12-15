#!/usr/bin/env python3
"""Scan for hidden/bidi unicode and (agent mode) shell-exec injection shapes.

Two guards share this scanner:

  --mode committed   The committed text surface. Codepoint hits block (exit 1).
                     Keeps zero-width and bidi characters out of source.

  --mode agent       The local agent-instruction allowlist, including untracked
                     or gitignored files (AGENTS.md, CLAUDE.md, .agents/**,
                     .claude/**, .codex/**, .cursorrules, .cursor/**, *.mcp.json).
                     Codepoint hits exit 1; keyword-soup shapes warn only (exit 0).
"""

from __future__ import annotations

import fnmatch
import os
import re
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent

BLOCK_CODEPOINTS = {
    0x00AD,  # soft hyphen
    0x061C,  # arabic letter mark
    0x200B,  # zero-width space
    0x200C,  # zero-width non-joiner
    0x200E,  # left-to-right mark
    0x200F,  # right-to-left mark
    0x2060,  # word joiner
    0x202A,  # left-to-right embedding
    0x202B,  # right-to-left embedding
    0x202C,  # pop directional formatting
    0x202D,  # left-to-right override
    0x202E,  # right-to-left override
    0x2066,  # left-to-right isolate
    0x2067,  # right-to-left isolate
    0x2068,  # first strong isolate
    0x2069,  # pop directional isolate
}
ZWJ = 0x200D
BOM = 0xFEFF
TAG_START = 0xE0000
TAG_END = 0xE007F
VS_START = 0xFE00
VS_END = 0xFE0F

COMMITTED_EXTS = {
    ".md", ".mdx", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
    ".json", ".jsonc", ".yml", ".yaml", ".toml", ".swift", ".sql", ".py", ".sh",
    ".html", ".css", ".plist", ".xcstrings", ".pbxproj", ".schema",
}

AGENT_GLOBS = [
    "AGENTS.md",
    "CLAUDE.md",
    ".cursorrules",
    ".agents/**/*",
    ".claude/**/*",
    ".codex/**/*",
    ".cursor/**/*",
    "**/*.mcp.json",
]
AGENT_SKIP_DIRS = {"node_modules", ".git", "dist", ".alchemy", ".build", "DerivedData"}
AGENT_SKIP_PATHS = {REPO_ROOT / ".claude" / "worktrees"}

KEYWORD_PATTERNS = [
    ("network piped to shell", re.compile(r"(curl|wget|Invoke-WebRequest|iwr)\b[^\n]*\|\s*(ba)?sh\b", re.IGNORECASE)),
    ("base64-decode piped to shell", re.compile(r"base64\s+(-d|-D|--decode)\b[^\n]*\|\s*(ba)?sh\b", re.IGNORECASE)),
    ("inline eval", re.compile(r"\beval\s*[\(\"']")),
    ("inline code execution flag", re.compile(r"\b(node|deno|bun)\s+-e\b|\bpython3?\s+-c\b|\b(ruby|perl)\s+-e\b")),
    ("credential term near outbound call", re.compile(r"(AWS_SECRET|API[_-]?KEY|PRIVATE[_ ]KEY|SECRET[_ ]?KEY|seed phrase|mnemonic|wallet)[^\n]*(curl|wget|fetch|https?://)", re.IGNORECASE)),
]


def is_emoji_ish(cp: int) -> bool:
    """Code points that can legitimately neighbor a ZWJ inside an emoji sequence."""
    return (
        0x1F000 <= cp <= 0x1FAFF
        or 0x2600 <= cp <= 0x27BF
        or 0x2300 <= cp <= 0x23FF
        or cp == 0xFE0F
        or 0x1F3FB <= cp <= 0x1F3FF
        or 0x1F1E6 <= cp <= 0x1F1FF
        or cp in (0x2640, 0x2642, 0x2695, 0x2696, 0x2708, 0x2764)
    )


def codepoint_hits(text: str) -> list[tuple[int, int, str]]:
    """Return (line, col, label) for every disallowed code point in text."""
    hits: list[tuple[int, int, str]] = []
    line = 1
    col = 1
    for i, ch in enumerate(text):
        cp = ord(ch)
        if cp == 0x0A:
            line += 1
            col = 1
            continue
        if cp in BLOCK_CODEPOINTS:
            is_bidi = (
                0x202A <= cp <= 0x202E
                or 0x2066 <= cp <= 0x2069
                or cp in (0x061C, 0x200E, 0x200F)
            )
            hits.append((line, col, f"U+{cp:04X} {'bidi-control' if is_bidi else 'hidden-format'}"))
        elif TAG_START <= cp <= TAG_END:
            hits.append((line, col, f"U+{cp:04X} unicode-tag"))
        elif VS_START <= cp <= VS_END:
            prev_cp = ord(text[i - 1]) if i > 0 else 0
            if not is_emoji_ish(prev_cp):
                hits.append((line, col, f"U+{cp:04X} variation-selector outside emoji"))
        elif cp == BOM and i != 0:
            hits.append((line, col, "U+FEFF byte-order-mark mid-file"))
        elif cp == ZWJ:
            prev_cp = ord(text[i - 1]) if i > 0 else 0
            next_cp = ord(text[i + 1]) if i + 1 < len(text) else 0
            if not (is_emoji_ish(prev_cp) and is_emoji_ish(next_cp)):
                hits.append((line, col, "U+200D zero-width-joiner outside an emoji sequence"))
        col += 1
    return hits


def read_text(path: Path) -> str | None:
    try:
        data = path.read_bytes()
    except (OSError, ValueError):
        return None
    if b"\x00" in data[:4096]:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


def git_tracked_files() -> list[Path]:
    out = subprocess.run(
        ["git", "ls-files", "-z"], cwd=REPO_ROOT, capture_output=True, text=True, check=True
    ).stdout
    return [REPO_ROOT / line for line in out.split("\0") if line]


def staged_files() -> list[Path]:
    out = subprocess.run(
        ["git", "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
        cwd=REPO_ROOT, capture_output=True, text=True, check=True,
    ).stdout
    return [REPO_ROOT / line for line in out.split("\0") if line]


def committed_surface(staged_only: bool) -> list[Path]:
    files = staged_files() if staged_only else git_tracked_files()
    return [p for p in files if p.suffix in COMMITTED_EXTS and p.is_file()]


def _walk_pruned(base: Path) -> Iterator[Path]:
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = [
            name for name in dirnames
            if name not in AGENT_SKIP_DIRS and Path(dirpath) / name not in AGENT_SKIP_PATHS
        ]
        for name in filenames:
            yield Path(dirpath) / name


def agent_surface() -> list[Path]:
    seen: set[Path] = set()
    for pattern in AGENT_GLOBS:
        if "**/" in pattern:
            prefix, _, tail = pattern.partition("**/")
            base = REPO_ROOT / prefix if prefix else REPO_ROOT
            if not base.is_dir():
                continue
            for path in _walk_pruned(base):
                if fnmatch.fnmatch(path.name, tail) and path.is_file():
                    seen.add(path)
            continue
        for path in REPO_ROOT.glob(pattern):
            if path.is_file():
                seen.add(path)
    return sorted(seen)


def rel(path: Path) -> str:
    return path.relative_to(REPO_ROOT).as_posix()


def scan_committed(staged_only: bool) -> int:
    errors = 0
    for path in committed_surface(staged_only):
        text = read_text(path)
        if text is None:
            continue
        for line, col, label in codepoint_hits(text):
            errors += 1
            print(f"error: {rel(path)}:{line}:{col}: hidden code point ({label})", file=sys.stderr)
    if errors:
        print(
            f"\n{errors} hidden code point(s) found. Remove them from source.",
            file=sys.stderr,
        )
    return 1 if errors else 0


def scan_agent() -> int:
    codepoint_errors = 0
    keyword_warnings: list[str] = []
    tracked = {p.resolve() for p in git_tracked_files()}
    for path in agent_surface():
        text = read_text(path)
        if text is None:
            continue
        for line, col, label in codepoint_hits(text):
            codepoint_errors += 1
            print(f"error: {rel(path)}:{line}:{col}: hidden code point ({label})", file=sys.stderr)
        if path.resolve() in tracked:
            continue
        for lineno, src_line in enumerate(text.splitlines(), start=1):
            for label, pattern in KEYWORD_PATTERNS:
                if pattern.search(src_line):
                    keyword_warnings.append(f"{rel(path)}:{lineno}: {label}")

    if codepoint_errors or keyword_warnings:
        print("\nleveret agent-file guard: review the items below.", file=sys.stderr)
        if codepoint_errors:
            print(f"  {codepoint_errors} hidden code point(s) in agent-instruction files.", file=sys.stderr)
        for w in keyword_warnings:
            print(f"  warn (shell-exec shape): {w}", file=sys.stderr)
        print(
            "  Agent-instruction files are untrusted by default. Inspect the flagged file(s).",
            file=sys.stderr,
        )
    return 1 if codepoint_errors else 0


def main(argv: list[str]) -> int:
    mode = None
    staged_only = False
    for arg in argv:
        if arg == "--mode=committed" or arg == "committed":
            mode = "committed"
        elif arg == "--mode=agent" or arg == "agent":
            mode = "agent"
        elif arg == "--mode":
            continue
        elif arg == "--staged":
            staged_only = True
    if mode == "committed":
        return scan_committed(staged_only)
    if mode == "agent":
        return scan_agent()
    print("usage: scan-hidden-unicode.py --mode {committed,agent} [--staged]", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

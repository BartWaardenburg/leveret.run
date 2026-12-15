#!/bin/sh
# Generates Leveret.xcodeproj from project.yml with XcodeGen.
# Run this script after each change to project.yml, and commit both files.
set -eu

cd "$(dirname "$0")/.."

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "error: xcodegen is not installed. Install it with 'brew install xcodegen'." >&2
  exit 1
fi

xcodegen generate --spec project.yml

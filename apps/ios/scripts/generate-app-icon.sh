#!/bin/sh
# Draws the app icons of the phone and the watch from the logo in design/logo-final.
# Run this script after a change to the logo or to the map ground of the design tokens, and commit the files.
set -eu

cd "$(dirname "$0")/../../.."

node design/logo-final/build.cjs

phone="apps/ios/Leveret/Assets.xcassets/AppIcon.appiconset"
watch="apps/ios/LeveretWatch/Assets.xcassets/AppIcon.appiconset"
mkdir -p "$phone" "$watch"
draw() { swift apps/ios/scripts/draw-icon.swift "design/logo-final/$1.svg" "$2" "$3"; }
draw app-icon "$phone/icon.png" opaque
draw app-icon-dark "$phone/icon-dark.png" clear
draw app-icon-tinted "$phone/icon-tinted.png" clear
draw app-icon-watch "$watch/icon.png" opaque

---
paths:
  - "apps/ios/**"
  - "swift/LeveretDevice/**"
---
<!-- Generated from .agents/rules. Do not edit. -->

# iOS and watchOS rules

- Keep hardware dependencies (workout session, power pod, location, haptics) behind protocols in `swift/LeveretDevice` with fake implementations for replay tests.
- Avoid force unwrap (`!`), force cast (`as!`), and force `try!` in production code.
- The watch application must run workouts, display the route, and append recordings with zero network connectivity.
- Keep watch step-change haptics short so heart-rate collection does not stall (`docs/architecture/decisions/0015-phone-first.md`).
- Follow `DESIGN.md`: black watch ground, large Figtree tabular numerals, one main number per step, workout strip for position, and no illustrations during a run.
- Phone screens read from the local store offline; edits go through the server API.
- Boot a simulator only through `node scripts/sim-run.mjs`. One simulator runs on the Mac at a time, and watch sizes run one after the other (`apps/ios/README.md`, "Simulators").
- Regenerate the Xcode project via `apps/ios/scripts/generate-project.sh` after editing `apps/ios/project.yml`.

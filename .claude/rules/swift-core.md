---
paths:
  - "swift/LeveretCore/**"
---
<!-- Generated from .agents/rules. Do not edit. -->

# Swift LeveretCore rules

- `swift/LeveretCore` imports Foundation only. Never import UIKit, SwiftUI, HealthKit, CoreLocation, CoreBluetooth, or WatchKit so `swift test` runs on Linux.
- Avoid force unwrap (`!`), force cast (`as!`), and force `try!` in production code.
- Keep the step state machine, recording writer, polyline helpers, and upload queue logic deterministic and covered by Swift Testing suites.
- Validate decoded payloads and step transitions against the shared test vectors from `packages/contract`.

---
paths:
  - "apps/web/**"
---
<!-- Generated from .agents/rules. Do not edit. -->

# Web Effect UI rules

- Use Effect UI from `effect` (check `node_modules/effect/src/ui`). Do not add React or Storybook.
- An Effect UI component provides its own domain layers. Entry modules (`apps/web/src/server.ts` and `apps/web/src/client.ts`) provide only platform layers: the Router, `HttpClient`, and the Atom registry.
- Import Alchemy only in top-level modules of `apps/web/src`. Subfolders of `apps/web/src` must never import Alchemy.
- Follow `DESIGN.md`: Reed Rhythm heath colours, Source Serif 4 for names and large numbers, Figtree for UI text, tabular figures, plain data charts, and no explanatory prose or decorative images.
- Test components through Effect UI's test host without requiring a browser.
- Call the API through the Cloudflare service binding declared in `apps/web/src/server.ts`.

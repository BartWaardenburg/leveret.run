---
name: panel-review
description: Review a Leveret design, plan, UI screen, watch interaction, API contract, or workflow with representative runner and domain-expert perspectives before implementation.
---
<!-- Generated from .agents/skills. Do not edit. -->

# Panel review

1. Read `PRODUCT.md`, `DESIGN.md`, and the controlling plan or architecture decision record first.
2. Build one evidence package from current source, schemas, and live behavior.
3. Select representative perspectives from `.agents/agents/user-panel.md` plus domain reviewers as applicable (watch ergonomics, offline reliability, Effect UI, API contract, training models).
4. Ask reviewers for concrete blockers, concerns, follow-ups, and no-action decisions.
5. Verify load-bearing claims against source before accepting them.
6. Filter findings first. Drop style preferences and "a different design would also work" unless the reviewer shows a concrete problem. Put each dropped finding under No action with one reason.
7. Synthesize consensus under:
   - Fix before change
   - Fix now
   - Follow-up
   - No action
8. Record approved decisions in `.plans/<task>.md`.

Do not expose private run data or internal review labels in public output. Panel feedback is evidence, not authority over tested contracts or `DESIGN.md`.

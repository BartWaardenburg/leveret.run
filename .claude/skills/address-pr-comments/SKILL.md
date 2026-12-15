---
name: address-pr-comments
description: Triage and address GitHub pull request review feedback for Leveret, then implement the agreed fixes. Use when inspecting PR comments, requested changes, or unresolved review threads.
---
<!-- Generated from .agents/skills. Do not edit. -->

# Address PR comments

Use GitHub review metadata together with the local checkout.

1. Fetch pull request metadata and review comments. Confirm that the local branch matches the pull request head SHA.
2. Verify each comment against the code at the pull request head before changing any code. Trace call sites for bug claims.
3. Sort each comment into one group:
   - Act on: verification confirms the defect. Only these comments change code.
   - Consider: valid, but it changes scope or adds cost. Ask the maintainer.
   - Noted: true, but no change is needed now.
   - Dismissed: wrong, preference, or missing context. Give a one-line reason.
4. Implement the Act on fixes one comment at a time.
5. Run the matching verification checks (`pnpm verify:fast` or `pnpm verify:full`).
6. Draft one reply per thread for the maintainer to approve. Do not post replies or resolve threads without approval. Lead with the fix and commit SHA.
7. Summarize each group with the reason for every Dismissed comment.

Follow repository git conventions from `AGENTS.md`: signed commits (`git commit -S`), conventional commit subjects, and no AI attribution.

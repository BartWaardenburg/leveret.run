import assert from "node:assert/strict";
import { test } from "node:test";

import { validateKnowledgeArchitecture } from "./check-knowledge-architecture.mjs";

test("validates the live repository knowledge architecture", () => {
  assert.deepEqual(validateKnowledgeArchitecture(), []);
});

import { assert, it } from "@effect/vitest";

import { EXODUS_ORCHESTRATION_INSTRUCTIONS } from "../../../src/server/sessions/orchestrationInstructions.ts";

it("provides delegation, thread, and preview guidance for the Pi extension", () => {
  for (const tool of [
    "orchestrator_capabilities",
    "delegate_task",
    "exodus_thread_read",
    "html_render",
  ]) {
    assert.include(EXODUS_ORCHESTRATION_INSTRUCTIONS, `\`${tool}\``);
  }
});

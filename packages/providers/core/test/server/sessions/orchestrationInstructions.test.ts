import { assert, it } from "@effect/vitest";

import { EXODUS_ORCHESTRATION_INSTRUCTIONS } from "../../../src/server/sessions/orchestrationInstructions.ts";

it("describes thread and preview tools without promising retired delegation commands", () => {
  for (const tool of ["task_status", "exodus_thread_read", "exodus_thread_launch", "html_render"]) {
    assert.include(EXODUS_ORCHESTRATION_INSTRUCTIONS, `\`${tool}\``);
  }
  for (const tool of [
    "delegate_task",
    "task_cancel",
    "orchestrator_capabilities",
    "create_threads",
  ]) {
    assert.notInclude(EXODUS_ORCHESTRATION_INSTRUCTIONS, `\`${tool}\``);
  }
});

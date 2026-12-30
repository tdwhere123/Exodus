import { assert, it } from "@effect/vitest";
import { EXODUS_PI_RUNTIME_MODE_ENV } from "../../../src/server/protocol/mcpExtensionSource.ts";
import { loadExtension, type ToolCallHook } from "./mcpExtension.testkit.ts";

it("runs routine commands directly and asks once before recognizable data loss", async () => {
  const { handlers } = await loadExtension({ [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access" });
  const hook = handlers.get("tool_call") as ToolCallHook;
  const prompts: string[] = [];
  let allow = false;
  const call = (command: string, toolName = "bash") =>
    hook(
      { toolName, input: { command } },
      {
        cwd: "/project",
        ui: {
          confirm: async (_title, detail) => {
            prompts.push(detail ?? "");
            return allow;
          },
        },
      },
    );
  for (const command of [
    "git status",
    "git clean -nfd",
    "git restore --staged x",
    "git restore -S x",
    "git -C repo checkout main",
    "git checkout -b topic",
    "git -C repo reset -- --hard",
    "echo rm file",
    "pnpm test",
  ]) {
    assert.isUndefined(await call(command));
  }
  assert.isUndefined(await call("Remove-Item note -WhatIf", "powershell"));
  assert.deepEqual(prompts, []);
  for (const command of [
    "rm file",
    "git status && git reset --hard",
    "git clean -fd",
    "git restore -- x",
    "git checkout .",
    "git checkout HEAD -- x",
    "git -C repo reset --hard",
    'git -C "repo dir" -c color.ui=false clean -fd',
  ]) {
    assert.isTrue((await call(command))?.block);
    assert.equal(
      prompts.at(-1),
      "This command can delete files or discard changes.\n/project\n" +
        JSON.stringify({ command }, null, 2),
    );
  }
  allow = true;
  assert.isUndefined(await call("Remove-Item -Recurse docs", "powershell"));
  assert.lengthOf(prompts, 9);
  assert.include(prompts.at(-1)!, "/project");
});

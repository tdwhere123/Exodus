import {
  createBashToolDefinition,
  createPowerShellToolDefinition,
  type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import { expect, it } from "@effect/vitest";

// The actual Pi definitions must delegate unchanged input to the managed executor.
// These operations never spawn an interpreter.
it.each([
  ["bash", createBashToolDefinition, "/工作 目录", 'printf "%s" "$PWD"'],
  [
    "powershell",
    createPowerShellToolDefinition,
    "D:\\工作 目录",
    "Get-ChildItem -LiteralPath '中文 路径' | ForEach-Object { $_.Name }",
  ],
] as const)(
  "preserves %s identity, context and cancellation through Pi operations",
  async (name, create, cwd, command) => {
    const ctx = { cwd } as ExtensionToolContext;
    const controller = new AbortController();
    const calls: string[] = [];
    const tool = create("/unused", {
      exposeSessionEnvironment: false,
      operations: {
        async exec(actual, directory, options) {
          calls.push(actual);
          expect(directory).toBe(cwd);
          expect(options.signal).toBe(controller.signal);
          expect(options.timeout).toBe(15);
          expect(options.env?.PI_SESSION_ID).toBeUndefined();
          options.signal?.throwIfAborted();
          options.onData(Buffer.from("中文 结果"));
          return { exitCode: calls.length === 1 ? 0 : 2 };
        },
      },
    });
    expect(tool.name).toBe(name);
    expect(tool.promptGuidelines).toBeUndefined();
    const run = (id: string) =>
      tool.execute(id, { command, timeout: 15 }, controller.signal, undefined, ctx);
    expect(await run("success")).toMatchObject({
      content: [{ type: "text", text: "中文 结果" }],
      structuredContent: { exit_code: 0 },
    });
    expect(await run("error")).toMatchObject({
      isError: true,
      structuredContent: { exit_code: 2 },
    });
    expect(calls).toEqual([command, command]);
    controller.abort();
    await expect(run("aborted")).rejects.toThrow(/aborted/i);
  },
);

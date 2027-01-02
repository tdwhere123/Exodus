// @effect-diagnostics nodeBuiltinImport:off -- Pi local shell regression tests create and inspect a controlled temporary workspace directory.
import type { BashOperations } from "@earendil-works/pi-coding-agent";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";

import {
  EXODUS_MCP_BEARER_ENV,
  EXODUS_MCP_URL_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import {
  EPOCH,
  NATIVE_OPERATION_SCOPE,
  OPERATION_ID,
  WINDOWS_WORKSPACE_CWD,
  WORKSPACE_CWD,
  loadNativeShellHarness,
  type ResourceResponse,
} from "./managedShell.testkit.ts";

const hostPlatform =
  HostProcess.Platform.defaultValue() === "win32"
    ? "win32"
    : HostProcess.Platform.defaultValue() === "darwin"
      ? "darwin"
      : "linux";
const hostShellTool = hostPlatform === "win32" ? "powershell" : "bash";

async function withTempWorkspace<T>(run: (cwd: string) => Promise<T>): Promise<T> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-pi-native-shell-"));
  try {
    const cwd = await NodeFSP.realpath(dir);
    return await run(cwd);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
}

const nativeCommands = (tool: "bash" | "powershell") =>
  tool === "powershell"
    ? {
        inspectEnvAndCwd:
          'Write-Output "PWD=$((Get-Location).Path)"; Write-Output "SAFE=$env:SAFE_VAR"; Write-Output "BEARER=$env:EXODUS_MCP_BEARER_TOKEN"; Write-Output "URL=$env:EXODUS_MCP_URL"; Write-Output "OPENAI=$env:OPENAI_API_KEY"; Write-Output "BASH_ENV=$env:BASH_ENV"',
        exitSeven: "Write-Output 'fail-out'; exit 7",
        quickOk: "Write-Output 'ok'",
        writeMarker: (name: string) => `Set-Content -Path '${name}' -Value 'written'`,
        streamThenSleep: (name: string) =>
          `Write-Output 'started'; Start-Sleep -Seconds 30; Set-Content -Path '${name}' -Value 'late'`,
      }
    : {
        inspectEnvAndCwd:
          'printf \'PWD=%s\\nSAFE=%s\\nBEARER=%s\\nURL=%s\\nOPENAI=%s\\nBASH_ENV=%s\\n\' "$PWD" "${SAFE_VAR:-}" "${EXODUS_MCP_BEARER_TOKEN:-}" "${EXODUS_MCP_URL:-}" "${OPENAI_API_KEY:-}" "${BASH_ENV:-}"',
        exitSeven: "printf 'fail-out\\n'; exit 7",
        quickOk: "printf 'ok\\n'",
        writeMarker: (name: string) => `printf 'written' > '${name}'`,
        streamThenSleep: (name: string) =>
          `printf 'started\\n'; sleep 30; printf 'late' > '${name}'`,
      };

describe("real Pi native local shell operations in a controlled temporary directory", () => {
  it("confirms native launch before executing Pi local shell, scrubs Exodus secrets, and reports host cwd receipt", async () => {
    await withTempWorkspace(async (cwd) => {
      const cmds = nativeCommands(hostShellTool);
      const confirmGate = Promise.withResolvers<ResourceResponse>();
      let confirmResolved = false;

      const harness = await loadNativeShellHarness({
        platform: hostPlatform,
        toolName: hostShellTool,
        cwd,
        // The real child process can take longer than one lease beat on Windows CI.
        // Keep the lease timer controlled; the separate renewal case advances it explicitly.
        fakeTimers: true,
        spawnEnv: {
          ...process.env,
          SAFE_VAR: "keep-native",
          [EXODUS_MCP_BEARER_ENV]: "secret-bridge-token",
          [EXODUS_MCP_URL_ENV]: "http://127.0.0.1:9999/mcp",
          OPENAI_API_KEY: "sk-host-secret",
          BASH_ENV: "/tmp/inject.sh",
        },
        resource: async (request) => {
          if (request.action === "confirm") {
            return confirmGate.promise.then((res) => {
              confirmResolved = true;
              return res;
            });
          }
          return undefined;
        },
      });

      const execution = harness.approveAndRun("call-native-ok", cmds.inspectEnvAndCwd);
      await harness.until("confirm");
      expect(confirmResolved).toBe(false);
      expect(harness.actions()).toEqual(["reserve", "launch", "confirm"]);
      const confirmReq = harness.resourceCalls[2]!.request;
      expect("pid" in confirmReq).toBe(false);
      expect("shellTool" in confirmReq).toBe(false);
      expect(confirmReq).toMatchObject({
        action: "confirm",
        operationId: OPERATION_ID,
        epoch: EPOCH,
        cwd,
        shell: {
          tool: hostShellTool,
          toolCallId: "call-native-ok",
          command: cmds.inspectEnvAndCwd,
        },
      });
      const expectedSummary = JSON.stringify({ command: cmds.inspectEnvAndCwd }, null, 2);
      expect(harness.confirmDetails[0]).toEqual({
        title: `Allow ${hostShellTool}?`,
        detail: expectedSummary,
      });
      expect(harness.projectOperations[0]?.summary).toBe(expectedSummary);

      confirmGate.resolve({ status: 200, reason: "running", epoch: EPOCH });
      const result = await execution;

      expect(harness.actions()).toEqual(["reserve", "launch", "confirm", "finish"]);
      const finishCall = harness.resourceCalls[3]!;
      expect(finishCall.signal).toBeUndefined();
      expect(finishCall.request.shell).toBeUndefined();
      expect(finishCall.request.shellTool).toBeUndefined();

      const output = result.content.map((part) => part.text ?? "").join("");
      expect(result.structuredContent).toMatchObject({ exit_code: 0 });
      expect(output.toLowerCase()).toContain(`pwd=${cwd.toLowerCase()}`);
      expect(output).toContain("SAFE=keep-native");
      expect(output).toContain("BEARER=");
      expect(output).not.toContain("secret-bridge-token");
      expect(output).not.toContain("http://127.0.0.1:9999/mcp");
      expect(output).not.toContain("sk-host-secret");
      expect(output).not.toContain("/tmp/inject.sh");
      expect(result.details?.exodusCommandLocation).toEqual({
        host: NodeOS.hostname(),
        cwd,
      });

      // Non-zero exit codes propagate through Pi's tool definition with exit_code and receipt.
      const nonZero = await harness.approveAndRun("call-native-exit7", cmds.exitSeven);
      expect(nonZero.isError).toBe(true);
      expect(nonZero.structuredContent).toMatchObject({ exit_code: 7 });
      expect(nonZero.content.map((part) => part.text ?? "").join("")).toContain("fail-out");
      expect(nonZero.details?.exodusCommandLocation).toEqual({
        host: NodeOS.hostname(),
        cwd,
      });
    });
  });

  it("denies unapproved, mutated, confirm-rejected, and non-native desktop launches without running Pi local shell", async () => {
    await withTempWorkspace(async (cwd) => {
      const cmds = nativeCommands(hostShellTool);
      const markerPath = NodePath.join(cwd, "denied.txt");
      const markerCmd = cmds.writeMarker("denied.txt");

      // 1. Missing project approval or mutated command fails before any admission request.
      const approvalHarness = await loadNativeShellHarness({
        platform: hostPlatform,
        toolName: hostShellTool,
        cwd,
      });
      await expect(approvalHarness.execute!("unapproved", { command: markerCmd })).rejects.toThrow(
        `Missing project approval for ${hostShellTool}.`,
      );
      expect(
        await approvalHarness.toolCallHook(
          { toolName: hostShellTool, toolCallId: "mutated", input: { command: cmds.quickOk } },
          { cwd, ui: { confirm: async () => true } },
        ),
      ).toBeUndefined();
      await expect(approvalHarness.execute!("mutated", { command: markerCmd })).rejects.toThrow(
        "Invalid project approval.",
      );
      expect(approvalHarness.resourceCalls).toHaveLength(0);
      expect(NodeFS.existsSync(markerPath)).toBe(false);

      // 2. Host confirm denials never invoke Pi local execution and always finish the lease.
      for (const scenario of [
        {
          name: "membership-unverified-then-stale-finish",
          confirm: { status: 409, reason: "membership_unverified", epoch: EPOCH },
          finish: { status: 409, reason: "stale_operation", epoch: EPOCH },
          expectedError: "Resource admission failed: membership_unverified",
        },
        {
          name: "revoked-403",
          confirm: { status: 403 },
          finish: undefined,
          expectedError: "Exodus refused the bash operation.",
        },
        {
          name: "unexpected-202-confirm",
          confirm: { status: 202, reason: "pending", epoch: EPOCH },
          finish: undefined,
          expectedError: "Resource admission failed: pending",
        },
        {
          name: "mismatched-confirm-directory",
          confirm: { status: 200, reason: "running", epoch: EPOCH, directory: "other-scope" },
          finish: undefined,
          expectedError: "Mismatched operation scope",
        },
      ] as const) {
        const harness = await loadNativeShellHarness({
          platform: hostPlatform,
          toolName: hostShellTool,
          cwd,
          resource: async (request) => {
            if (request.action === "confirm") return scenario.confirm;
            if (request.action === "finish" && scenario.finish) return scenario.finish;
            return undefined;
          },
        });
        await expect(harness.approveAndRun(`call-${scenario.name}`, markerCmd)).rejects.toThrow(
          scenario.expectedError,
        );
        expect(harness.actions()).toEqual(["reserve", "launch", "confirm", "finish"]);
        expect(NodeFS.existsSync(markerPath)).toBe(false);
      }

      // 3. Non-Linux hosts fail closed when launch omits native: true (never fall back to cgroup).
      for (const [platform, toolName] of [
        ["win32", "powershell"],
        ["darwin", "bash"],
      ] as const) {
        const nonNativeHarness = await loadNativeShellHarness({
          platform,
          toolName,
          cwd,
          resource: async (request) =>
            request.action === "launch"
              ? {
                  status: 200,
                  reason: "launching",
                  epoch: EPOCH,
                  directory: NATIVE_OPERATION_SCOPE,
                }
              : undefined,
        });
        await expect(
          nonNativeHarness.approveAndRun(`call-non-native-${platform}`, markerCmd),
        ).rejects.toThrow("Native shell launch confirmation is required");
        expect(nonNativeHarness.actions()).toEqual(["reserve", "launch", "finish"]);
        expect(NodeFS.existsSync(markerPath)).toBe(false);
      }
    });
  });

  it("cancels before confirm, aborts and times out running Pi local shell, aborts on renew failure, and surfaces cleanup_unknown", async () => {
    await withTempWorkspace(async (cwd) => {
      const cmds = nativeCommands(hostShellTool);
      const preConfirmMarker = NodePath.join(cwd, "pre-confirm.txt");
      const midAbortMarker = NodePath.join(cwd, "mid-abort.txt");
      const timeoutMarker = NodePath.join(cwd, "timeout.txt");
      const renewMarker = NodePath.join(cwd, "renew-abort.txt");

      // 1. Abort while confirm is in flight: never runs Pi local shell, finishes lease.
      const preConfirmAbort = new AbortController();
      const confirmGate = Promise.withResolvers<ResourceResponse>();
      const preConfirmHarness = await loadNativeShellHarness({
        platform: hostPlatform,
        toolName: hostShellTool,
        cwd,
        resource: async (request) =>
          request.action === "confirm" ? confirmGate.promise : undefined,
      });
      const preConfirmRun = preConfirmHarness.approveAndRun(
        "call-abort-confirm",
        cmds.writeMarker("pre-confirm.txt"),
        preConfirmAbort.signal,
      );
      await preConfirmHarness.until("confirm");
      preConfirmAbort.abort();
      confirmGate.resolve({ status: 200, reason: "running", epoch: EPOCH });
      await expect(preConfirmRun).rejects.toThrow(/aborted/i);
      expect(preConfirmHarness.actions()).toEqual(["reserve", "launch", "confirm", "finish"]);
      expect(NodeFS.existsSync(preConfirmMarker)).toBe(false);

      // 2. Abort while a real Pi local shell process is actively running.
      const midAbort = new AbortController();
      const started = Promise.withResolvers<void>();
      const midAbortHarness = await loadNativeShellHarness({
        platform: hostPlatform,
        toolName: hostShellTool,
        cwd,
      });
      const midAbortRun = midAbortHarness.approveAndRun(
        "call-mid-abort",
        cmds.streamThenSleep("mid-abort.txt"),
        midAbort.signal,
        (update) => {
          if (update.content?.some((part) => part.text?.includes("started"))) started.resolve();
        },
      );
      await started.promise;
      midAbort.abort();
      await expect(midAbortRun).rejects.toThrow(/Command aborted/i);
      expect(midAbortHarness.actions()).toEqual(["reserve", "launch", "confirm", "finish"]);
      expect(NodeFS.existsSync(midAbortMarker)).toBe(false);

      // 3. Pi native timeout terminates a real sleeping command and finishes the lease.
      const timeoutHarness = await loadNativeShellHarness({
        platform: hostPlatform,
        toolName: hostShellTool,
        cwd,
      });
      await expect(
        timeoutHarness.approveAndRun("call-timeout", {
          command: cmds.streamThenSleep("timeout.txt"),
          timeout: 0.3,
        }),
      ).rejects.toThrow(/Command timed out after 0\.3 seconds/i);
      expect(timeoutHarness.actions()).toEqual(["reserve", "launch", "confirm", "finish"]);
      expect(NodeFS.existsSync(timeoutMarker)).toBe(false);

      // 4. Renew 403 revocation aborts an actively running real Pi local shell process and wins over stale finish.
      const renewStarted = Promise.withResolvers<void>();
      const renewHarness = await loadNativeShellHarness({
        platform: hostPlatform,
        toolName: hostShellTool,
        cwd,
        fakeTimers: true,
        resource: async (request) => {
          if (request.action === "renew") return { status: 403 };
          if (request.action === "finish") {
            return { status: 409, reason: "stale_operation", epoch: EPOCH };
          }
          return undefined;
        },
      });
      const renewRun = renewHarness.approveAndRun(
        "call-renew-403",
        cmds.streamThenSleep("renew-abort.txt"),
        undefined,
        (update) => {
          if (update.content?.some((part) => part.text?.includes("started"))) {
            renewStarted.resolve();
          }
        },
      );
      await Promise.all([renewStarted.promise, renewHarness.waitForTimer()]);
      expect(renewHarness.timers.pending.map((timer) => timer.delayMs)).toEqual([5000]);
      renewHarness.timers.pending[0]!.trigger();
      await expect(renewRun).rejects.toThrow("Exodus refused the bash operation.");
      expect(renewHarness.actions()).toEqual(["reserve", "launch", "confirm", "renew", "finish"]);
      expect(NodeFS.existsSync(renewMarker)).toBe(false);

      // 5. Normal exit 0 + 409 cleanup_unknown surfaces the finish error.
      const cleanupHarness = await loadNativeShellHarness({
        platform: hostPlatform,
        toolName: hostShellTool,
        cwd,
        resource: async (request) =>
          request.action === "finish"
            ? { status: 409, reason: "cleanup_unknown", epoch: EPOCH }
            : undefined,
      });
      await expect(cleanupHarness.approveAndRun("call-cleanup", cmds.quickOk)).rejects.toThrow(
        "Resource admission failed: cleanup_unknown",
      );
    });
  });
});

describe("cross-platform native shell registration and lease protocol", () => {
  it.each([
    {
      platform: "win32" as const,
      toolName: "powershell" as const,
      otherTool: "bash" as const,
      command: "Write-Output 'win-ok'",
    },
    {
      platform: "darwin" as const,
      toolName: "bash" as const,
      otherTool: "powershell" as const,
      command: "printf 'mac-ok'",
    },
    {
      platform: "linux" as const,
      toolName: "bash" as const,
      otherTool: "powershell" as const,
      command: "printf 'linux-native-ok'",
    },
  ])(
    "registers only $toolName on $platform, confirms native launch before calling Pi local operations, renews, scrubs env, and finishes",
    async ({ platform, toolName, otherTool, command }) => {
      const confirmGate = Promise.withResolvers<ResourceResponse>();
      const execGate = Promise.withResolvers<{ exitCode: number | null }>();
      let reserveCount = 0;
      const factoryCalls: Array<"bash" | "powershell"> = [];
      const execCalls: Array<{
        readonly kind: "bash" | "powershell";
        readonly command: string;
        readonly cwd: string;
        readonly env: NodeJS.ProcessEnv | undefined;
        readonly timeout: number | undefined;
      }> = [];
      const makeOps =
        (kind: "bash" | "powershell"): (() => BashOperations) =>
        () => {
          factoryCalls.push(kind);
          return {
            async exec(actualCommand, actualCwd, options) {
              execCalls.push({
                kind,
                command: actualCommand,
                cwd: actualCwd,
                env: options.env,
                timeout: options.timeout,
              });
              options.onData(Buffer.from(`${kind}-output\n`));
              return execGate.promise;
            },
          };
        };

      const harness = await loadNativeShellHarness({
        platform,
        toolName,
        ceilingTools: ["bash", "powershell"],
        fakeTimers: true,
        mockHostFs: { hostname: `${platform}-host` },
        spawnEnv: {
          PATH: "/usr/bin",
          SAFE_VAR: "keep",
          [EXODUS_MCP_BEARER_ENV]: "secret-token",
          [EXODUS_MCP_URL_ENV]: "http://127.0.0.1:9999/mcp",
          OPENAI_API_KEY: "sk-secret",
          BASH_ENV: "/tmp/inject.sh",
        },
        localShellOperations: {
          bash: makeOps("bash"),
          powershell: makeOps("powershell"),
        },
        resource: async (request) => {
          if (request.action === "reserve") {
            reserveCount += 1;
            return {
              status: reserveCount === 1 ? 202 : 200,
              reason: reserveCount === 1 ? "waiting" : "reserved",
              epoch: EPOCH,
              operationId: OPERATION_ID,
            };
          }
          if (request.action === "confirm") return confirmGate.promise;
          return undefined;
        },
      });

      expect(harness.session.nativeTools.has(toolName)).toBe(true);
      expect(harness.session.nativeTools.has(otherTool)).toBe(false);
      const userBash = harness.session.handlers.get("user_bash") as () => {
        result: { exitCode: number };
      };
      expect(userBash().result.exitCode).toBe(1);

      const execution = harness.approveAndRun(`call-${platform}`, { command, timeout: 12 });

      // Queued reserve waits 500ms before retrying and does not invoke local operations yet.
      await Promise.race([harness.waitForTimer(), execution]);
      expect(harness.timers.pending.map((timer) => timer.delayMs)).toEqual([500]);
      expect(execCalls).toHaveLength(0);
      harness.timers.pending[0]!.trigger();

      // Confirm is sent WITHOUT pid, and Pi local operations have NOT run yet.
      await harness.until("confirm");
      expect(harness.actions()).toEqual(["reserve", "reserve", "launch", "confirm"]);
      expect(execCalls).toHaveLength(0);
      expect(harness.spawnRecords).toHaveLength(0);
      expect("pid" in harness.resourceCalls[3]!.request).toBe(false);

      confirmGate.resolve({ status: 200, reason: "running", epoch: EPOCH });
      await harness.waitForTimer();
      const expectedCwd = platform === "win32" ? WINDOWS_WORKSPACE_CWD : WORKSPACE_CWD;
      expect(factoryCalls).toEqual([toolName]);
      expect(execCalls).toHaveLength(1);
      expect(execCalls[0]).toMatchObject({
        kind: toolName,
        command,
        cwd: expectedCwd,
        timeout: 12,
      });
      expect(execCalls[0]!.env?.SAFE_VAR).toBe("keep");
      expect(execCalls[0]!.env?.PATH).toBe("/usr/bin");
      expect(execCalls[0]!.env?.[EXODUS_MCP_BEARER_ENV]).toBeUndefined();
      expect(execCalls[0]!.env?.[EXODUS_MCP_URL_ENV]).toBeUndefined();
      expect(execCalls[0]!.env?.OPENAI_API_KEY).toBeUndefined();
      expect(execCalls[0]!.env?.BASH_ENV).toBeUndefined();

      // Heartbeat renews on 5000ms timer with shell identity.
      expect(harness.timers.pending.map((timer) => timer.delayMs)).toEqual([5000]);
      const nextTimer = harness.until("timer");
      harness.timers.pending[0]!.trigger();
      await nextTimer;
      expect(harness.actions()).toEqual(["reserve", "reserve", "launch", "confirm", "renew"]);
      expect(harness.resourceCalls[4]!.request.shell).toEqual({
        tool: toolName,
        toolCallId: `call-${platform}`,
        command,
      });

      execGate.resolve({ exitCode: 0 });
      const result = await execution;
      expect(harness.actions()).toEqual([
        "reserve",
        "reserve",
        "launch",
        "confirm",
        "renew",
        "finish",
      ]);
      expect(harness.spawnRecords).toHaveLength(0);
      expect(result.structuredContent).toMatchObject({ exit_code: 0 });
      expect(result.content.map((part) => part.text ?? "").join("")).toContain(
        `${toolName}-output`,
      );
      expect(result.details?.exodusCommandLocation).toEqual({
        host: `${platform}-host`,
        cwd: expectedCwd,
      });
    },
  );

  it.each([
    { platform: "win32" as const, toolName: "powershell" as const },
    { platform: "darwin" as const, toolName: "bash" as const },
  ])(
    "sends shellTool without bounded shell for oversized $platform $toolName commands while preserving full command and plain bounded approval summary",
    async ({ platform, toolName }) => {
      const longCommand = `${toolName === "powershell" ? "Write-Output" : "echo"} '${"x".repeat(17_000)}'`;
      const execGate = Promise.withResolvers<{ exitCode: number | null }>();
      let receivedCommand: string | undefined;
      const stubOps = (): BashOperations => ({
        async exec(actualCommand, _cwd, options) {
          receivedCommand = actualCommand;
          options.onData(Buffer.from("long-ok\n"));
          return execGate.promise;
        },
      });
      const harness = await loadNativeShellHarness({
        platform,
        toolName,
        fakeTimers: true,
        mockHostFs: { hostname: `${platform}-host` },
        localShellOperations: { bash: stubOps, powershell: stubOps },
      });

      const execution = harness.approveAndRun(`call-long-${platform}`, longCommand);
      await Promise.race([harness.waitForTimer(), execution]);

      const detail = harness.confirmDetails[0]?.detail ?? "";
      const projectSummary = harness.projectOperations[0]?.summary ?? "";
      expect(detail).toBe(projectSummary);
      expect(detail).not.toContain("Linux container");
      expect(detail).toContain("more characters not shown (sha256 ");
      expect(detail.length).toBeLessThanOrEqual(4500);

      const nextTimer = harness.until("timer");
      harness.timers.pending[0]!.trigger();
      await nextTimer;

      execGate.resolve({ exitCode: 0 });
      const result = await execution;
      expect(result.structuredContent).toMatchObject({ exit_code: 0 });
      expect(receivedCommand).toBe(longCommand);
      expect(harness.actions()).toEqual(["reserve", "launch", "confirm", "renew", "finish"]);
      for (const call of harness.resourceCalls.slice(0, 4)) {
        expect("shell" in call.request).toBe(false);
        expect(call.request.shellTool).toBe(toolName);
      }
      const finishReq = harness.resourceCalls[4]!.request;
      expect("shell" in finishReq).toBe(false);
      expect("shellTool" in finishReq).toBe(false);
    },
  );
});

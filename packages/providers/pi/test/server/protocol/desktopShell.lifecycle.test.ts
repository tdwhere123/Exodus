import { describe, expect, it } from "@effect/vitest";
import { EXODUS_MCP_BEARER_ENV } from "../../../src/server/protocol/mcpExtensionSource.ts";
import {
  loadDesktopIsolatedShellHarness,
  EPOCH,
  OPERATION_ID,
  CONTAINER_ID,
  OTHER_CONTAINER_ID,
  DESKTOP_OPERATION_SCOPE,
  WORKSPACE_CWD,
  HOME_DIR,
  type ResourceResponse,
} from "./managedShell.testkit.ts";
describe("desktop isolated container shell execution lifecycle", () => {
  it.each([
    {
      platform: "win32" as const,
      toolName: "powershell" as const,
      otherTool: "bash" as const,
      command: "Write-Output 'win-ok'",
      expectedInterpreterArgs: [
        "pwsh",
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Write-Output 'win-ok'",
      ],
      expectedEnv: {
        SystemRoot: "C:\\Windows",
        SystemDrive: "C:",
        USERPROFILE: "C:\\Users\\fixture",
        TEMP: "C:\\Users\\fixture\\AppData\\Local\\Temp",
      },
    },
    {
      platform: "darwin" as const,
      toolName: "bash" as const,
      otherTool: "powershell" as const,
      command: "printf 'mac-ok'",
      expectedInterpreterArgs: ["/bin/bash", "-c", "printf 'mac-ok'"],
      expectedEnv: {
        HOME: HOME_DIR,
        TMPDIR: "/tmp/fixture",
      },
    },
  ])(
    "confirms isolation without pid before spawning trusted docker exec for $platform $toolName, isolates CLI env, renews, streams post-exit bytes, and reports Linux container /workspace",
    async ({ platform, toolName, otherTool, command, expectedInterpreterArgs, expectedEnv }) => {
      const confirmGate = Promise.withResolvers<ResourceResponse>();
      const finishGate = Promise.withResolvers<ResourceResponse>();
      let reserveCount = 0;
      let resolved = false;
      const harness = await loadDesktopIsolatedShellHarness({
        platform,
        toolName,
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
          if (request.action === "finish") return finishGate.promise;
          return undefined;
        },
      });

      expect(harness.session.nativeTools.has(toolName)).toBe(true);
      expect(harness.session.nativeTools.has(otherTool)).toBe(false);
      const userBash = harness.session.handlers.get("user_bash") as () => {
        result: { exitCode: number };
      };
      expect(userBash().result.exitCode).toBe(1);

      const execution = harness.approveAndRun(`call-${platform}`, command).then((res) => {
        resolved = true;
        return res;
      });

      // Queued reserve waits 500ms before retrying and does not spawn yet.
      await harness.waitForTimer();
      expect(harness.timers.pending.map((timer) => timer.delayMs)).toEqual([500]);
      expect(harness.spawnRecords).toHaveLength(0);
      const expectedApprovalHeader =
        toolName === "powershell"
          ? "PowerShell 7 · Linux container · /workspace · Linux Git"
          : "Bash · Linux container · /workspace · Linux Git";
      const expectedSummary = `${expectedApprovalHeader}\n${JSON.stringify({ command }, null, 2)}`;
      expect(harness.confirmDetails[0]).toEqual({
        title: `Allow ${toolName}?`,
        detail: expectedSummary,
      });
      expect(harness.projectOperations[0]?.summary).toBe(expectedSummary);
      harness.timers.pending[0]!.trigger();

      // Confirm is sent WITHOUT pid, and spawn has NOT occurred yet.
      await harness.until("confirm");
      expect(harness.actions()).toEqual(["reserve", "reserve", "launch", "confirm"]);
      expect(harness.spawnRecords).toHaveLength(0);
      const confirmReq = harness.resourceCalls[3]!.request;
      expect("pid" in confirmReq).toBe(false);
      expect("shellTool" in confirmReq).toBe(false);
      expect(confirmReq).toMatchObject({
        action: "confirm",
        operationId: OPERATION_ID,
        epoch: EPOCH,
        cwd: WORKSPACE_CWD,
        operation: { tool: toolName, path: WORKSPACE_CWD, summary: expectedSummary },
        shell: { tool: toolName, toolCallId: `call-${platform}`, command },
      });

      // Host confirms isolation and returns trusted docker exec prefix -> now spawn runs.
      confirmGate.resolve({
        status: 200,
        reason: "running",
        epoch: EPOCH,
        containerId: CONTAINER_ID,
        isolatedExec: { command: harness.dockerCommand, args: harness.dockerExecPrefix },
      });

      const child = await harness.spawned;
      await harness.waitForTimer();
      expect(harness.spawnRecords).toHaveLength(1);
      const spawn = harness.spawnRecords[0]!;
      expect(spawn.command).toBe(harness.dockerCommand);
      expect(spawn.args).toEqual([...harness.dockerExecPrefix, ...expectedInterpreterArgs]);
      expect(spawn.options.stdio).toEqual(["ignore", "pipe", "pipe"]);
      if (platform === "win32") expect(spawn.options.windowsHide).toBe(true);
      // CLI env receives ONLY minimal host keys; host secrets, DOCKER_* and options.env are excluded.
      expect(spawn.options.env).toEqual(expectedEnv);
      expect(spawn.options.env?.DOCKER_HOST).toBeUndefined();
      expect(spawn.options.env?.DOCKER_CONTEXT).toBeUndefined();
      expect(spawn.options.env?.DOCKER_CONFIG).toBeUndefined();
      expect(spawn.options.env?.OPENAI_API_KEY).toBeUndefined();
      expect(spawn.options.env?.[EXODUS_MCP_BEARER_ENV]).toBeUndefined();
      expect(spawn.options.env?.SAFE_VAR).toBeUndefined();
      expect(spawn.options.env?.PATH).toBeUndefined();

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

      // Exit stops heartbeat, sends finish without shell/signal, and drains post-exit output until close.
      child.stdout.write(Buffer.from("before-exit\n"));
      const finishSent = harness.until("finish");
      child.emitExit(0, null);
      await finishSent;
      expect(harness.timers.pending).toEqual([]);
      const finishCall = harness.resourceCalls[5]!;
      expect(finishCall.signal).toBeUndefined();
      expect(finishCall.request.shell).toBeUndefined();
      expect(finishCall.request.shellTool).toBeUndefined();
      expect(resolved).toBe(false);

      const finishCompleted = harness.until("finished");
      finishGate.resolve({ status: 200, reason: "released", epoch: EPOCH });
      await finishCompleted;
      expect(resolved).toBe(false);

      child.stdout.write(Buffer.from("after-exit\n"));
      child.stderr.write(Buffer.from("stderr-tail\n"));
      child.emitClose(0, null);

      const result = await execution;
      const output = result.content.map((part) => part.text ?? "").join("");
      expect(output).toContain("before-exit\n");
      expect(output).toContain("after-exit\n");
      expect(output).toContain("stderr-tail\n");
      expect(result.structuredContent).toMatchObject({ exit_code: 0 });
      expect(result.details?.exodusCommandLocation).toEqual({
        host: "Linux container",
        cwd: "/workspace",
      });
    },
  );

  it.each([
    {
      name: "missing launch containerId",
      launch: {
        status: 200,
        reason: "launching",
        epoch: EPOCH,
        directory: DESKTOP_OPERATION_SCOPE,
      },
      expectedActions: ["reserve", "launch", "finish"],
      expectedError: /isolated container identity/i,
    },
    {
      name: "non-64-hex launch containerId",
      launch: {
        status: 200,
        reason: "launching",
        epoch: EPOCH,
        directory: DESKTOP_OPERATION_SCOPE,
        containerId: "deadbeef1234",
      },
      expectedActions: ["reserve", "launch", "finish"],
      expectedError: /isolated container identity/i,
    },
    {
      name: "early isolatedExec in launch while confirm fails 409",
      launch: {
        status: 200,
        reason: "launching",
        epoch: EPOCH,
        directory: DESKTOP_OPERATION_SCOPE,
        containerId: CONTAINER_ID,
        isolatedExec: {
          command: "docker",
          args: ["exec", "-i", CONTAINER_ID],
        },
      },
      confirm: { status: 409, reason: "isolation_unverified", epoch: EPOCH },
      finish: { status: 409, reason: "stale_operation", epoch: EPOCH },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: "Resource admission failed: isolation_unverified",
    },
    {
      name: "missing isolatedExec on confirm",
      confirm: { status: 200, reason: "running", epoch: EPOCH, containerId: CONTAINER_ID },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Missing isolated exec/i,
    },
    {
      name: "mismatched confirm containerId",
      confirm: {
        status: 200,
        reason: "running",
        epoch: EPOCH,
        containerId: OTHER_CONTAINER_ID,
        isolatedExec: { command: "docker", args: ["exec", "-i", CONTAINER_ID] },
      },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Mismatched isolated container identity/i,
    },
    {
      name: "mismatched confirm directory",
      confirm: {
        status: 200,
        reason: "running",
        epoch: EPOCH,
        directory: "other-operation-scope",
        containerId: CONTAINER_ID,
        isolatedExec: { command: "docker", args: ["exec", "-i", CONTAINER_ID] },
      },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Mismatched operation scope/i,
    },
    {
      name: "mismatched containerId in isolatedExec args",
      confirm: {
        status: 200,
        reason: "running",
        epoch: EPOCH,
        containerId: CONTAINER_ID,
        isolatedExec: { command: "docker", args: ["exec", "-i", OTHER_CONTAINER_ID] },
      },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Mismatched or invalid isolated container exec prefix/i,
    },
    {
      name: "missing -i flag in isolatedExec args",
      confirm: {
        status: 200,
        reason: "running",
        epoch: EPOCH,
        containerId: CONTAINER_ID,
        isolatedExec: { command: "docker", args: ["exec", "-w", "/workspace", CONTAINER_ID] },
      },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Mismatched or invalid isolated container exec prefix/i,
    },
    {
      name: "missing exec subcommand in isolatedExec args",
      confirm: {
        status: 200,
        reason: "running",
        epoch: EPOCH,
        containerId: CONTAINER_ID,
        isolatedExec: { command: "docker", args: ["run", "-i", CONTAINER_ID] },
      },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Mismatched or invalid isolated container exec prefix/i,
    },
    {
      name: "interpreter smuggled after containerId in isolatedExec args",
      confirm: {
        status: 200,
        reason: "running",
        epoch: EPOCH,
        containerId: CONTAINER_ID,
        isolatedExec: { command: "docker", args: ["exec", "-i", CONTAINER_ID, "/bin/sh"] },
      },
      expectedActions: ["reserve", "launch", "confirm", "finish"],
      expectedError: /Mismatched or invalid isolated container exec prefix/i,
    },
  ])(
    "rejects $name without spawning docker exec and still finishes the lease",
    async ({ launch, confirm, finish, expectedActions, expectedError }) => {
      for (const [platform, toolName] of [
        ["win32", "powershell"],
        ["darwin", "bash"],
      ] as const) {
        const harness = await loadDesktopIsolatedShellHarness({
          platform,
          toolName,
          resource: async (request) => {
            if (request.action === "launch" && launch) return launch;
            if (request.action === "confirm" && confirm) return confirm;
            if (request.action === "finish" && finish) return finish;
            return undefined;
          },
        });
        await expect(harness.approveAndRun("call-reject", "echo denied")).rejects.toThrow(
          expectedError,
        );
        expect(harness.spawnRecords).toHaveLength(0);
        expect(harness.actions()).toEqual(expectedActions);
      }
    },
  );

  it("enforces approval binding, pre-spawn cancel, renew revocation, spawn errors, and cleanup_unknown on desktop isolated shell", async () => {
    // 1. Direct execute without approval or with mutated command is rejected before any admission call.
    const approvalHarness = await loadDesktopIsolatedShellHarness({
      platform: "win32",
      toolName: "powershell",
    });
    await expect(
      approvalHarness.execute!("unapproved", { command: "Write-Output 'no'" }),
    ).rejects.toThrow("Missing project approval for powershell.");
    expect(
      await approvalHarness.toolCallHook(
        {
          toolName: "powershell",
          toolCallId: "mutated",
          input: { command: "Write-Output 'original'" },
        },
        { cwd: WORKSPACE_CWD, ui: { confirm: async () => true } },
      ),
    ).toBeUndefined();
    await expect(
      approvalHarness.execute!("mutated", { command: "Write-Output 'changed'" }),
    ).rejects.toThrow("Invalid project approval.");
    expect(approvalHarness.resourceCalls).toHaveLength(0);
    expect(approvalHarness.spawnRecords).toHaveLength(0);

    // 2. Abort during confirm never spawns docker exec and finishes the lease.
    const abortController = new AbortController();
    const confirmGate = Promise.withResolvers<ResourceResponse>();
    const abortHarness = await loadDesktopIsolatedShellHarness({
      platform: "win32",
      toolName: "powershell",
      resource: async (request) => (request.action === "confirm" ? confirmGate.promise : undefined),
    });
    const abortedRun = abortHarness.approveAndRun(
      "call-abort-confirm",
      "Start-Sleep 5",
      abortController.signal,
    );
    await abortHarness.until("confirm");
    abortController.abort();
    confirmGate.resolve({
      status: 200,
      reason: "running",
      epoch: EPOCH,
      containerId: CONTAINER_ID,
      isolatedExec: { command: abortHarness.dockerCommand, args: abortHarness.dockerExecPrefix },
    });
    await expect(abortedRun).rejects.toThrow("aborted");
    expect(abortHarness.spawnRecords).toHaveLength(0);
    expect(abortHarness.actions()).toEqual(["reserve", "launch", "confirm", "finish"]);

    // 3. Renew 403 kills child with SIGKILL and preserves the revocation error over stale finish.
    const renewHarness = await loadDesktopIsolatedShellHarness({
      platform: "darwin",
      toolName: "bash",
      resource: async (request) => {
        if (request.action === "renew") return { status: 403 };
        if (request.action === "finish") {
          return { status: 409, reason: "stale_operation", epoch: EPOCH };
        }
        return undefined;
      },
    });
    const renewRun = renewHarness.approveAndRun("call-renew-403", "sleep 60");
    const renewChild = await renewHarness.spawned;
    await renewHarness.waitForTimer();
    renewHarness.timers.pending[0]!.trigger();
    await expect(renewRun).rejects.toThrow("Exodus refused the bash operation.");
    expect(renewChild.killSignals).toContain("SIGKILL");

    // 4. Normal exit 0 + 409 cleanup_unknown surfaces the finish error without hanging on pipes.
    const cleanupHarness = await loadDesktopIsolatedShellHarness({
      platform: "win32",
      toolName: "powershell",
      resource: async (request) =>
        request.action === "finish"
          ? { status: 409, reason: "cleanup_unknown", epoch: EPOCH }
          : undefined,
    });
    const cleanupRun = cleanupHarness.approveAndRun("call-cleanup-unknown", "Write-Output 'ok'");
    const cleanupChild = await cleanupHarness.spawned;
    await cleanupHarness.waitForTimer();
    cleanupChild.stdout.write(Buffer.from("partial\n"));
    cleanupChild.emitExit(0, null);
    await expect(cleanupRun).rejects.toThrow("Resource admission failed: cleanup_unknown");

    // 5. Spawn ENOENT (pid === undefined) finishes lease without hanging on close.
    const enoentHarness = await loadDesktopIsolatedShellHarness({
      platform: "darwin",
      toolName: "bash",
      childOptions: { pid: undefined },
    });
    const enoentRun = enoentHarness.approveAndRun("call-enoent", "echo hi");
    const enoentChild = await enoentHarness.spawned;
    enoentChild.emit("error", Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT" }));
    await expect(enoentRun).rejects.toThrow("ENOENT");
    expect(enoentHarness.actions()).toEqual(["reserve", "launch", "confirm", "finish"]);
  });

  it.each([
    {
      platform: "win32" as const,
      toolName: "powershell" as const,
      expectedHeader: "PowerShell 7 · Linux container · /workspace · Linux Git",
    },
    {
      platform: "darwin" as const,
      toolName: "bash" as const,
      expectedHeader: "Bash · Linux container · /workspace · Linux Git",
    },
  ])(
    "sends shellTool without bounded shell for oversized $platform $toolName commands while preserving full command and bounded approval summary",
    async ({ platform, toolName, expectedHeader }) => {
      const longCommand = `${toolName === "powershell" ? "Write-Output" : "echo"} '${"x".repeat(17_000)}'`;
      const harness = await loadDesktopIsolatedShellHarness({ platform, toolName });
      const execution = harness.approveAndRun(`call-long-${platform}`, longCommand);
      const child = await harness.spawned;
      await harness.waitForTimer();

      // Both confirm detail and project operation summary carry the desktop header and stay within 4500 chars.
      const detail = harness.confirmDetails[0]?.detail ?? "";
      const projectSummary = harness.projectOperations[0]?.summary ?? "";
      expect(detail).toBe(projectSummary);
      expect(detail.startsWith(`${expectedHeader}\n`)).toBe(true);
      expect(detail).toContain("more characters not shown (sha256 ");
      expect(detail.length).toBeLessThanOrEqual(4500);

      // Renew once to verify shellTool on reserve, launch, confirm, and renew.
      const nextTimer = harness.until("timer");
      harness.timers.pending[0]!.trigger();
      await nextTimer;

      child.stdout.write(Buffer.from("long-ok\n"));
      const finishDone = harness.until("finished");
      child.emitExit(0, null);
      await finishDone;
      child.emitClose(0, null);

      const result = await execution;
      expect(result.structuredContent).toMatchObject({ exit_code: 0 });
      expect(harness.spawnRecords[0]!.args.at(-1)).toBe(longCommand);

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

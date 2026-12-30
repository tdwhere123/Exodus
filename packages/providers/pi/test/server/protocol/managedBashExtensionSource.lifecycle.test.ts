import { describe, expect, it } from "@effect/vitest";
import { EXODUS_MCP_BEARER_ENV } from "../../../src/server/protocol/mcpExtensionSource.ts";
import {
  loadManagedBashHarness,
  EPOCH,
  OPERATION_ID,
  SCOPE_DIR,
  WORKSPACE_CWD,
  DEFAULT_RESPONSES,
  type ResourceResponse,
} from "./managedShell.testkit.ts";
describe("managedBashExtensionSource execution lifecycle", () => {
  it("completes startup handshake, renews while running, drains on finish, and reads post-exit output before resolving", async () => {
    const confirmGate = Promise.withResolvers<ResourceResponse>();
    const finishGate = Promise.withResolvers<ResourceResponse>();
    let resolved = false;
    const harness = await loadManagedBashHarness({
      resource: async (request) => {
        if (request.action === "confirm") return confirmGate.promise;
        if (request.action === "finish") return finishGate.promise;
        return undefined;
      },
    });

    const execution = harness.approveAndRun("call-handshake", "printf ok").then((res) => {
      resolved = true;
      return res;
    });

    const child = await harness.spawned;
    expect(harness.confirmDetails[0]).toEqual({
      title: "Allow bash?",
      detail: JSON.stringify({ command: "printf ok" }, null, 2),
    });
    expect(harness.projectOperations[0]?.summary).toBe(
      JSON.stringify({ command: "printf ok" }, null, 2),
    );
    const spawn = harness.spawnRecords[0]!;
    expect(spawn.command).toBe("/bin/sh");
    expect(spawn.args.slice(0, 5)).toEqual([
      "-c",
      expect.stringContaining("cgroup.procs"),
      "exodus-bash",
      SCOPE_DIR,
      "printf ok",
    ]);
    expect(spawn.options.env?.SAFE_VAR).toBe("keep");
    expect(spawn.options.env?.OPENAI_API_KEY).toBeUndefined();
    expect(spawn.options.env?.[EXODUS_MCP_BEARER_ENV]).toBeUndefined();
    expect(harness.actions()).toEqual(["reserve", "launch"]);
    expect(child.stdinWrites).toEqual([]);

    // Emit fd 3 readiness byte; confirm carries exact PID while stdin remains gated.
    child.handshake.end("R");
    await harness.until("confirm");
    expect(harness.actions()).toEqual(["reserve", "launch", "confirm"]);
    expect(harness.resourceCalls[2]!.request).toMatchObject({
      action: "confirm",
      operationId: OPERATION_ID,
      epoch: EPOCH,
      pid: 4242,
      cwd: WORKSPACE_CWD,
      shell: { tool: "bash", toolCallId: "call-handshake", command: "printf ok" },
    });
    expect(child.stdinWrites).toEqual([]);
    expect(harness.realpathCalls).toEqual([]);

    // Confirm succeeds -> /proc/<pid>/cwd observed, "go\n" sent, renew timer armed.
    confirmGate.resolve(DEFAULT_RESPONSES.confirm!);
    await harness.until("timer");
    expect(harness.realpathCalls).toEqual(["/proc/4242/cwd"]);
    expect(child.stdinWrites).toEqual(["go\n"]);
    expect(harness.timers.pending.map((timer) => timer.delayMs)).toEqual([5000]);

    harness.timers.pending[0]!.trigger();
    await harness.until("timer");
    expect(harness.actions()).toEqual(["reserve", "launch", "confirm", "renew"]);
    expect(harness.timers.pending.map((timer) => timer.delayMs)).toEqual([5000]);

    // Normal exit stops heartbeat and sends finish before reading remaining pipe bytes.
    child.stdout.write(Buffer.from("before-exit\n"));
    child.emitExit(0, null);
    await harness.until("finish");
    expect(harness.timers.pending).toEqual([]);
    expect(harness.actions()).toEqual(["reserve", "launch", "confirm", "renew", "finish"]);
    const finishCall = harness.resourceCalls[4]!;
    expect(finishCall.signal).toBeUndefined();
    expect(finishCall.request.shell).toBeUndefined();
    expect(finishCall.request.exitSignal).toBeUndefined();
    expect(resolved).toBe(false);

    // After verified finish, execution still waits for post-exit chunks until close.
    finishGate.resolve(DEFAULT_RESPONSES.finish!);
    await harness.until("finished");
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
      host: "fixture-host",
      cwd: WORKSPACE_CWD,
    });
  });

  it("rejects invalid handshake bytes, premature fd3 EOF, and spawn errors without confirm or hanging on close", async () => {
    for (const scenario of ["invalid-byte", "fd3-eof", "spawn-enoent"] as const) {
      const harness = await loadManagedBashHarness({
        childOptions: { pid: scenario === "spawn-enoent" ? undefined : 4242 },
        resource: async (request, _signal, child) => {
          if (request.action === "finish" && scenario !== "spawn-enoent") {
            child!.emitClose(125, null);
          }
          return undefined;
        },
      });

      const execution = harness.approveAndRun(`call-${scenario}`, "echo bad");
      const child = await harness.spawned;

      if (scenario === "invalid-byte") {
        child.handshake.end("X");
        await expect(execution).rejects.toThrow("Invalid scope handshake");
        expect(child.killSignals).toContain("SIGKILL");
      } else if (scenario === "fd3-eof") {
        child.handshake.end();
        await expect(execution).rejects.toThrow("Bash scope bootstrap exited");
      } else {
        // Node does not guarantee close when spawn fails with ENOENT (pid === undefined).
        child.emit("error", Object.assign(new Error("spawn /bin/sh ENOENT"), { code: "ENOENT" }));
        await expect(execution).rejects.toThrow("ENOENT");
      }

      expect(child.stdinWrites).toEqual([]);
      expect(child.stdin.destroyed).toBe(true);
      expect(harness.actions()).toEqual(["reserve", "launch", "finish"]);
    }
  });

  it("cancels before confirmation during handshake or launch without calling confirm, sending go, or reporting unexplained SIGKILL", async () => {
    const handshakeAbort = new AbortController();
    const harness = await loadManagedBashHarness({
      childOptions: { emitErrorOnAbort: false },
      resource: async (request, _signal, child) => {
        if (request.action === "finish") {
          child!.emitExit(null, "SIGKILL");
          child!.emitClose(null, "SIGKILL");
        }
        return undefined;
      },
    });

    const pendingHandshake = harness.approveAndRun(
      "call-cancel-handshake",
      "sleep 10",
      handshakeAbort.signal,
    );
    const child = await harness.spawned;

    handshakeAbort.abort();
    await expect(pendingHandshake).rejects.toThrow("aborted");
    expect(child.stdinWrites).toEqual([]);
    expect(child.stdin.destroyed).toBe(true);
    expect(child.killSignals).toEqual(["SIGKILL"]);
    expect(harness.actions()).toEqual(["reserve", "launch", "finish"]);
    expect(harness.resourceCalls[2]!.request.exitSignal).toBeUndefined();

    // Abort while launch is in flight: never spawns child, still finishes lease.
    const launchAbort = new AbortController();
    const launchGate = Promise.withResolvers<ResourceResponse>();
    const preSpawn = await loadManagedBashHarness({
      resource: async (request) => (request.action === "launch" ? launchGate.promise : undefined),
    });

    const pendingLaunch = preSpawn.approveAndRun(
      "call-cancel-launch",
      "echo never",
      launchAbort.signal,
    );
    await preSpawn.until("launch");
    launchAbort.abort();
    launchGate.resolve(DEFAULT_RESPONSES.launch!);
    await expect(pendingLaunch).rejects.toThrow("aborted");
    expect(preSpawn.spawnRecords).toHaveLength(0);
    expect(preSpawn.actions()).toEqual(["reserve", "launch", "finish"]);
  });

  it("keeps the gate closed when the input pipe fails during confirmation", async () => {
    const harness = await loadManagedBashHarness({
      resource: async (request, _signal, child) => {
        if (request.action === "confirm") child!.stdin.emit("error", new Error("broken pipe"));
        if (request.action === "finish") child!.emitClose();
        return undefined;
      },
    });
    const execution = harness.approveAndRun("call-broken-gate", "echo never");
    const child = await harness.spawned;
    child.handshake.end("R");
    await expect(execution).rejects.toThrow("broken pipe");
    expect(child.stdinWrites).toEqual([]);
    expect(harness.actions()).toEqual(["reserve", "launch", "confirm", "finish"]);
  });

  it("preserves confirmation rejection errors under simulated guard responses and never sends go", async () => {
    // 409 membership_unverified already drains and removes the op in PhysicalResourceAdmission,
    // so the follow-up finish returns 409 stale_operation. The original rejection must survive.
    for (const scenario of [
      {
        name: "membership-unverified-then-stale-finish",
        confirm: { status: 409, reason: "membership_unverified", epoch: EPOCH },
        finish: { status: 409, reason: "stale_operation", epoch: EPOCH },
        expectedError: "Resource admission failed: membership_unverified",
        closeOnFinish: false,
      },
      {
        name: "revoked-403-then-finish-200",
        confirm: { status: 403 },
        finish: DEFAULT_RESPONSES.finish!,
        expectedError: "Exodus refused the bash operation.",
        closeOnFinish: true,
      },
      {
        name: "unexpected-202-confirm",
        confirm: { status: 202, reason: "pending", epoch: EPOCH },
        finish: DEFAULT_RESPONSES.finish!,
        expectedError: "Resource admission failed: pending",
        closeOnFinish: true,
      },
    ] as const) {
      const harness = await loadManagedBashHarness({
        resource: async (request, _signal, child) => {
          if (request.action === "confirm") return scenario.confirm;
          if (request.action === "finish") {
            if (scenario.closeOnFinish) child!.emitClose(null, "SIGKILL");
            return scenario.finish;
          }
          return undefined;
        },
      });

      const execution = harness.approveAndRun(`call-${scenario.name}`, "echo denied");
      const child = await harness.spawned;
      child.handshake.end("R");

      await expect(execution).rejects.toThrow(scenario.expectedError);
      expect(child.stdinWrites).toEqual([]);
      expect(child.stdin.destroyed).toBe(true);
      expect(child.killSignals).toContain("SIGKILL");
      expect(harness.realpathCalls).toEqual([]);
      expect(harness.actions()).toEqual(["reserve", "launch", "confirm", "finish"]);
    }
  });

  it("never sends go to an aborted or already-revoked process after confirm resolves", async () => {
    // Case 1: caller aborts while confirm is in flight and confirm still resolves 200.
    const abortController = new AbortController();
    const abortConfirmGate = Promise.withResolvers<ResourceResponse>();
    const abortHarness = await loadManagedBashHarness({
      childOptions: { emitErrorOnAbort: false },
      resource: async (request, _signal, child) => {
        if (request.action === "confirm") return abortConfirmGate.promise;
        if (request.action === "finish") child!.emitClose(null, "SIGKILL");
        return undefined;
      },
    });
    const abortRun = abortHarness.approveAndRun(
      "call-abort-confirm-race",
      "echo never",
      abortController.signal,
    );
    const abortChild = await abortHarness.spawned;
    abortChild.handshake.end("R");
    await abortHarness.until("confirm");
    abortController.abort();
    abortConfirmGate.resolve(DEFAULT_RESPONSES.confirm!);
    await expect(abortRun).rejects.toThrow("aborted");
    expect(abortChild.stdinWrites).toEqual([]);
    expect(abortChild.stdin.destroyed).toBe(true);
    expect(abortHarness.realpathCalls).toEqual([]);

    // Case 2: child is externally SIGKILLed during confirm (signal is not aborted).
    const killedConfirmGate = Promise.withResolvers<ResourceResponse>();
    const killedHarness = await loadManagedBashHarness({
      childOptions: { pid: 5150 },
      resource: async (request, _signal, child) => {
        if (request.action === "confirm") return killedConfirmGate.promise;
        if (request.action === "finish") child!.emitClose(null, "SIGKILL");
        return undefined;
      },
    });
    const killedRun = killedHarness.approveAndRun("call-revoked-during-confirm", "echo never");
    const killedChild = await killedHarness.spawned;
    killedChild.handshake.end("R");
    await killedHarness.until("confirm");
    killedChild.emitExit(null, "SIGKILL");
    killedConfirmGate.resolve(DEFAULT_RESPONSES.confirm!);
    await expect(killedRun).rejects.toThrow("Bash scope bootstrap exited");
    expect(killedChild.stdinWrites).toEqual([]);
    expect(killedHarness.realpathCalls).toEqual([]);
    expect(killedHarness.timers.pending).toEqual([]);
    expect(killedHarness.resourceCalls[3]!.request).toMatchObject({
      action: "finish",
      exitSignal: "SIGKILL",
    });

    // Case 3: child exits during /proc/<pid>/cwd observation after confirm returned 200.
    const realpathGate = Promise.withResolvers<string>();
    const realpathHarness = await loadManagedBashHarness({
      childOptions: { pid: 6262 },
      realpath: () => realpathGate.promise,
      resource: async (request, _signal, child) => {
        if (request.action === "finish") child!.emitClose(125, null);
        return undefined;
      },
    });
    const realpathRun = realpathHarness.approveAndRun("call-revoked-during-realpath", "echo never");
    const realpathChild = await realpathHarness.spawned;
    realpathChild.handshake.end("R");
    await realpathHarness.until("realpath");
    expect(realpathHarness.realpathCalls).toEqual(["/proc/6262/cwd"]);
    realpathChild.emitExit(125, null);
    realpathGate.resolve(WORKSPACE_CWD);
    await expect(realpathRun).rejects.toThrow("Bash scope bootstrap exited");
    expect(realpathChild.stdinWrites).toEqual([]);
    expect(realpathHarness.timers.pending).toEqual([]);
  });

  it("surfaces cleanup_unknown finish failure after normal exit without hanging, preserves renew revocation errors, and reports external SIGKILL", async () => {
    // Case 1: normal exit 0 followed by 409 cleanup_unknown (descendant holds stdout -> no close).
    const cleanupHarness = await loadManagedBashHarness({
      childOptions: { pid: 7001 },
      resource: async (request) =>
        request.action === "finish"
          ? { status: 409, reason: "cleanup_unknown", epoch: EPOCH }
          : undefined,
    });
    const cleanupRun = cleanupHarness.approveAndRun("call-cleanup-fail", "echo partial");
    const cleanupChild = await cleanupHarness.spawned;
    cleanupChild.handshake.end("R");
    await cleanupHarness.until("timer");
    expect(cleanupChild.stdinWrites).toEqual(["go\n"]);
    cleanupChild.stdout.write(Buffer.from("partial\n"));
    cleanupChild.emitExit(0, null);
    await expect(cleanupRun).rejects.toThrow("Resource admission failed: cleanup_unknown");
    expect(() => cleanupChild.stdout.write(Buffer.from("late\n"))).not.toThrow();

    // Case 2: renew fails with 403 revocation and finish returns 409 stale_operation -> renew error wins.
    const renewHarness = await loadManagedBashHarness({
      childOptions: { pid: 7002 },
      resource: async (request) => {
        if (request.action === "renew") return { status: 403 };
        if (request.action === "finish") {
          return { status: 409, reason: "stale_operation", epoch: EPOCH };
        }
        return undefined;
      },
    });
    const renewRun = renewHarness.approveAndRun("call-renew-fail", "sleep 60");
    const renewChild = await renewHarness.spawned;
    renewChild.handshake.end("R");
    await renewHarness.until("timer");
    expect(renewHarness.timers.pending.map((timer) => timer.delayMs)).toEqual([5000]);
    renewHarness.timers.pending[0]!.trigger();
    await expect(renewRun).rejects.toThrow("Exodus refused the bash operation.");
    expect(renewChild.killSignals).toContain("SIGKILL");

    // Case 3: external SIGKILL during active run forwards exitSignal: "SIGKILL" to finish.
    const sigkillHarness = await loadManagedBashHarness({
      childOptions: { pid: 7003 },
      resource: async (request, _signal, child) => {
        if (request.action === "finish") {
          child!.emitClose(null, "SIGKILL");
          return { status: 200, reason: "confirmed_oom", epoch: EPOCH };
        }
        return undefined;
      },
    });
    const sigkillRun = sigkillHarness.approveAndRun("call-external-sigkill", "yes");
    const sigkillChild = await sigkillHarness.spawned;
    sigkillChild.handshake.end("R");
    await sigkillHarness.until("timer");
    sigkillChild.emitExit(null, "SIGKILL");
    const sigkillResult = await sigkillRun;
    expect(sigkillResult.isError).toBe(true);
    expect(sigkillResult.structuredContent).toMatchObject({ exit_code: 137 });
    expect(sigkillHarness.resourceCalls[3]!.request).toMatchObject({
      action: "finish",
      exitSignal: "SIGKILL",
    });
  });
});

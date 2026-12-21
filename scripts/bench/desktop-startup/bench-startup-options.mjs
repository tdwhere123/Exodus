import * as NodeOS from "node:os";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeURL from "node:url";
const os = NodeOS;
const path = NodePath;
const { parseArgs: parse } = NodeUtil;
const { pathToFileURL } = NodeURL;
export { pathToFileURL };
// oxlint-disable-next-line exodus/no-global-process-runtime -- Standalone recorder measures the real launched Node environment; simulated or injected platform would mislabel native results.
export const machine = Object.freeze({ platform: process.platform, arch: process.arch });
export function parseArgs() {
  const { values: o } = parse({
    options: {
      repo: { type: "string", default: "." },
      mode: { type: "string", default: "server" },
      runs: { type: "string", default: "2" },
      "server-entry": { type: "string" },
      executable: { type: "string" },
      "desktop-main": { type: "string" },
      selector: { type: "string" },
      "idle-seconds": { type: "string", default: "60" },
      "source-sha": { type: "string" },
      workload: { type: "string" },
      "native-workload": { type: "boolean", default: false },
      "timeout-ms": { type: "string", default: "45000" },
    },
  });
  const runs = Number(o.runs),
    idleSeconds = Number(o["idle-seconds"]),
    timeoutMs = Number(o["timeout-ms"]);
  if (
    !["server", "desktop"].includes(o.mode) ||
    !Number.isSafeInteger(runs) ||
    runs < 1 ||
    !Number.isSafeInteger(idleSeconds) ||
    idleSeconds < 1 ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 100
  )
    throw Error("Invalid mode, run count, idle period or timeout");
  return {
    repo: path.resolve(o.repo),
    sourceSha: o["source-sha"] ?? null,
    mode: o.mode,
    runs,
    idleSeconds,
    timeoutMs,
    serverEntry: o["server-entry"],
    desktopMain: o["desktop-main"],
    executable: o.executable,
    selector: o.selector,
    workload: o.workload,
    nativeWorkload: o["native-workload"],
  };
}

export function report(metric, args, samples) {
  return {
    schemaVersion: 1,
    metric,
    fixture: args.serverEntry
      ? "alternate server entry: calibration only, synthetic profile"
      : "isolated synthetic profile, no user accounts",
    scenario: args.mode,
    sourceSha: args.sourceSha ?? null,
    sourceVerification: args.sourceSha
      ? "claimed build source; verify against artifact build manifest before baselining"
      : "unknown, not authoritative",
    environment: {
      platform: machine.platform,
      release: os.release(),
      arch: machine.arch,
      node: process.version,
      logicalCpus: os.availableParallelism(),
      cpu: os.cpus()[0]?.model ?? null,
    },
    warmup: 0,
    repetitions: args.runs,
    samples,
    status: "measured",
    prerequisites: [],
  };
}

// Nothing from a third-party error (including its message, args, path or cause) is public.
const stages = new Set([
  "arguments",
  "executable",
  "playwright-import",
  "profile",
  "xvfb-authority",
  "electron-launch",
  "first-window",
  "actionable-ui",
  "renderer-readiness",
  "cleanup",
  "server-readiness",
  "workload-preflight",
  "renderer-verification",
  "idle-sample",
  "workload-spec",
  "host-identity",
  "main-histories",
  "b8-owner",
  "b8-shipped-pi",
  "b8-shipped-pi-placement",
  "b8-shipped-pi-version",
  "b8-shipped-pi-digest",
  "b8-session-issue",
  "b8-ticket",
  "b8-rpc-dependencies",
  "b8-local-endpoint",
  "b8-local-provider-file",
  "b8-rpc-connect",
  "b8-provider-update",
  "b8-provider-readiness",
  "b8-history-create",
  "b8-history-send",
  "b8-history-send-model-unavailable",
  "b8-history-commit",
  "b8-history-projection",
  "b8-history-replay",
  "b8-request-count",
  "b8-native-workload",
  "b8-endpoint-cleanup",
  "terminal-journey",
  "b8-terminal-history-receipts",
  "b8-terminal-visible-histories",
  "b8-terminal-first-route",
  "b8-terminal-first-keyboard",
  "b8-terminal-first-view",
  "b8-terminal-first-surface",
  "b8-terminal-first-live",
  "b8-terminal-second-route",
  "b8-terminal-second-keyboard",
  "b8-terminal-second-view",
  "b8-terminal-second-surface",
  "b8-terminal-second-live",
  "b8-terminal-identity",
  "b8-terminal-detach",
  "b8-terminal-metadata",
  "b8-terminal-ownership",
  "b8-terminal-refocus",
  "b8-terminal-exit-a-snapshot",
  "b8-terminal-exit-a-click",
  "b8-terminal-exit-a-frame",
  "b8-terminal-exit-a-kernel",
  "b8-terminal-exit-a-survivor",
  "b8-terminal-exit-a-view",
  "b8-terminal-exit-b-snapshot",
  "b8-terminal-exit-b-click",
  "b8-terminal-exit-b-frame",
  "b8-terminal-exit-b-kernel",
  "b8-terminal-exit-b-survivor",
  "b8-terminal-exit-b-view",
  "b8-terminal-return-idle",
  "workload-cleanup",
  "unknown",
]);
class ProbeFailure extends Error {
  constructor(stage, fixtureRequests) {
    super("Benchmark not verified");
    this.stage = stages.has(stage) ? stage : "unknown";
    if (Number.isSafeInteger(fixtureRequests) && fixtureRequests >= 0)
      this.fixtureRequests = fixtureRequests;
  }
}
const terminalOutcomes = new Set([
  "second_snapshot",
  "remove",
  "exited",
  "timeout",
  "stream_error",
  "stream_end",
]);
const smallCount = (value, cap = 8) =>
  Number.isSafeInteger(value) && value >= 0 && value <= cap ? value : null;
// Explicit schema projection. Never copy diagnostic objects, request IDs or exception strings.
export function noteTerminalExit(error, stream, rpc) {
  if (
    !(error instanceof ProbeFailure) ||
    !/^b8-terminal-exit-[ab]-(snapshot|click|frame)$/.test(error.stage)
  )
    return;
  error.terminalExit = {
    snapshot: stream.snapshot === true,
    click: stream.click === true,
    remainingMs: smallCount(stream.remainingMs, 8000),
    otherFrames: smallCount(stream.otherFrames ?? 0),
    outcome: terminalOutcomes.has(stream.outcome) ? stream.outcome : "unavailable",
    rpc: rpc
      ? {
          socketsObserved: smallCount(rpc.socketsObserved),
          socketClosed: rpc.socketClosed === true,
          matching: smallCount(rpc.matching),
          other: smallCount(rpc.other),
          success: smallCount(rpc.success),
          denied: smallCount(rpc.denied),
          rejected: smallCount(rpc.rejected),
        }
      : null,
  };
}
export function ownedWorkloadFailure(stage, fixtureRequests, error) {
  const failure = new ProbeFailure(
    error instanceof ProbeFailure ? error.stage : stage,
    fixtureRequests,
  );
  if (error instanceof ProbeFailure && error.terminalExit)
    failure.terminalExit = error.terminalExit;
  return failure;
}
// Dedicated, private supervisor-owned channel. Never send exception text to this FD.
// Recording entry, not just the catch, also covers drivers that terminate Node early.
function mark(kind, stage) {
  if (
    process.env.EXODUS_BENCH_STAGE_FD === "3" &&
    Number(process.env.EXODUS_BENCH_SUPERVISOR_PID) === process.ppid
  ) {
    NodeFS.writeSync(3, kind + ":" + (stages.has(stage) ? stage : "unknown") + "\n");
  }
}
export async function atStage(stage, operation) {
  mark("entered", typeof stage === "function" ? stage() : stage);
  try {
    return await operation();
  } catch (error) {
    // Prefer the precise inner stage to outer wrappers such as profile and host lifecycle.
    throw error instanceof ProbeFailure
      ? error
      : new ProbeFailure(typeof stage === "function" ? stage() : stage);
  }
}
export async function runProbe(metric, measure) {
  try {
    const args = await atStage("arguments", parseArgs);
    console.log(JSON.stringify(await measure(args), null, 2));
  } catch (error) {
    const failureStage = error instanceof ProbeFailure ? error.stage : "unknown";
    // A collector may discard stdout on nonzero exit. This one fixed marker is safe to keep.
    mark("failed", failureStage);
    console.error("desktop-bench:failed:" + failureStage);
    console.log(
      JSON.stringify({
        schemaVersion: 1,
        metric,
        status: "not_verified",
        failureStage,
        ...(error instanceof ProbeFailure && error.fixtureRequests !== undefined
          ? { fixtureRequests: error.fixtureRequests }
          : {}),
        ...(error instanceof ProbeFailure && error.terminalExit
          ? { terminalExit: error.terminalExit }
          : {}),
        samples: [],
      }),
    );
    process.exitCode = 1;
  }
}

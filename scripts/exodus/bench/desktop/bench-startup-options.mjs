import * as NodeOS from "node:os";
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

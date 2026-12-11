// Linux format-conversion, converter half. Run: node scripts/exodus/bench/web/bench-conversion.mjs [samples=5]
// The two requests enter the actual format converter; only bounded fixture storage is supplied.
import * as NodeChildProcess from "node:child_process";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeURL from "node:url";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodeDiagnosticsChannel from "node:diagnostics_channel";
import * as NodePath from "node:path";
import * as NodePerfHooks from "node:perf_hooks";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import {
  convertAuthorized,
  probeConverters,
} from "../../../../apps/server/src/content/conversion/FormatConversion.ts";

const warmup = 1;
const source = () => {
  if (process.env.EXODUS_BENCH_SOURCE_SHA && process.env.EXODUS_BENCH_SOURCE_VERIFY) {
    if (!/^[0-9a-f]{40}$/.test(process.env.EXODUS_BENCH_SOURCE_SHA))
      throw Error("Expected 40-hex verified source SHA");
    return {
      sourceSha: process.env.EXODUS_BENCH_SOURCE_SHA,
      verify: process.env.EXODUS_BENCH_SOURCE_VERIFY,
    };
  }
  const cwd = NodeURL.fileURLToPath(new URL("../../../../", import.meta.url));
  const git = (args) =>
    NodeChildProcess.execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  if (NodePath.resolve(git(["rev-parse", "--show-toplevel"])) !== NodePath.resolve(cwd))
    throw Error("Source checkout not identified");
  git([
    "diff",
    "--quiet",
    "HEAD",
    "--",
    "apps",
    "packages",
    "scripts/lib",
    "package.json",
    "pnpm-lock.yaml",
  ]);
  return {
    sourceSha: git(["rev-parse", "HEAD"]),
    verify:
      "tracked production inputs clean vs checkout HEAD; generated build identity must be recorded separately",
  };
};
function observations(rows, units) {
  return rows.flatMap((row, iteration) =>
    Object.entries(units).map(([name, unit]) => ({
      name,
      unit,
      value: row[name],
      iteration: iteration + 1,
    })),
  );
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (n) => Math.round(n * 100) / 100;
const quantile = (values, p) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];

const bytes = Buffer.alloc(44 + 48000 * 2 * 8);
bytes.write("RIFF", 0);
bytes.writeUInt32LE(bytes.length - 8, 4);
bytes.write("WAVEfmt ", 8);
bytes.writeUInt32LE(16, 16);
bytes.writeUInt16LE(1, 20);
bytes.writeUInt16LE(1, 22);
bytes.writeUInt32LE(48000, 24);
bytes.writeUInt32LE(96000, 28);
bytes.writeUInt16LE(2, 32);
bytes.writeUInt16LE(16, 34);
bytes.write("data", 36);
bytes.writeUInt32LE(bytes.length - 44, 40);
const markdown = Buffer.from(
  "# Section\n\nA paragraph of fixture text with a *word* and some CJK 汉字.\n\n".repeat(9000),
);
async function sample() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-bench-conversion-"));
  const observed = new Map();
  const observedAt = () => NodePerfHooks.performance.now();
  // Native Node instrumentation; observe only converter children spawned by this benchmark.
  const starts = NodeDiagnosticsChannel.channel("tracing:child_process.spawn:start");
  const onStart = ({ process: child, options }) => {
    const name = NodePath.basename(options.file).replace(/\.exe$/i, "");
    if (!["pandoc", "ffmpeg"].includes(name)) return;
    child.once("spawn", () => {
      const row = { name, pid: child.pid, at: observedAt() };
      observed.set(child, row);
      child.once("exit", () => {
        row.gone = observedAt();
      });
    });
  };
  starts.subscribe(onStart);
  const wait = async (fn, ms = 12000) => {
    const start = observedAt();
    while (!fn()) {
      if (observedAt() - start > ms) throw Error("Timed out waiting for observed converter state");
      await pause(2);
    }
  };
  const find = (name) => [...observed.values()].find((x) => x.name === name);
  const writes = new Map();
  let secondRead = false;
  const run = (src, target, from, to, body, read) =>
    convertAuthorized({
      claimedRoot: root,
      authorizedRoots: [root],
      homeDir: root,
      sourceRelativePath: src,
      outputRelativePath: target,
      from,
      to,
      inline: false,
      open: (_root, relative) =>
        Effect.sync(() => {
          if (_root !== root || ![src, target].includes(relative))
            throw Error("Unexpected workspace or path");
          return {
            read: (limit) =>
              Effect.sync(() => {
                if (relative !== src || body.byteLength > limit)
                  throw Error("Unexpected source/bound");
                read?.();
                return body;
              }),
            create: (data) =>
              Effect.sync(() => {
                if (relative !== target || writes.has(target))
                  throw Error("Unexpected destination");
                writes.set(target, Buffer.from(data));
              }),
          };
        }),
    }).pipe(Effect.provide(NodeServices.layer));
  let a, b;
  try {
    a = Effect.runFork(run("source.md", "first.docx", "markdown", "docx", markdown));
    await wait(() => find("pandoc"));
    b = Effect.runFork(
      run("source.wav", "next.flac", "wav", "flac", bytes, () => {
        secondRead = true;
      }),
    );
    await wait(() => secondRead);
    if (find("pandoc").gone !== undefined || find("ffmpeg"))
      throw Error("Did not observe a pending second request behind a live first converter");
    const cancelAt = observedAt();
    await Effect.runPromise(Fiber.interrupt(a));
    const interruptedAt = observedAt();
    const result = await Effect.runPromise(Fiber.join(b));
    await wait(() => find("pandoc")?.gone !== undefined && find("ffmpeg")?.gone !== undefined);
    if (
      writes.has("first.docx") ||
      result.engine !== "ffmpeg" ||
      writes.get("next.flac")?.toString("ascii", 0, 4) !== "fLaC"
    )
      throw Error("Unexpected cancellation/commit result");
    const first = find("pandoc"),
      next = find("ffmpeg");
    const orphans = [...observed].filter(
      ([child]) => child.exitCode === null && child.signalCode === null,
    ).length;
    if (first.gone > next.at)
      throw Error("Queued converter started before the first direct child exited");
    if (
      orphans !== 0 ||
      [...observed.values()].filter((x) => x.name === "pandoc").length !== 1 ||
      [...observed.values()].filter((x) => x.name === "ffmpeg").length !== 1
    )
      throw Error("Unexpected process count");
    return {
      interruptToDrainedMs: round(interruptedAt - cancelAt),
      interruptToObservedExitMs: round(first.gone - cancelAt),
      interruptToNextConverterMs: round(next.at - cancelAt),
      secondOutputBytes: writes.get("next.flac").length,
      remainingObservedConverters: orphans,
      observedOverlap: first.gone > next.at,
    };
  } finally {
    await Promise.all([a, b].filter(Boolean).map((f) => Effect.runPromise(Fiber.interrupt(f))));
    starts.unsubscribe(onStart);
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
}
async function main() {
  const count = Number(process.argv[2] ?? 5);
  if (!Number.isInteger(count) || count < 2 || count > 100) throw Error("Use 2–100 samples");

  const provenance = source();
  const tools = await Effect.runPromise(probeConverters().pipe(Effect.provide(NodeServices.layer)));
  for (const tool of ["pandoc", "ffmpeg"])
    if (!tools.tools.some((t) => t.tool === tool && t.available))
      throw Error(`Missing real converter: ${tool}`);
  await sample();
  const samples = [];
  for (let i = 0; i < count; i++) samples.push(await sample());
  const metrics = {};
  for (const k of [
    "interruptToDrainedMs",
    "interruptToObservedExitMs",
    "interruptToNextConverterMs",
  ])
    metrics[k] = {
      p50: quantile(
        samples.map((x) => x[k]),
        0.5,
      ),
      p95: quantile(
        samples.map((x) => x[k]),
        0.95,
      ),
    };
  console.log(
    JSON.stringify(
      {
        schemaVersion: 1,
        metric: "format-conversion",
        fixture: "bounded generated markdown + 8-second mono PCM",
        scenario:
          "cancel live pandoc while ffmpeg waits; wait for both observed process exits and FLAC commit",
        ...provenance,
        environment: {
          platform: HostProcess.Platform.defaultValue(),
          arch: HostProcess.Architecture.defaultValue(),
          node: process.version,
          converters: tools.tools.filter((t) => ["pandoc", "ffmpeg"].includes(t.tool)),
        },
        warmup,
        repetitions: count,
        status: "measured",
        prerequisites: [
          "installed pandoc and ffmpeg",
          "Node native child-process diagnostics channel",
        ],
        samples: observations(samples, {
          interruptToDrainedMs: "ms",
          interruptToObservedExitMs: "ms",
          interruptToNextConverterMs: "ms",
          secondOutputBytes: "bytes",
          remainingObservedConverters: "processes",
        }),
        coordinationPollMs: 2,
        metrics,
        sourceBytes: { markdown: markdown.length, wav: bytes.length },
      },
      null,
      2,
    ),
  );
}
main().catch((e) => {
  console.error(
    JSON.stringify({
      schemaVersion: 1,
      metric: "format-conversion",
      status: "NOT_VERIFIED",
      samples: [],
      error: String(e),
    }),
  );
  process.exitCode = 1;
});

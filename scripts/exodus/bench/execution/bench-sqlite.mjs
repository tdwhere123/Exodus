// sqlite-write-amplification: exactly one projectless Main send, three fixed SSE content chunks, one persisted terminal
// run. Pair a plain production schema with an instrumented synthetic twin, never a real profile.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeChildProcess from "node:child_process";
import * as NodeWorkerThreads from "node:worker_threads";
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
const root = NodePath.resolve(
  process.env.EXODUS_BENCH_ROOT ?? NodeURL.fileURLToPath(new URL("../../../../", import.meta.url)),
);
const hostProcess = await import(
  NodeURL.pathToFileURL(NodePath.join(root, "packages/shared/src/host/process/HostProcess.ts")).href
);
const mode = process.argv[2];
const source = Object.fromEntries(
  [
    "pins.json",
    "apps/server/src/conversation/main/MainService.ts",
    "apps/server/test/testkit/execution/executionRuntime.testkit.ts",
    "packages/shared/src/persistence/nodeSqliteClient.ts",
  ].map((f) => [
    f,
    NodeCrypto.createHash("sha256")
      .update(NodeFS.readFileSync(NodePath.join(root, f)))
      .digest("hex"),
  ]),
);
const runtime = {
  node: process.version,
  sqlite: process.versions.sqlite,
  platform: hostProcess.Platform.defaultValue(),
  arch: hostProcess.Architecture.defaultValue(),
};
if (!mode) {
  const outputs = [];
  for (const variant of ["control", "observe-triggers"]) {
    const d = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-b7-"));
    try {
      const home = NodePath.join(d, "home");
      NodeFS.mkdirSync(home);
      const child = NodeChildProcess.spawnSync(
        process.execPath,
        [
          "--require",
          NodeURL.fileURLToPath(new URL("./bench-sqlite-hook.cjs", import.meta.url)),
          NodeURL.fileURLToPath(import.meta.url),
          variant,
        ],
        {
          cwd: root,
          env: {
            ...(process.env.EXODUS_TEST_PI_EXECUTABLE
              ? { EXODUS_TEST_PI_EXECUTABLE: process.env.EXODUS_TEST_PI_EXECUTABLE }
              : {}),
            PATH: process.env.PATH,
            HOME: home,
            TMPDIR: d,
            EXODUS_BENCH_ROOT: root,
            NODE_DISABLE_COMPILE_CACHE: "1",
            OTEL_SDK_DISABLED: "true",
            CI: "true",
          },
          timeout: 90000,
          encoding: "utf8",
        },
      );
      if (child.status !== 0)
        throw Error(
          "sqlite-write-amplification " +
            variant +
            " failed: " +
            String(child.error ?? "") +
            " " +
            child.stderr.slice(-3100),
        );
      const lines = child.stdout
        .split("\n")
        .filter((line) => line.startsWith("SQLITE_WRITE_AMPLIFICATION_RESULT "));
      NodeAssert.strictEqual(lines.length, 1);
      outputs.push(JSON.parse(lines[0].slice("SQLITE_WRITE_AMPLIFICATION_RESULT ".length)));
    } finally {
      NodeFS.rmSync(d, { recursive: true, force: true });
    }
  }
  NodeAssert.deepStrictEqual(
    outputs[0].outcome,
    outputs[1].outcome,
    "observer changed visible outcome",
  );
  NodeAssert.deepStrictEqual(outputs[0].schema, outputs[1].schema, "paired schema mismatch");
  const harnessSha256 = Object.fromEntries(
    ["bench-sqlite.mjs", "bench-sqlite-hook.cjs"].map((name) => [
      name,
      NodeCrypto.createHash("sha256")
        .update(NodeFS.readFileSync(new URL(name, import.meta.url)))
        .digest("hex"),
    ]),
  );
  console.log(
    JSON.stringify({
      id: "sqlite-write-amplification",
      scope:
        "one projectless Main.send through durable terminal (not a network latency measurement)",
      measurements: outputs,
      harnessSha256,
      entrySourceSha256: source,
      runtime,
    }),
  );
} else {
  NodeAssert.ok(["control", "observe-triggers"].includes(mode));
  // No caller-supplied database/profile/child fixture. Direct invocation also creates a new,
  // private nested root and only removes that root on process exit.
  const dir = NodeFS.mkdtempSync(
    NodePath.join(NodeFS.realpathSync(NodeOS.tmpdir()), "exodus-b7-child-"),
  );
  const st = NodeFS.lstatSync(dir);
  process.on("exit", () => NodeFS.rmSync(dir, { recursive: true, force: true }));
  process.env.TMPDIR = dir;
  NodeFS.writeFileSync(NodePath.join(dir, "mode"), mode, { flag: "wx", mode: 0o600 });
  NodeWorkerThreads.setEnvironmentData("exodus:private-b7-fixture", {
    root: dir,
    dev: st.dev,
    ino: st.ino,
  });
  const require = NodeModule.createRequire(NodePath.join(root, "apps/server/package.json"));
  const mod = (id) => import(NodeURL.pathToFileURL(require.resolve(id)).href);
  const file = (name) =>
    import(NodeURL.pathToFileURL(NodePath.join(root, "apps/server", name)).href);
  const [Effect, Stream, Layer, Option, Sql, Bot, Main, Orchestrator, Worker, Pi, Runtime, Skills] =
    await Promise.all([
      mod("effect/Effect"),
      mod("effect/Stream"),
      mod("effect/Layer"),
      mod("effect/Option"),
      mod("effect/sql/SqlClient"),
      file("src/bot/identity/BotService.ts"),
      file("src/conversation/main/MainService.ts"),
      file("src/execution/engine/commands/router/Orchestrator.ts"),
      file("src/execution/engine/effects/EffectWorker.ts"),
      file("test/testkit/pi/piTestHarness.ts"),
      file("test/testkit/execution/executionRuntime.testkit.ts"),
      file("src/execution/binding/skillResolution.ts"),
    ]);
  await file("src/composition/startup/migrations/Migrations.ts");
  Pi.requirePinnedPiExecutable(NodeFS.existsSync);
  const stages = [];
  const phase = (v) => {
    NodeFS.writeFileSync(NodePath.join(dir, "next"), v);
    NodeFS.renameSync(NodePath.join(dir, "next"), NodePath.join(dir, "phase"));
    stages.push(v);
  };
  phase("setup");
  const parts = ["OK alpha ", "OK beta ", "OK omega."];
  const outcome = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const pi = yield* Pi.makePiTestHarness({
          replies: [
            {
              chunks: parts.map((text) => ({ text, delayMs: 80 })),
              beforeReply: async () => phase("stream"),
            },
          ],
        });
        const model = "local-contract/baseline";
        const live = yield* pi.instance.snapshot.getSnapshot;
        const provider = {
          ...live,
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated", type: "pi" },
          models: [{ slug: model, name: "Local fixture", isCustom: false, capabilities: null }],
        };
        const modelPort = Number(new URL(pi.endpoint.baseUrl).port);
        const end = NodeHttp.ServerResponse.prototype.end;
        // Observe the local fixture sending its end-of-stream frame, without timing sleeps or
        // inspecting a real provider. The final persistence phase ends at the committed run barrier.
        NodeHttp.ServerResponse.prototype.end = function (...args) {
          if (this.socket?.localPort === modelPort && String(args[0]).includes("[DONE]"))
            phase("settle");
          return end.apply(this, args);
        };
        try {
          return yield* Effect.gen(function* () {
            yield* Worker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
            const bots = yield* Bot.BotService,
              main = yield* Main.MainService,
              orchestrator = yield* Orchestrator.OrchestratorV2,
              sql = yield* Sql.SqlClient;
            const { bot } = yield* bots.createBot({
              name: "QA Fixture",
              identityColor: "sage",
              defaultModel: { instanceId: pi.instanceId, model, effort: "off" },
            });
            phase("arm");
            yield* sql.withTransaction(sql.unsafe("SELECT 1 AS b7_ready"));
            const recordPath = NodePath.join(dir, "records.ndjson");
            NodeAssert.ok(NodeFS.existsSync(recordPath), "SQLite writer probe not armed");
            const attestation = NodeFS.readFileSync(recordPath, "utf8").trim().split("\n");
            NodeAssert.strictEqual(attestation.length, 1, "expected exactly one setup attestation");
            NodeAssert.strictEqual(
              JSON.parse(attestation[0]).kind,
              "armed",
              "invalid setup attestation",
            );
            phase("send");
            const admission = yield* main.send({
              requestId: "b7-one-send",
              botId: bot.botId,
              text: "Reply with the three benchmark words.",
            });
            const { threadId, messageId } = admission.result;
            const done = yield* orchestrator
              .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "run.updated" })
              .pipe(
                Stream.filter(
                  ({ event }) =>
                    event.type === "run.updated" &&
                    event.payload.userMessageId === messageId &&
                    ["completed", "failed", "cancelled", "interrupted"].includes(
                      event.payload.status,
                    ),
                ),
                Stream.runHead,
                Effect.timeout("45 seconds"),
              );
            const terminal = Option.getOrThrow(done).event.payload;
            phase("off");
            NodeAssert.strictEqual(terminal.status, "completed");
            NodeAssert.deepStrictEqual(stages, ["setup", "arm", "send", "stream", "settle", "off"]);
            const messages = yield* sql.unsafe(
              "SELECT role, json_extract(payload_json,'$.text') AS text, streaming FROM orchestration_v2_projection_messages WHERE thread_id=? ORDER BY created_at,message_id",
              [threadId],
            );
            const assistant = messages
              .filter((x) => x.role === "assistant" && x.streaming === 0)
              .map((x) => x.text)
              .join("");
            NodeAssert.strictEqual(assistant, parts.join(""));
            NodeAssert.strictEqual(pi.endpoint.requests.length, 1);
            return {
              model,
              requests: 1,
              chunks: parts.length,
              projectless: admission.result.projectId === null,
              terminal: terminal.status,
              finalReply: assistant,
            };
          }).pipe(
            Effect.provide(
              Runtime.productionPiLayer(pi, { provider }).pipe(
                Layer.provide(Layer.succeed(Skills.ExecutionSkillCatalog, [])),
              ),
            ),
          );
        } finally {
          NodeHttp.ServerResponse.prototype.end = end;
        }
      }),
    ).pipe(Effect.provide(Pi.piTestServices)),
  );
  const records = NodeFS.readFileSync(NodePath.join(dir, "records.ndjson"), "utf8")
    .trim()
    .split("\n")
    .map((v) => JSON.parse(v));
  const armed = records.filter((r) => r.kind === "armed");
  NodeAssert.strictEqual(armed.length, 1);
  NodeAssert.strictEqual(armed[0].instrument, mode === "observe-triggers");
  const schema = { digest: armed[0].schemaDigest, triggers: armed[0].triggers };
  const rows = records.filter((r) => r.kind === "stmt");
  const phases = {};
  for (const phase of ["send", "stream", "settle"]) {
    const part = rows.filter((r) => r.stage === phase);
    phases[phase] = {
      begins: part.filter((r) => r.op === "BEGIN").length,
      commitStatements: part.filter((r) => r.op === "COMMIT" || r.op === "END").length,
      autocommitWriteStatements: part.filter(
        (r) => r.changes > 0 && !r.transactionBefore && !r.transactionAfter,
      ).length,
      sqliteRowChanges: part.reduce((a, r) => a + r.changes, 0),
      rollbackStatements: part.filter((r) => r.op === "ROLLBACK").length,
      projectionTriggerLogicalRows:
        mode === "control"
          ? null
          : Object.fromEntries(
              schema.triggers.map((k) => [
                k,
                part.reduce(
                  (s, r) =>
                    s + r.triggerRows.filter((x) => x[0] === k).reduce((a, x) => a + x[1], 0),
                  0,
                ),
              ]),
            ),
    };
  }
  const plans = records.filter((r) => r.kind === "plan");
  NodeAssert.ok(rows.some((r) => r.changes > 0) && plans.length > 0);
  console.log(
    "SQLITE_WRITE_AMPLIFICATION_RESULT " +
      JSON.stringify({
        mode,
        schema,
        outcome,
        phases,
        queryPlans: plans,
        note: "SQLite total_changes includes FTS shadow-table row changes, not physical disk writes. The instrumented twin counts logical rows for the attested trigger set. Do not sum the two. Savepoint releases are not commits.",
      }),
  );
}

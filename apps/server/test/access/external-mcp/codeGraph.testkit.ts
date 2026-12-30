// @effect-diagnostics nodeBuiltinImport:off -- test fixture spawns a real local Node stdio MCP server and verifies process/temp-dir cleanup.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeProcess from "node:process";
import {
  BindingId,
  BotId,
  ConversationId,
  ProjectId,
  RequestId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ExternalMcpChange } from "@exodus/contracts/protocol/mcp";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  CodeGraphManagedLaunchPort,
  type CodeGraphManagedLaunch,
  type PrepareCodeGraphLaunch,
} from "../../../src/access/external-mcp/codeGraph.ts";
import { makeExternalMcpRegistry } from "../../../src/access/external-mcp/registry.ts";
import {
  ManagedLaunchError,
  prepareManagedLaunch,
  type ManagedLaunch,
} from "../../../src/host/admission/managedLaunch.ts";
import type { PhysicalResourceAdmission } from "../../../src/host/admission/resourceAdmission.ts";
import {
  reserveHeavyOperation,
  ResourceReservationError,
} from "../../../src/host/admission/resourceReservation.ts";
import { makeLaunchBroker } from "../../host/admission/resourceAdmission.testkit.ts";
import { insertBot, insertConversation } from "../../access/session/Authorization.testkit.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const isManagedLaunchError = Schema.is(ManagedLaunchError);
const isResourceReservationError = Schema.is(ResourceReservationError);

export const botId = BotId.make("bot-codegraph");
export const projectId = ProjectId.make("project:codegraph");
export const bindingId = BindingId.make("binding:codegraph");
const conversationId = ConversationId.make("conv:codegraph");
const threadId = ThreadId.make("thread:codegraph");
export const runId = RunId.make("run:codegraph");
export const serverId = "codegraph";
export const tool = "codegraph_explore";
export const at = "2026-12-30T10:00:00.000Z";

export const botScope = {
  botId,
  runId,
  live: Effect.succeed(true),
} as const;

export const req = (
  version: number,
  change: ExternalMcpChange["change"],
  id = `${change.kind}-${version}`,
): ExternalMcpChange => ({
  requestId: RequestId.make(id),
  serverId,
  expectedVersion: version,
  change,
});

export const isProcessAlive = (pid: number): boolean => {
  try {
    NodeProcess.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") {
      return false;
    }
    throw error;
  }
};

interface FixtureLaunchRecord {
  readonly pid: number;
  readonly cwd: string;
  readonly argv: ReadonlyArray<string>;
  readonly home: string | undefined;
  readonly tmpdir: string | undefined;
  readonly telemetry: string | undefined;
  readonly noDaemon: string | undefined;
  readonly noUpdate: string | undefined;
}

interface FixtureControl {
  readonly version?: string;
  readonly toolDescription?: string;
  readonly mode?: "ok" | "hold" | "exitEarly";
}

export const makeCodeGraphFixture = Effect.fn("CodeGraphTest.makeFixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "exodus-codegraph-test-" }),
  );
  const project = path.join(base, "project");
  const outside = path.join(base, "outside");
  const binary = path.join(base, "fake-codegraph");
  const controlFile = path.join(base, "control.json");
  const launchesFile = path.join(base, "launches.jsonl");
  const callsFile = path.join(base, "calls.jsonl");
  const holdReadyFile = path.join(base, "hold-ready.json");

  yield* fs.makeDirectory(path.join(project, ".codegraph"), { recursive: true });
  yield* fs.makeDirectory(outside, { recursive: true });
  yield* fs.writeFileString(controlFile, "{}");
  yield* fs.writeFileString(
    binary,
    `#!${NodeProcess.execPath}
const fs = require("node:fs");
const readline = require("node:readline");
const controlFile = ${encodeJson(controlFile)};
const launchesFile = ${encodeJson(launchesFile)};
const callsFile = ${encodeJson(callsFile)};
const holdReadyFile = ${encodeJson(holdReadyFile)};

const cfg = JSON.parse(fs.readFileSync(controlFile, "utf8"));
fs.appendFileSync(launchesFile, JSON.stringify({
  pid: process.pid,
  cwd: process.cwd(),
  argv: process.argv.slice(2),
  home: process.env.HOME,
  tmpdir: process.env.TMPDIR,
  telemetry: process.env.CODEGRAPH_TELEMETRY,
  noDaemon: process.env.CODEGRAPH_NO_DAEMON,
  noUpdate: process.env.CODEGRAPH_NO_UPDATE_CHECK,
}) + "\\n");

if (cfg.mode === "exitEarly") {
  process.exit(1);
}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "codegraph", version: cfg.version ?? "1.6.4" },
      },
    });
    return;
  }
  if (req.method === "notifications/initialized") return;
  if (req.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        tools: [
          {
            name: "codegraph_explore",
            description: cfg.toolDescription ?? "Explore code graph",
            inputSchema: {
              type: "object",
              properties: {
                query: { type: "string" },
                projectPath: { type: "string" },
              },
              required: ["query"],
            },
          },
        ],
      },
    });
    return;
  }
  if (req.method === "tools/call") {
    fs.appendFileSync(callsFile, JSON.stringify({
      pid: process.pid,
      name: req.params.name,
      arguments: req.params.arguments,
    }) + "\\n");
    if (cfg.mode === "hold") {
      fs.writeFileSync(holdReadyFile + ".tmp", JSON.stringify({ pid: process.pid }));
      fs.renameSync(holdReadyFile + ".tmp", holdReadyFile);
      return;
    }
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        isError: false,
        content: [
          {
            type: "text",
            text: "matched:" + req.params.arguments.query + "@" + req.params.arguments.projectPath,
          },
          { type: "image", data: "ignored" },
        ],
      },
    });
  }
});
`,
    { mode: 0o700 },
  );

  const readJsonLines = <A>(file: string): ReadonlyArray<A> => {
    if (!NodeFS.existsSync(file)) return [];
    return NodeFS.readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as A);
  };

  const setControl = (next: FixtureControl) =>
    fs.writeFileString(controlFile, JSON.stringify(next));

  const awaitHoldReady = Effect.callback<{ readonly pid: number }, Error>((resume) => {
    const check = () => {
      void NodeFSP.readFile(holdReadyFile, "utf8").then(
        (raw) => resume(Effect.succeed(JSON.parse(raw) as { readonly pid: number })),
        () => undefined,
      );
    };
    const watcher = NodeFS.watch(base, check);
    watcher.on("error", (error) => resume(Effect.fail(error)));
    check();
    return Effect.sync(() => watcher.close());
  });

  const provideBinary = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(
      effect,
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({ EXODUS_CODEGRAPH_BINARY: binary }),
    );

  return {
    base,
    project,
    outside,
    binary,
    setControl,
    awaitHoldReady,
    provideBinary,
    launches: () => readJsonLines<FixtureLaunchRecord>(launchesFile),
    calls: () =>
      readJsonLines<{
        readonly pid: number;
        readonly name: string;
        readonly arguments: Record<string, unknown>;
      }>(callsFile),
  };
});

export const seedCodeGraphProject = Effect.fn("CodeGraphTest.seed")(function* (
  projectRoot: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* insertBot(botId);
  yield* insertConversation(conversationId, "main", botId, null);
  yield* sql`INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Graph Project', ${projectRoot}, '[]', ${at}, ${at})`;
  yield* sql`INSERT INTO exodus_execution_bindings (
      binding_id, bot_id, kind, conversation_id, thread_id, project_id, cwd, status, generation, version, created_at, updated_at
    ) VALUES (
      ${bindingId}, ${botId}, 'bot_main', ${conversationId}, ${threadId}, ${projectId}, ${projectRoot}, 'valid', 1, 1, ${at}, ${at}
    )`;
  yield* sql`INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json, run_id)
    VALUES (
      'snap:codegraph',
      ${encodeJson({
        snapshotId: "snap:codegraph",
        bindingId,
        bindingGeneration: 1,
        t3ThreadId: threadId,
      })},
      ${runId}
    )`;
});

const directTestLaunch: CodeGraphManagedLaunch = {
  command: (executable, args) => [executable, ...args],
  confirm: () => Effect.void,
  supervise: (work) => work,
};

export const makeDirectTestLaunchPort = (): PrepareCodeGraphLaunch => () =>
  Effect.succeed(directTestLaunch);

/** Runs the real reserve -> launch -> confirm -> renew -> finish lease machine around a direct stdio spawn. */
export const makeLeasedLaunchPort = (
  broker: PhysicalResourceAdmission["Service"],
  options?: {
    readonly onConfirm?: (pid: number | undefined) => Effect.Effect<void>;
    readonly isolatedExec?: unknown;
  },
): PrepareCodeGraphLaunch =>
  Effect.fn("CodeGraphTest.prepareLease")(function* (input: {
    readonly cwd: string;
    readonly runId: string;
  }) {
    const reservation = yield* reserveHeavyOperation(broker, input).pipe(
      Effect.mapError(() => "unavailable" as const),
    );
    const launched = yield* reservation.send("launch");
    if (launched.status !== 200) return yield* Effect.fail("unavailable" as const);
    const managed: CodeGraphManagedLaunch = {
      ...(options?.isolatedExec !== undefined ? { isolatedExec: options.isolatedExec } : {}),
      command: (executable, args) => [executable, ...args],
      confirm: Effect.fn("CodeGraphTest.confirm")(function* (expectedPid?: number) {
        if (options?.onConfirm) yield* options.onConfirm(expectedPid);
        const confirmed = yield* reservation.send("confirm", expectedPid);
        if (confirmed.status !== 200) return yield* Effect.fail("unavailable" as const);
      }),
      supervise: (work) =>
        reservation
          .supervise(work)
          .pipe(
            Effect.mapError((cause) =>
              isResourceReservationError(cause) ? ("unavailable" as const) : cause,
            ),
          ),
    };
    return managed;
  });

const adaptPreparedLaunch = (launch: ManagedLaunch): CodeGraphManagedLaunch => {
  const isolatedExec = "isolatedExec" in launch ? launch.isolatedExec : undefined;
  return {
    ...(isolatedExec !== undefined ? { isolatedExec } : {}),
    command: launch.command,
    confirm: (expectedPid) =>
      launch.confirm(expectedPid).pipe(Effect.mapError(() => "unavailable" as const)),
    supervise: (work) =>
      launch
        .supervise(work)
        .pipe(
          Effect.mapError((cause) =>
            isManagedLaunchError(cause) ? ("unavailable" as const) : cause,
          ),
        ),
  };
};

export const makePreparedLaunchPort =
  (
    broker: PhysicalResourceAdmission["Service"],
    fs: FileSystem.FileSystem,
    path: Path.Path,
  ): PrepareCodeGraphLaunch =>
  (input) =>
    prepareManagedLaunch(broker, fs, path, input).pipe(
      Effect.map(adaptPreparedLaunch),
      Effect.mapError(() => "unavailable" as const),
    );

export const makeCodeGraphHarness = Effect.fn("CodeGraphTest.makeHarness")(function* (options?: {
  readonly onConfirm?: (pid: number | undefined) => Effect.Effect<void>;
  readonly isolatedExec?: unknown;
  readonly finish?: PhysicalResourceAdmission["Service"]["handle"];
  readonly grant?: boolean;
}) {
  const fixture = yield* makeCodeGraphFixture();
  yield* seedCodeGraphProject(fixture.project);
  const { broker, requests } = yield* makeLaunchBroker({
    confirm: () => Effect.succeed({ status: 200, reason: "running" }),
    ...(options?.finish ? { finish: options.finish } : {}),
  });
  const launchPort = makeLeasedLaunchPort(broker, {
    ...(options?.onConfirm ? { onConfirm: options.onConfirm } : {}),
    ...(options?.isolatedExec !== undefined ? { isolatedExec: options.isolatedExec } : {}),
  });
  const registry = yield* makeExternalMcpRegistry().pipe(
    Effect.provideService(CodeGraphManagedLaunchPort, launchPort),
  );
  if (options?.grant !== false) {
    yield* fixture.provideBinary(
      Effect.gen(function* () {
        yield* registry.change(
          req(0, { kind: "configureCodeGraph", name: "CodeGraph", projectId }),
        );
        yield* registry.change(req(1, { kind: "check" }));
        yield* registry.change(req(2, { kind: "grant", botId, tools: [tool] }));
      }),
    );
  }
  return { fixture, broker, requests, registry };
});

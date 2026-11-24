// @effect-diagnostics globalFetchInEffect:off - exercise the actual MCP HTTP boundary.
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, RunId } from "@t3tools/contracts";
import {
  personaSelfWriteCeilingId,
  SourceId,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import {
  grantProject,
  insertSource,
  mainCaller,
  otherBotId,
  otherThreadId,
  privateSourceId,
  projectA,
  projectB,
  roomCaller,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  seedWorker,
  sourceId,
  workerCaller,
} from "../authorization/Authorization.testkit.ts";
import { PersonaDocuments } from "../persona/PersonaDocuments.ts";
import {
  initializeMcp,
  makeExecutionHttp,
  mcpRequest,
  seedExecutionRun,
} from "./executionHttpTestkit.ts";
import { layer as personaRuntimeLayer } from "./personaRuntime.testkit.ts";

const instanceId = ProviderInstanceId.make("local-pi");
const modelSelection = { instanceId, model: "local/fixture", effort: "high" } as const;
const writeTools = [
  personaSelfWriteCeilingId(UpdateSelfAgreementToolName),
  personaSelfWriteCeilingId(UpdateSelfHabitsToolName),
  "mcp__t3-code__tool_search",
] as const;
const toolkits = Layer.mergeAll(
  McpHttpServer.layerExodusToolkit,
  McpHttpServer.layerToolSearch,
).pipe(
  Layer.provide(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed({
          ...liveThreadShell(id),
          projectId: projectA,
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: modelSelection.model },
        }),
    }),
  ),
);

const parseRpc = (body: string) => {
  for (const line of body.split("\n")) {
    const data = line.startsWith("data:") ? line.slice(5).trim() : line.trim();
    if (data.startsWith("{")) return JSON.parse(data) as Record<string, unknown>;
  }
  return JSON.parse(body) as Record<string, unknown>;
};

const listedNames = (body: string) => {
  const result = parseRpc(body).result as { tools?: Array<{ name: string }> } | undefined;
  return (result?.tools ?? []).map((tool) => tool.name);
};

const structured = (body: string) => {
  const result = parseRpc(body).result as { structuredContent?: unknown } | undefined;
  return result?.structuredContent;
};

const invoke = (
  config: Parameters<typeof mcpRequest>[0],
  sessionId: string,
  name: string,
  args: object,
) =>
  mcpRequest(config, "tools/call", { name, arguments: args }, sessionId).pipe(
    Effect.flatMap((response) => Effect.promise(() => response.text())),
  );

const openPersonaHttp = Effect.fn("PersonaMcp.open")(function* (
  runId: RunId,
  caller?: typeof roomCaller,
) {
  const http = yield* makeExecutionHttp(toolkits);
  yield* seedExecutionRun({
    runId,
    ordinal: 1,
    cwd: "/workspace",
    modelSelection,
    allowedToolIds: writeTools,
    ...(caller === undefined ? {} : { caller }),
  });
  const issued =
    caller === undefined
      ? yield* http.issue(runId, instanceId)
      : yield* http.issue(runId, instanceId, caller);
  return { config: issued.config, session: yield* initializeMcp(issued.config) };
});

it.live("commits one concurrent habit write and returns conflict with latest to the other", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedRoomMember();
    yield* grantProject("grant-persona-habits");
    const documents = yield* PersonaDocuments;
    const http = yield* makeExecutionHttp(toolkits);
    const mainRun = RunId.make("persona-main");
    const roomRun = RunId.make("persona-room");
    yield* seedExecutionRun({
      runId: mainRun,
      ordinal: 1,
      cwd: "/workspace",
      modelSelection,
      allowedToolIds: writeTools,
    });
    yield* seedExecutionRun({
      runId: roomRun,
      ordinal: 1,
      cwd: "/workspace",
      modelSelection,
      allowedToolIds: writeTools,
      caller: roomCaller,
    });
    const { config: mainConfig } = yield* http.issue(mainRun, instanceId);
    const { config: roomConfig } = yield* http.issue(roomRun, instanceId, roomCaller);
    const mainSession = yield* initializeMcp(mainConfig);
    const roomSession = yield* initializeMcp(roomConfig);
    const listed = yield* mcpRequest(mainConfig, "tools/list", {}, mainSession);
    expect(listedNames(yield* Effect.promise(() => listed.text()))).toEqual(
      expect.arrayContaining([UpdateSelfAgreementToolName, UpdateSelfHabitsToolName]),
    );
    const [first, second] = yield* Effect.all(
      [
        invoke(mainConfig, mainSession, UpdateSelfHabitsToolName, {
          expectedRevision: null,
          change: "Keep answers short.",
        }),
        invoke(roomConfig, roomSession, UpdateSelfHabitsToolName, {
          expectedRevision: null,
          change: "Prefer tables.",
        }),
      ],
      { concurrency: "unbounded" },
    );
    const results = [structured(first), structured(second)] as Array<{
      kind: string;
      expectedRevision?: number | null;
      latest?: { content: string; revision: number };
      document?: { content: string };
    }>;
    expect(results.map((result) => result.kind).sort()).toEqual(["committed", "conflict"]);
    const conflict = results.find((result) => result.kind === "conflict")!;
    const committed = results.find((result) => result.kind === "committed")!;
    expect(conflict.latest?.content).toBe(committed.document?.content);
    const merged = structured(
      yield* invoke(roomConfig, roomSession, UpdateSelfHabitsToolName, {
        expectedRevision: conflict.latest?.revision,
        change: `${conflict.latest?.content}\nPrefer tables.`,
      }),
    ) as { kind: string; document?: { content: string } };
    expect(merged.kind).toBe("committed");
    expect(merged.document?.content).toContain("Prefer tables.");
    const current = yield* documents.readDocument({
      kind: "self_habits",
      botId: roomCaller.botId,
    });
    expect(current.content).toContain("Prefer tables.");
  }).pipe(Effect.provide(personaRuntimeLayer)),
);

it.live("rejects missing, unauthorized, and peer-bot source refs and accepts a human source", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOtherBot();
    yield* grantProject("grant-persona-source");
    yield* insertSource({
      sourceId,
      ownerKind: "project",
      ownerId: projectA,
      nativeKind: "project_file",
      scopeId: projectA,
      nativeId: "human.md",
    });
    yield* insertSource({
      sourceId: privateSourceId,
      ownerKind: "project",
      ownerId: projectB,
      nativeKind: "project_file",
      scopeId: projectB,
      nativeId: "secret.md",
    });
    const peer = SourceId.make("source:peer-bot");
    yield* insertSource({
      sourceId: peer,
      ownerKind: "project",
      ownerId: projectA,
      nativeKind: "thread_message",
      scopeId: otherThreadId,
      nativeId: "peer-msg",
      authorKind: "bot",
      authorBotId: otherBotId,
    });
    const { config, session } = yield* openPersonaHttp(RunId.make("persona-source"));
    const missing = yield* invoke(config, session, UpdateSelfAgreementToolName, {
      expectedRevision: null,
      change: "Always confirm.",
      sourceRef: "source:missing",
    });
    expect(missing).toContain("capability_denied");
    const unauthorized = yield* invoke(config, session, UpdateSelfAgreementToolName, {
      expectedRevision: null,
      change: "Always confirm.",
      sourceRef: privateSourceId,
    });
    expect(unauthorized).toContain("capability_denied");
    const restated = yield* invoke(config, session, UpdateSelfAgreementToolName, {
      expectedRevision: null,
      change: "Always confirm.",
      sourceRef: peer,
    });
    expect(restated).toContain("capability_denied");
    expect(restated).toContain("human user");
    const accepted = structured(
      yield* invoke(config, session, UpdateSelfAgreementToolName, {
        expectedRevision: null,
        change: "Always confirm.",
        sourceRef: sourceId,
      }),
    ) as { kind: string; document?: { content: string } };
    expect(accepted.kind).toBe("committed");
    expect(accepted.document?.content).toContain("Always confirm.");
  }).pipe(Effect.provide(personaRuntimeLayer)),
);

it.live("hides and refuses persona writes for workers even when the ceiling lists them", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedWorker();
    yield* grantProject("grant-persona-worker");
    const { config, session } = yield* openPersonaHttp(RunId.make("persona-worker"), workerCaller);
    const listed = yield* mcpRequest(config, "tools/list", {}, session);
    const names = listedNames(yield* Effect.promise(() => listed.text()));
    expect(names).not.toContain(UpdateSelfAgreementToolName);
    expect(names).not.toContain(UpdateSelfHabitsToolName);
    const search = yield* invoke(config, session, "tool_search", { query: "update_self" });
    expect(search).not.toContain(UpdateSelfAgreementToolName);
    expect(search).not.toContain(UpdateSelfHabitsToolName);
    const call = yield* invoke(config, session, UpdateSelfHabitsToolName, {
      expectedRevision: null,
      change: "Worker should not write.",
    });
    expect(call.toLowerCase()).toMatch(/not found|denied|error/);
  }).pipe(Effect.provide(personaRuntimeLayer)),
);

it.live("hides persona writes when the thread has no live Exodus caller", () =>
  Effect.gen(function* () {
    const http = yield* makeExecutionHttp(toolkits);
    const { config } = yield* http.issue(RunId.make("persona-native"), instanceId, mainCaller, {
      omitExecution: true,
    });
    const session = yield* initializeMcp(config);
    const listed = yield* mcpRequest(config, "tools/list", {}, session);
    const names = listedNames(yield* Effect.promise(() => listed.text()));
    expect(names).not.toContain(UpdateSelfAgreementToolName);
    expect(names).not.toContain(UpdateSelfHabitsToolName);
    const call = yield* invoke(config, session, UpdateSelfHabitsToolName, {
      expectedRevision: null,
      change: "Native threads must not write persona.",
    });
    expect(call.toLowerCase()).toMatch(/not found|denied|error/);
  }).pipe(Effect.provide(personaRuntimeLayer)),
);

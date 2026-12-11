// @effect-diagnostics globalFetchInEffect:off - exercise the actual MCP HTTP boundary.
import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  MessageId,
  ProviderInstanceId,
  RunId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { OrchestrationV2ConversationMessageJson } from "@exodus/contracts/execution";
import {
  CreateBotsToolName,
  personaSelfWriteCeilingId,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
} from "@exodus/contracts/bot";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { liveThreadShell } from "../../transport/mcp/access/McpToolAccess.testkit.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import * as ThreadManagement from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import {
  grantProject,
  revokeProject,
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
} from "../../access/session/Authorization.testkit.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import {
  initializeMcp,
  makeExecutionHttp,
  mcpRequest,
  seedExecutionRun,
} from "../access/executionHttpTestkit.ts";
import { layer as personaRuntimeLayer } from "./personaRuntime.testkit.ts";

const instanceId = ProviderInstanceId.make("local-pi");
const modelSelection = { instanceId, model: "local/fixture", effort: "high" } as const;
const writeTools = [
  personaSelfWriteCeilingId(UpdateSelfAgreementToolName),
  personaSelfWriteCeilingId(UpdateSelfHabitsToolName),
  "mcp__exodus__tool_search",
] as const;
const toolkits = Layer.mergeAll(
  McpHttpServer.layerExodusToolkit,
  McpHttpServer.layerToolSearch,
).pipe(
  Layer.provide(NodeCrypto.layer),
  Layer.provide(Layer.mock(BotService)({})),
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
    const names = listedNames(yield* Effect.promise(() => listed.text()));
    expect(names).not.toContain(CreateBotsToolName);
    expect(names).toEqual(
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

const persistHumanMessage = Effect.fn("PersonaMcp.persistHumanMessage")(function* (
  id: string,
  createdBy: "user" | "agent" = "user",
) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* DateTime.now;
  const timestamp = DateTime.formatIso(now);
  const encode = Schema.encodeEffect(Schema.fromJsonString(OrchestrationV2ConversationMessageJson));
  const message = yield* encode({
    id: MessageId.make(id),
    threadId: mainCaller.threadId,
    createdBy,
    creationSource: "web",
    role: "user",
    text: "Always confirm the intended recipient.",
    streaming: false,
    createdAt: now,
    updatedAt: now,
    attachments: [],
    runId: null,
    nodeId: null,
  });
  yield* sql`
    INSERT INTO orchestration_v2_projection_messages
      (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
    VALUES (${id}, ${mainCaller.threadId}, 'user', 0, ${timestamp}, ${timestamp}, ${message})
  `;
  const sourceRef = SourceId.make(`source:${id}`);
  yield* insertSource({
    sourceId: sourceRef,
    ownerKind: "project",
    ownerId: projectA,
    nativeKind: "thread_message",
    scopeId: mainCaller.threadId,
    nativeId: id,
  });
  return sourceRef;
});

const observeWriteTransaction = Effect.fn("PersonaMcp.observeWriteTransaction")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const policy = yield* SourceAuthorization.SourceAuthorization;
  const preflight = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  let holdPreflight = false;
  let observedSourceTransaction = false;
  const authorization = SourceAuthorization.SourceAuthorization.of({
    ...policy,
    readAuthorizedToolIds: Effect.fn("PersonaMcp.gateAuthorizedExecution")(function* (credential) {
      const toolIds = yield* policy.readAuthorizedToolIds(credential);
      if (holdPreflight && toolIds !== undefined) {
        holdPreflight = false;
        yield* Deferred.succeed(preflight, undefined);
        yield* Deferred.await(release);
      }
      return toolIds;
    }),
    authorizeSourceRead: Effect.fn("PersonaMcp.observeSourceTransaction")(
      function* (caller, source) {
        observedSourceTransaction =
          (yield* Effect.serviceOption(sql.transactionService))._tag === "Some";
        return yield* policy.authorizeSourceRead(caller, source);
      },
    ),
  });
  yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined));
  return {
    authorization,
    hold: () => {
      holdPreflight = true;
    },
    preflight: Deferred.await(preflight).pipe(Effect.timeout("5 seconds")),
    release: Deferred.succeed(release, undefined),
    sawSourceTransaction: () => observedSourceTransaction,
  };
});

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
    const observer = yield* observeWriteTransaction();
    const { config, session } = yield* openPersonaHttp(RunId.make("persona-source")).pipe(
      Effect.provideService(SourceAuthorization.SourceAuthorization, observer.authorization),
    );
    const messageSource = yield* persistHumanMessage("human-msg");
    const fakeHuman = yield* persistHumanMessage("agent-msg", "agent");
    const sql = yield* SqlClient.SqlClient;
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
    const file = yield* invoke(config, session, UpdateSelfAgreementToolName, {
      expectedRevision: null,
      change: "An authored file cannot authorize a change.",
      sourceRef: sourceId,
    });
    expect(file).toContain("capability_denied");
    const mismatchedAuthor = yield* invoke(config, session, UpdateSelfAgreementToolName, {
      expectedRevision: null,
      change: "Do not trust a mismatched author.",
      sourceRef: fakeHuman,
    });
    expect(mismatchedAuthor).toContain("capability_denied");
    const accepted = structured(
      yield* invoke(config, session, UpdateSelfAgreementToolName, {
        expectedRevision: null,
        change: "Always confirm.",
        sourceRef: messageSource,
      }),
    ) as { kind: string; document?: { content: string } };
    expect(accepted.kind).toBe("committed");
    expect(accepted.document?.content).toContain("Always confirm.");
    expect(observer.sawSourceTransaction()).toBe(true);
    observer.hold();
    const pending = yield* invoke(config, session, UpdateSelfAgreementToolName, {
      expectedRevision: 1,
      change: "Do not write after deletion.",
      sourceRef: messageSource,
    }).pipe(Effect.forkScoped);
    yield* observer.preflight.pipe(
      Effect.andThen(
        sql`UPDATE exodus_source_refs SET deleted_at = 'now' WHERE source_id = ${messageSource}`,
      ),
      Effect.ensuring(observer.release),
    );
    const deleted = yield* Fiber.join(pending);
    expect(deleted).toContain("capability_denied");
    yield* revokeProject("revoke-persona-write");
    const revoked = yield* mcpRequest(
      config,
      "tools/call",
      {
        name: UpdateSelfHabitsToolName,
        arguments: { expectedRevision: null, change: "Do not write after revocation." },
      },
      session,
    );
    expect(revoked.status).toBe(403);
    const documents = yield* PersonaDocuments;
    expect(
      yield* documents.readDocument({ kind: "self_agreement", botId: mainCaller.botId }),
    ).toMatchObject({ revision: 1, content: "Always confirm." });
    expect(
      yield* documents.readDocument({ kind: "self_habits", botId: mainCaller.botId }),
    ).toMatchObject({ revision: null });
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

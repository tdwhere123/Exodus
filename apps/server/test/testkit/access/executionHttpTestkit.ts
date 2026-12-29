import { SnapshotPersonaVersions } from "../../../src/execution/binding/executionSnapshots.ts";
// @effect-diagnostics globalFetchInEffect:off - these fixtures exercise actual HTTP transport.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import {
  EnvironmentId,
  type ProviderInstanceId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import {
  EXECUTION_BARRIER_PATH,
  EXECUTION_BOOTSTRAP_PATH,
  EXECUTION_CONTEXT_ACK_PATH,
  EXECUTION_CONTEXT_PATH,
  MCP_TOOL_EXPOSURE_HEADER,
  type McpProviderSessionConfig,
} from "@exodus/provider-core/server/mcpSession";
import { ExecutionSnapshot, type ExplicitPiModelSelection } from "@exodus/contracts/execution";
import { isPersonaBearingBindingKind } from "@exodus/contracts/bot";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../../../src/host/connection/endpoints/ServerEnvironment.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import * as McpSessionRegistry from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { mainCaller, projectA } from "../../access/session/Authorization.testkit.ts";
import * as ExecutionPermitHttp from "../../../src/transport/http/auth/ExecutionPermitHttp.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { EditorTranslation } from "../../../src/execution/context/editorDisclosure.ts";
import { CurrentFileSource } from "../../../src/workspace/files/observation/workspaceFilePreview.ts";
import {
  associateExecutionRun,
  freezeExecutionSnapshot,
  readExecutionSnapshot,
} from "../../../src/execution/binding/executionSnapshots.ts";

const now = "2026-11-20T00:00:00.000Z";
const decodeSnapshot = Schema.decodeEffect(
  ExecutionSnapshot.mapFields(({ personaVersionRefs: _refs, ...fields }) => fields),
);
const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const mcpRequest = Effect.fn("ExecutionMcpFixture.request")(function* (
  config: McpProviderSessionConfig,
  method: string,
  params: object,
  sessionId?: string,
  exposure?: "deferred",
  toolCallId?: string,
) {
  const body = yield* encodeRequest({ jsonrpc: "2.0", id: 1, method, params });
  return yield* Effect.promise(() =>
    fetch(config.endpoint, {
      method: "POST",
      headers: {
        authorization: config.authorizationHeader,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": "2025-06-18",
        ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
        ...(exposure === undefined ? {} : { [MCP_TOOL_EXPOSURE_HEADER]: exposure }),
        ...(toolCallId === undefined ? {} : { "t3-tool-call-id": toolCallId }),
      },
      body,
    }),
  );
});

export const initializeMcp = Effect.fn("ExecutionMcpFixture.initialize")(function* (
  config: McpProviderSessionConfig,
) {
  const response = yield* mcpRequest(config, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  yield* Effect.promise(() => response.text());
  const sessionId = response.headers.get("mcp-session-id");
  if (response.status !== 200 || sessionId === null) {
    return yield* Effect.die(
      `The execution MCP session failed initialization (${response.status})`,
    );
  }
  return sessionId;
});

export const seedExecutionRun = Effect.fn("ExecutionHttpFixture.seedRun")(function* (input: {
  readonly runId: RunId;
  readonly ordinal: number;
  readonly cwd: string;
  readonly modelSelection: ExplicitPiModelSelection;
  readonly allowedToolIds?: readonly string[];
  readonly allowedSkillIds?: readonly string[];
  readonly caller?: ExecutionCallerContext;
  readonly editorDisclosure?: ExecutionSnapshot["editorDisclosure"];
  readonly publicFeedRequest?: ExecutionSnapshot["publicFeedRequest"];
}) {
  const { runId, ordinal, cwd, modelSelection } = input;
  const caller = input.caller ?? mainCaller;
  const { threadId } = caller;
  const projectId = caller.projectId ?? projectA;
  const documents = yield* Effect.serviceOption(PersonaDocuments);
  if (isPersonaBearingBindingKind(caller.kind) && Option.isSome(documents)) {
    yield* documents.value.resolveVersionRefs(caller.botId);
  }
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT OR IGNORE INTO exodus_threads (thread_id, payload_json) VALUES (
      ${threadId}, json_object(
        'id', ${threadId},
        'projectId', ${projectId},
        'title', 'Fixture',
        'providerInstanceId', ${modelSelection.instanceId},
        'runtimeMode', 'full-access',
        'interactionMode', 'default',
        'createdAt', ${now},
        'updatedAt', ${now}
      )
    )
  `;
  yield* sql`
    INSERT INTO exodus_runs (
      run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, payload_json
    ) VALUES (${runId}, ${threadId}, ${ordinal}, 'pi', ${modelSelection.instanceId}, 'running', ${now},
      json_patch('{}',json_object('userMessageId',${input.publicFeedRequest?.messageId ?? null})))
  `;
  const snapshot = yield* decodeSnapshot({
    snapshotId: `snapshot:${runId}`,
    bindingId: caller.bindingId,
    bindingGeneration: caller.generation,
    conversationId: caller.conversationId,
    projectId: caller.projectId,
    t3ThreadId: threadId,
    workspaceIdentity: { cwd, cwdSource: "projectRoot", trackedRoots: [], extraRoots: [] },
    modelSelection,
    allowedToolIds: input.allowedToolIds ?? [],
    allowedSkillIds: input.allowedSkillIds ?? [],
    toolPolicyRevision: 1,
    ...(input.editorDisclosure === undefined ? {} : { editorDisclosure: input.editorDisclosure }),
    ...(input.publicFeedRequest && { publicFeedRequest: input.publicFeedRequest }),
    createdAt: now,
  });
  if (
    !(yield* Option.isSome(documents)
      ? freezeExecutionSnapshot(snapshot).pipe(
          Effect.provideService(SnapshotPersonaVersions, documents.value),
        )
      : freezeExecutionSnapshot(snapshot)) ||
    !(yield* associateExecutionRun({
      snapshotId: snapshot.snapshotId,
      threadId,
      runId,
    }))
  )
    return yield* Effect.die("The fixture Run could not bind its execution snapshot.");
  const frozen = yield* readExecutionSnapshot({ runId });
  return frozen ?? (yield* Effect.die("The fixture Run has no frozen execution snapshot."));
});

export const makeExecutionHttp = Effect.fn("ExecutionHttpFixture.start")(function* <A, E, R>(
  registrations: Layer.Layer<A, E, R>,
  options: {
    readonly failPermit?: boolean;
    readonly failContext?: boolean;
    readonly failAck?: boolean;
    readonly beforeContextFetch?: Effect.Effect<void>;
    readonly beforePermitDecision?: (
      assemblyIds: readonly string[] | undefined,
    ) => Effect.Effect<void>;
  } = {},
) {
  const authorization = yield* SourceAuthorization.SourceAuthorization;
  const documents = yield* Effect.serviceOption(PersonaDocuments);
  const currentFile = yield* Effect.serviceOption(CurrentFileSource);
  const editorTranslation = yield* Effect.serviceOption(EditorTranslation);
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const baseRegistry = McpSessionRegistry.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeCrypto.layer,
        ...(Option.isSome(sql) ? [Layer.succeed(SqlClient.SqlClient, sql.value)] : []),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("execution-http")),
        }),
      ),
    ),
  );
  const beforePermitDecision = options.beforePermitDecision;
  const registryLayer =
    beforePermitDecision === undefined
      ? baseRegistry
      : Layer.effect(
          McpSessionRegistry.McpSessionRegistry,
          Effect.map(
            McpSessionRegistry.McpSessionRegistry,
            (registry) =>
              ({
                ...registry,
                authorizeExecutionSend: (caller, ids, authorize) =>
                  beforePermitDecision(ids).pipe(
                    Effect.andThen(registry.authorizeExecutionSend!(caller, ids, authorize)),
                  ),
              }) satisfies McpSessionRegistry.McpSessionRegistryShape,
          ),
        ).pipe(Layer.provide(baseRegistry));
  const permits: number[] = [];
  const bootstraps: number[] = [];
  const denied = yield* Deferred.make<void>();
  const recordPermit = HttpRouter.middleware()((effect) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (request.url === EXECUTION_BOOTSTRAP_PATH && options.failPermit === true) {
        return HttpServerResponse.empty({ status: 503 });
      }
      if (request.url === EXECUTION_CONTEXT_ACK_PATH && options.failAck === true) {
        return HttpServerResponse.empty({ status: 503 });
      }
      if (request.url === EXECUTION_CONTEXT_PATH) {
        if (options.beforeContextFetch !== undefined) yield* options.beforeContextFetch;
        if (options.failContext === true) return HttpServerResponse.empty({ status: 503 });
      }
      return yield* effect;
    }).pipe(
      Effect.tap((response) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (request.url === EXECUTION_BOOTSTRAP_PATH) bootstraps.push(response.status);
          if (request.url !== EXECUTION_BARRIER_PATH) return;
          permits.push(response.status);
          if (response.status === 403) yield* Deferred.succeed(denied, undefined);
        }),
      ),
    ),
  ).layer;
  const context = yield* Layer.build(
    HttpRouter.serve(
      Layer.merge(
        McpHttpServer.layerMcpTransport(registrations),
        ExecutionPermitHttp.layer.pipe(Layer.provide(recordPermit)),
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(SourceAuthorization.SourceAuthorization, authorization),
            ServerSettings.layerTest(),
            ...(Option.isSome(documents) ? [Layer.succeed(PersonaDocuments, documents.value)] : []),
            ...(Option.isSome(currentFile)
              ? [Layer.succeed(CurrentFileSource, currentFile.value)]
              : []),
            ...(Option.isSome(editorTranslation)
              ? [Layer.succeed(EditorTranslation, editorTranslation.value)]
              : []),
            ...(Option.isSome(sql) ? [Layer.succeed(SqlClient.SqlClient, sql.value)] : []),
          ),
        ),
      ),
      { disableListenLog: true, disableLogger: true },
    ).pipe(Layer.provideMerge(registryLayer), Layer.provide(NodeHttpServer.layerTest)),
  );
  const registry = Context.get(context, McpSessionRegistry.McpSessionRegistry);
  return {
    registry,
    permits: permits as readonly number[],
    bootstraps: bootstraps as readonly number[],
    awaitDenial: Deferred.await(denied),
    issue: Effect.fn("ExecutionHttpFixture.issue")(function (
      runId: RunId,
      providerInstanceId: ProviderInstanceId,
      caller: ExecutionCallerContext = mainCaller,
      options: { readonly omitExecution?: boolean } = {},
    ) {
      return registry.issue({
        threadId: caller.threadId,
        providerInstanceId,
        ...(options.omitExecution === true
          ? {}
          : {
              execution: {
                runId,
                bindingId: caller.bindingId,
                bindingGeneration: caller.generation,
              },
            }),
      });
    }),
  };
});

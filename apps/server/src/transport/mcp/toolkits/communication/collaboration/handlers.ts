import { organizeDocuments } from "../../../../../work/document/documentOrganization.ts";
import { sharedMatters } from "../../../../../work/matter/sharedMatters.ts";
import { OrchestrationEventStore } from "../../../../../platform/sqlite/OrchestrationEventStore.ts";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import {
  CreateBotsToolName,
  ListBotModelsToolName,
  type BotModelListInput,
  PersonaDocumentTooLargeError,
  type BotBatchCreateItem,
} from "@exodus/contracts/bot";
import {
  RequestId as WorkRequestId,
  type RequestId,
  type Revision,
  type SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  HistoryContextToolName,
  HistoryReadToolName,
  HistorySearchToolName,
} from "@exodus/contracts/conversation";
import { StartWorkerCommandResult } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { CommandAdmission } from "../../../../../execution/binding/CommandAdmission.ts";
import { ExecutionPolicy } from "../../../../../execution/binding/executionStart.ts";
import { ProviderInstanceRegistry } from "../../../../../execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../../../execution/provider/registry/ProviderRegistry.ts";
import { ManagedProjectFolders } from "../../../../../workspace/project/store/ManagedProjectFolders.ts";
import { ProjectStoreV2 } from "../../../../../workspace/project/store/ProjectStore.ts";
import { SecretRequests } from "../../../../../access/secrets/SecretRequests.ts";
import * as ThreadManagementService from "../../../../../execution/threads/ThreadManagementService.ts";

import { makeCallerContext } from "../../../access/callerContext.ts";
import { makeRequestSecret } from "../../../access/requestSecret.ts";
import * as McpToolAccess from "../../../access/McpToolAccess.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import { publishRoomDiscussionReply } from "../../../../../conversation/room/admission/roomDiscussionReply.ts";
import { invokeRoomMemberInvitation } from "../../../../../conversation/room/admission/roomInvitation.ts";
import { readRoomInvitationRoster } from "../../../../../conversation/room/admission/roomInvitationTurn.ts";
import {
  OrganizeDocumentsToolName,
  MatterToolName,
  RoomInviteMemberToolName,
  RoomInviteRosterToolName,
  RoomReplyToInviterToolName,
} from "../../../../../access/tool-policy/toolCatalog.ts";
import { SourceAuthorization } from "../../../../../access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../../../../bot/identity/BotService.ts";
import * as PersonaDocuments from "../../../../../bot/persona/storage/PersonaDocuments.ts";
import { ExodusUiToolName } from "../../../../../content/rich/richContentService.ts";
import { invokeUiView } from "../../content/richViews/richViews.ts";
import {
  readToolExecutionCaller,
  requireHumanSourceRef,
  requirePersonaCaller,
  type ToolExecutionCredential,
} from "../../../../../source/reader/personaAccess.ts";
import { ExodusToolkit, RequestProjectAccessToolName, StartWorkerToolName } from "./tools.ts";
import { eventLookupHandlers } from "./eventLookup.ts";
import { readProjectGrantRequestWithPayloadInTx } from "../../../../../access/project-grants/projectGrantRequestStore.ts";
import { readGrant } from "../../../../../access/project-grants/ProjectGrants.ts";
import { requestBotProjectAccess } from "../../../../../conversation/segment/projectAccessRequest.ts";
import { BotHistoryService } from "../../../../../conversation/history/BotHistoryService.ts";
import type {
  BotHistoryError,
  BotHistoryPrincipal,
} from "../../../../../conversation/history/historyScope.ts";
import { WorkService } from "../../../../../work/item/workService.ts";
import { pinExternalMcpTask } from "../../../../../access/external-mcp/dispatch.ts";

const isMcpFailure = Schema.is(OrchestratorMcpFailure);
const decodeWorkerReceipt = Schema.decodeUnknownEffect(StartWorkerCommandResult);
const isTooLarge = Schema.is(PersonaDocumentTooLargeError);
const failWrite = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

const toWriteFailure = (error: unknown) => {
  if (isMcpFailure(error)) return Effect.fail(error);
  if (isTooLarge(error)) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "Persona document exceeds the maximum size.",
      }),
    );
  }
  return Effect.fail(failWrite("Persona self-write failed."));
};

const writeAgreement = Effect.fn("ExodusMcp.updateSelfAgreement")(function* (input: {
  readonly expectedRevision: Revision | null;
  readonly change: string;
  readonly sourceRef: SourceId;
}) {
  const caller = yield* requirePersonaCaller();
  yield* requireHumanSourceRef(caller, input.sourceRef);
  const documents = yield* PersonaDocuments.PersonaDocuments;
  return yield* documents.updateSelfAgreement({
    botId: caller.botId,
    expectedRevision: input.expectedRevision,
    change: input.change,
    sourceRef: input.sourceRef,
  });
});

const writeHabits = Effect.fn("ExodusMcp.updateSelfHabits")(function* (input: {
  readonly expectedRevision: Revision | null;
  readonly change: string;
}) {
  const caller = yield* requirePersonaCaller();
  const documents = yield* PersonaDocuments.PersonaDocuments;
  return yield* documents.updateSelfHabits({
    botId: caller.botId,
    expectedRevision: input.expectedRevision,
    change: input.change,
  });
});

const inPersonaTransaction = Effect.fn("ExodusMcp.validateAndWritePersona")(function* <A, E, R>(
  kind: "self_agreement" | "self_habits",
  change: string,
  write: Effect.Effect<A, E, R>,
  sourceRef?: SourceId,
) {
  const sql = yield* SqlClient.SqlClient;
  const caller = yield* requirePersonaCaller();
  if (sourceRef !== undefined) yield* requireHumanSourceRef(caller, sourceRef);
  const documents = yield* PersonaDocuments.PersonaDocuments;
  return yield* documents.withStagedBlobs(
    [{ selector: { kind, botId: caller.botId }, content: change }],
    sql.withTransaction(write),
  );
});

const batchDenied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message:
    "Creating Bots requires an authorized Main Bot binding and a readable human user message sourceRef.",
});

const requireExecutionCredential = Effect.fn("ExodusMcp.requireExecutionCredential")(function* (
  toolName: string,
  denied: OrchestratorMcpFailure,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, toolName);
  if (thread.execution === undefined) return yield* denied;
  return {
    threadId: thread.threadId,
    providerInstanceId: thread.providerInstanceId,
    execution: thread.execution,
  } satisfies ToolExecutionCredential;
});

const createBots = Effect.fn("ExodusMcp.createBots")(function* (input: {
  readonly batchRequestId: RequestId;
  readonly sourceRef: SourceId;
  readonly items: ReadonlyArray<BotBatchCreateItem>;
  readonly retryFailedOnly?: boolean;
}) {
  const credential = yield* requireExecutionCredential(CreateBotsToolName, batchDenied);
  const bots = yield* BotService;
  return yield* bots.batchCreateBots({ ...input, credential });
});

const modelCatalogDenied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "Listing Bot models requires a live authorized Main Bot Run.",
});

const listBotModels = Effect.fn("ExodusMcp.listBotModels")(function* (input: BotModelListInput) {
  const credential = yield* requireExecutionCredential(ListBotModelsToolName, modelCatalogDenied);
  const bots = yield* BotService;
  return yield* bots.listBotModels(input, credential);
});

const historyDenied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "History inspection requires a live authorized Bot Run.",
});

const mapHistoryFailure = (error: BotHistoryError | OrchestratorMcpFailure) => {
  if (isMcpFailure(error)) return error;
  switch (error._tag) {
    case "capability_denied":
      return new OrchestratorMcpFailure({ code: "capability_denied", message: error.reason });
    case "invalid_request":
      return new OrchestratorMcpFailure({ code: "invalid_request", message: error.reason });
    default:
      return failWrite("History inspection failed.");
  }
};

const runHistoryTool = Effect.fn("ExodusMcp.runHistoryTool")(function* <A>(
  toolName: string,
  invoke: (
    service: BotHistoryService["Service"],
    principal: BotHistoryPrincipal,
  ) => Effect.Effect<A, BotHistoryError>,
) {
  const credential = yield* requireExecutionCredential(toolName, historyDenied);
  const service = yield* Effect.serviceOption(BotHistoryService);
  if (Option.isNone(service)) return yield* failWrite("History inspection is unavailable.");
  return yield* invoke(service.value, { kind: "credential", credential }).pipe(
    Effect.mapError(mapHistoryFailure),
  );
});

const inviteDenied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message:
    "Room delivery requires an active Room Run and an eligible recipient. Only the Coordinator can invite; only a member granted a reply can address the inviter.",
});

const requireRoomCredential = Effect.fn("RoomInvitation.requireCredential")(function* (
  toolName:
    | typeof RoomInviteMemberToolName
    | typeof RoomInviteRosterToolName
    | typeof RoomReplyToInviterToolName,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (
    scope.client !== undefined ||
    scope.thread?.subagent === true ||
    scope.executionKind !== "room_member"
  ) {
    return yield* inviteDenied;
  }
  return yield* requireExecutionCredential(toolName, inviteDenied);
});

const withRoomWriteCapabilities = Effect.fn("RoomMcp.withWriteCapabilities")(function* <A, E, R>(
  call: Effect.Effect<A, E, R>,
) {
  const [admission, projects, folders, providers, instances, policy, fs] = yield* Effect.all([
    Effect.serviceOption(CommandAdmission),
    Effect.serviceOption(ProjectStoreV2),
    Effect.serviceOption(ManagedProjectFolders),
    Effect.serviceOption(ProviderRegistry),
    Effect.serviceOption(ProviderInstanceRegistry),
    Effect.serviceOption(ExecutionPolicy),
    Effect.serviceOption(FileSystem.FileSystem),
  ]);
  if (
    Option.isNone(admission) ||
    Option.isNone(projects) ||
    Option.isNone(folders) ||
    Option.isNone(providers) ||
    Option.isNone(instances) ||
    Option.isNone(policy) ||
    Option.isNone(fs)
  )
    return yield* failWrite("Room write capability is unavailable.");
  return yield* call.pipe(
    Effect.provideService(CommandAdmission, admission.value),
    Effect.provideService(ProjectStoreV2, projects.value),
    Effect.provideService(ManagedProjectFolders, folders.value),
    Effect.provideService(ProviderRegistry, providers.value),
    Effect.provideService(ProviderInstanceRegistry, instances.value),
    Effect.provideService(ExecutionPolicy, policy.value),
    Effect.provideService(FileSystem.FileSystem, fs.value),
  );
});

const withProjectAccessCapabilities = Effect.fn("ProjectAccessMcp.withCapabilities")(function* <
  A,
  E,
  R,
>(call: Effect.Effect<A, E, R>) {
  const [admission, fs, path] = yield* Effect.all([
    Effect.serviceOption(CommandAdmission),

    Effect.serviceOption(FileSystem.FileSystem),
    Effect.serviceOption(Path.Path),
  ]);
  if (Option.isNone(admission) || Option.isNone(fs) || Option.isNone(path)) {
    return yield* failWrite("Folder access requests are unavailable on this host.");
  }
  return yield* call.pipe(
    Effect.provideService(CommandAdmission, admission.value),

    Effect.provideService(FileSystem.FileSystem, fs.value),
    Effect.provideService(Path.Path, path.value),
  );
});

export const layer = McpToolAccess.toLayer(ExodusToolkit, {
  ...eventLookupHandlers,
  [RoomInviteRosterToolName]: McpToolAccess.readsAsCaller(({ limit }) =>
    Effect.gen(function* () {
      const credential = yield* requireRoomCredential(RoomInviteRosterToolName);
      return yield* readRoomInvitationRoster(credential, limit).pipe(
        Effect.mapError((error) =>
          error._tag === "permission_denied"
            ? inviteDenied
            : failWrite("Room recipient roster is unavailable."),
        ),
      );
    }),
  ),
  [RoomInviteMemberToolName]: McpToolAccess.actsAsCaller(
    ({ recipientBotId, question, allowReply }) =>
      Effect.gen(function* () {
        const credential = yield* requireRoomCredential(RoomInviteMemberToolName);
        return yield* withRoomWriteCapabilities(
          invokeRoomMemberInvitation(credential, recipientBotId, question, allowReply),
        ).pipe(
          Effect.mapError((error) => {
            if (isMcpFailure(error)) return error;
            if (error._tag === "permission_denied" || error._tag === "target_invalidated")
              return inviteDenied;
            if (error._tag === "request_conflict") {
              return new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "This human Room message already has a member invitation.",
              });
            }
            if (error._tag === "configuration_unavailable")
              return failWrite("The Room member is not available to respond.");
            return failWrite("Room member invitation failed.");
          }),
        );
      }),
  ),
  [RoomReplyToInviterToolName]: McpToolAccess.actsAsCaller(({ publicMessage }) =>
    Effect.gen(function* () {
      const credential = yield* requireRoomCredential(RoomReplyToInviterToolName);
      return yield* withRoomWriteCapabilities(
        publishRoomDiscussionReply(credential, publicMessage),
      ).pipe(
        Effect.mapError((error) =>
          isMcpFailure(error)
            ? error
            : error._tag === "permission_denied" || error._tag === "target_invalidated"
              ? inviteDenied
              : failWrite("The Room reply is unavailable or has already been sent."),
        ),
      );
    }),
  ),
  [HistorySearchToolName]: McpToolAccess.actsAsCaller((input) =>
    runHistoryTool(HistorySearchToolName, (service, principal) => service.search(principal, input)),
  ),
  [HistoryReadToolName]: McpToolAccess.actsAsCaller((input) =>
    runHistoryTool(HistoryReadToolName, (service, principal) => service.read(principal, input)),
  ),
  [HistoryContextToolName]: McpToolAccess.actsAsCaller((input) =>
    runHistoryTool(HistoryContextToolName, (service, principal) =>
      service.context(principal, input),
    ),
  ),
  [MatterToolName]: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const denied = new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Use a current Main share with no conflicting pending suggestion.",
      });
      const credential = yield* requireExecutionCredential(MatterToolName, denied);
      const auth = yield* SourceAuthorization;
      const sql = yield* SqlClient.SqlClient;
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const caller = yield* readToolExecutionCaller(auth, credential, MatterToolName);
            if (caller?.kind !== "bot_main") return yield* denied;
            const result = yield* sharedMatters(caller.botId, input);
            if (!result) return yield* denied;
            return result;
          }),
        )
        .pipe(
          Effect.tap(() =>
            input.progress !== null || input.next !== null
              ? Effect.flatMap(OrchestrationEventStore, (events) => events.notifyExodusCommitted)
              : Effect.void,
          ),
          Effect.mapError((error) =>
            isMcpFailure(error) ? error : failWrite("Shared matter unavailable."),
          ),
        );
    }),
  ),
  [OrganizeDocumentsToolName]: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const denied = new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Only your own managed daily documents can be organized.",
      });
      const credential = yield* requireExecutionCredential(OrganizeDocumentsToolName, denied);
      const auth = yield* SourceAuthorization;
      const sql = yield* SqlClient.SqlClient;
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const caller = yield* readToolExecutionCaller(
              auth,
              credential,
              OrganizeDocumentsToolName,
            );
            if (!caller || caller.kind === "ephemeral_worker") return yield* denied;
            const result = yield* organizeDocuments(caller.botId, input);
            if (!result) return yield* denied;
            return result;
          }),
        )
        .pipe(
          Effect.mapError((error) =>
            isMcpFailure(error) ? error : failWrite("Could not organize documents."),
          ),
        );
    }),
  ),
  [RequestProjectAccessToolName]: McpToolAccess.actsAsCaller(({ path, access, reason }) =>
    Effect.gen(function* () {
      const unauthorized = new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Folder access requests require a live authorized Bot Run.",
      });
      const credential = yield* requireExecutionCredential(
        RequestProjectAccessToolName,
        unauthorized,
      );
      const auth = yield* SourceAuthorization;
      const caller = yield* readToolExecutionCaller(
        auth,
        credential,
        RequestProjectAccessToolName,
      ).pipe(Effect.mapError(() => unauthorized));
      if (caller === undefined || (caller.kind !== "bot_main" && caller.kind !== "room_member")) {
        return yield* unauthorized;
      }
      const result = yield* withProjectAccessCapabilities(
        requestBotProjectAccess({
          caller,
          operation: {
            id: "folder:" + credential.execution.runId,
            runId: credential.execution.runId,
            bindingId: caller.bindingId,
            tool: RequestProjectAccessToolName,
            path,
            projectOnly: "project",
          },
          path,
          access: access ?? "read",
          reason,
        }),
      ).pipe(
        Effect.mapError((error) =>
          isMcpFailure(error)
            ? error
            : new OrchestratorMcpFailure({
                code:
                  error.code === "permission_denied"
                    ? "capability_denied"
                    : error.code === "invalid_request"
                      ? "invalid_request"
                      : "orchestration_error",
                message: error.message,
              }),
        ),
      );
      if (result.status !== "pending_approval" || !result.requestId) return result;
      // Keep the MCP invocation open. A decision is a tool result, never a Main send.
      for (;;) {
        yield* Effect.sleep("600 millis");
        const live = yield* readToolExecutionCaller(
          auth,
          credential,
          RequestProjectAccessToolName,
        ).pipe(Effect.mapError(() => unauthorized));
        if (live?.bindingId !== caller.bindingId) return yield* unauthorized;
        const stored = yield* readProjectGrantRequestWithPayloadInTx(result.requestId).pipe(
          Effect.mapError(() => unauthorized),
        );
        if (stored?.request.status === "pending") continue;
        if (stored?.request.status !== "approved" || !stored.request.projectId)
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "The folder access request was declined or cancelled.",
          });
        const grant = yield* readGrant(caller.botId, stored.request.projectId).pipe(
          Effect.mapError(() => unauthorized),
        );
        if (grant?.status !== "active") return yield* unauthorized;
        return {
          ...result,
          status: "already_accessible" as const,
          projectId: stored.request.projectId,
          requestedAccess: grant.access ?? "read",
          alreadyRegistered: true,
          message:
            "Approved " +
            (grant.access ?? "read") +
            " access. Use the absolute path without changing the conversation.",
        };
      }
    }),
  ),
  [StartWorkerToolName]: McpToolAccess.actsAsCaller(({ requestId, externalMcp, ...input }) =>
    Effect.gen(function* () {
      const unauthorized = new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Worker admission requires a live authorized Bot Run.",
      });
      const credential = yield* requireExecutionCredential(StartWorkerToolName, unauthorized);
      const { execution } = credential;
      const auth = yield* SourceAuthorization;
      const caller = yield* readToolExecutionCaller(auth, credential, StartWorkerToolName).pipe(
        Effect.mapError(() => unauthorized),
      );
      if (caller === undefined || caller.kind === "ephemeral_worker") return yield* unauthorized;
      const task = externalMcp
        ? yield* pinExternalMcpTask(externalMcp).pipe(
            Effect.mapError(
              () =>
                new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "Expected externalMcp.argumentsJson to be a JSON object.",
                }),
            ),
          )
        : undefined;
      const workers = yield* Effect.serviceOption(WorkService);
      if (Option.isNone(workers)) return yield* failWrite("Worker admission is unavailable.");
      const receipt = yield* workers.value
        .startWorker(
          {
            requestId: WorkRequestId.make(`worker:${caller.bindingId}:${requestId}`),
            payload: {
              ...input,
              ...(task ? { externalMcp: task } : {}),
              responsibleBotId: caller.botId,
              parentRunId: execution.runId,
              origin: {
                bindingId: caller.bindingId,
                conversationId: caller.conversationId,
                initiator: { kind: "bot", botId: caller.botId },
                audience: { kind: "bot_private", botId: caller.botId },
                messageId: null,
              },
            },
          },
          { kind: "bot", caller, runId: execution.runId },
        )
        .pipe(Effect.mapError(() => failWrite("Worker admission failed.")));
      if (receipt.outcome.kind === "error")
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Worker admission rejected (${receipt.outcome.error._tag}).`,
        });
      return yield* decodeWorkerReceipt(receipt.outcome.value).pipe(
        Effect.mapError(() => failWrite("Worker admission returned an invalid receipt.")),
      );
    }),
  ),
  [ExodusUiToolName]: McpToolAccess.actsAsCaller(invokeUiView),
  [CreateBotsToolName]: McpToolAccess.actsAsCaller((input) =>
    createBots(input).pipe(
      Effect.mapError((error) => {
        if (isMcpFailure(error)) return error;
        switch (error._tag) {
          case "permission_denied":
            return batchDenied;
          case "request_conflict":
            return new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "The batchRequestId conflicts with a previous batch or item.",
            });
          default:
            return failWrite("Bot batch creation failed.");
        }
      }),
    ),
  ),
  [ListBotModelsToolName]: McpToolAccess.actsAsCaller((input) =>
    listBotModels(input).pipe(
      Effect.mapError((error) => {
        if (isMcpFailure(error)) return error;
        if (error._tag === "permission_denied") return modelCatalogDenied;
        return failWrite("Bot models could not be listed.");
      }),
    ),
  ),
  update_self_agreement: McpToolAccess.actsAsCaller((input) =>
    inPersonaTransaction(
      "self_agreement",
      input.change,
      writeAgreement(input),
      input.sourceRef,
    ).pipe(Effect.catch(toWriteFailure)),
  ),
  update_self_habits: McpToolAccess.actsAsCaller((input) =>
    inPersonaTransaction("self_habits", input.change, writeHabits(input)).pipe(
      Effect.catch(toWriteFailure),
    ),
  ),
  request_secret: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const random = yield* SecureRandom.SecureRandom;
      const secretRequests = yield* Effect.serviceOption(SecretRequests);
      if (Option.isNone(secretRequests)) {
        return yield* failWrite("Secret requests are unavailable.");
      }
      const invoke = makeRequestSecret({
        threadManagement,
        callerContext: makeCallerContext(threadManagement),
        secretRequests: secretRequests.value,
        requestKey: (clientRequestId) =>
          clientRequestId !== undefined ? Effect.succeed(clientRequestId) : random.uuidV4(),
      });
      return yield* invoke(scope, input);
    }),
  ),
});

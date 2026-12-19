import { WorkerTaskQuery } from "../../../work/item/workerTaskQuery.ts";
import type { ServerProvider, ServerProviderModel } from "@exodus/contracts/host";
import type { NodeId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpDelegateTaskResult,
  type OrchestratorMcpThreadInterruptInput,
  type OrchestratorMcpThreadInterruptResult,
  type OrchestratorMcpThreadListInput,
  type OrchestratorMcpThreadListResult,
  type OrchestratorMcpThreadReadInput,
  type OrchestratorMcpThreadReadResult,
  type OrchestratorMcpThreadSendInput,
  type OrchestratorMcpThreadSendResult,
  type OrchestratorMcpThreadWaitInput,
  type OrchestratorMcpThreadWaitResult,
} from "@exodus/contracts/protocol/mcp";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ProjectionStoreV2 } from "../../../execution/engine/projection/ProjectionStore.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import {
  advertisedModel,
  withWorkspaceModels,
} from "../../../execution/provider/catalog/providerCatalog.ts";
import * as RemoteDelegation from "../../../host/connection/peer/RemoteDelegation.ts";
import type { McpInvocationScope } from "../../../protocol/command/McpInvocationContext.ts";
import * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import { makeCallerContext } from "../access/callerContext.ts";
import { errorMessage, failure } from "../access/threadAccess.ts";
import { makeThreadControl } from "./threadControl.ts";
import { makeThreadRead } from "./threadRead.ts";
import { makeWorkerTaskStatus } from "./workerTaskStatus.ts";

export { isThreadManagementError, threadManagementFailure } from "../access/threadAccess.ts";
export { withWorkspaceModels };

const LISTED_MODEL_LIMIT = 8;
const withV = (version: string) => (version.startsWith("v") ? version : `v${version}`);

function advertisedModelsHint(models: ReadonlyArray<ServerProviderModel>, requested: string) {
  const lastSegment = (slug: string) => slug.slice(slug.lastIndexOf("/") + 1).toLowerCase();
  const wanted = lastSegment(requested);
  const close = models.filter((model) => lastSegment(model.slug) === wanted);
  if (close.length > 0) {
    return `Did you mean ${close
      .slice(0, LISTED_MODEL_LIMIT)
      .map((model) => model.slug)
      .join(", ")}?`;
  }
  const listed = models
    .toSorted((a, b) => Number(a.isLegacy ?? false) - Number(b.isLegacy ?? false))
    .slice(0, LISTED_MODEL_LIMIT);
  const omitted = models.length - listed.length;
  return `Advertised models: ${listed.map((model) => model.slug).join(", ")}${
    omitted > 0 ? ` and ${omitted} more` : ""
  }.`;
}

/** A provider that lists no models accepts any slug. */
export const requireAdvertisedModel = (provider: ServerProvider, model: string) => {
  if (provider.models.length === 0 || advertisedModel(provider, model) !== undefined) {
    return Effect.void;
  }
  const updateRequired = provider.updateRequiredModels?.find(
    (candidate) => candidate.slug === model,
  );
  const detectedVersion = provider.installedVersion ?? provider.version;
  return Effect.fail(
    failure(
      "model_unavailable",
      updateRequired === undefined
        ? `Model ${model} is not advertised by provider ${provider.instanceId}. ${advertisedModelsHint(provider.models, model)}`
        : `Model ${model} needs provider ${provider.instanceId} at ${withV(updateRequired.minVersion)} or newer, but the detected CLI is ${detectedVersion === null ? "an unknown version" : withV(detectedVersion)}. Ask the user to update it or point the provider's binary path at a newer install.`,
    ),
  );
};

export interface OrchestratorMcpServiceShape {
  readonly taskStatus: (
    scope: McpInvocationScope,
    taskId: NodeId,
  ) => Effect.Effect<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure>;
  readonly listThreads: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadListInput,
  ) => Effect.Effect<OrchestratorMcpThreadListResult, OrchestratorMcpFailure>;
  readonly readThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadReadInput,
  ) => Effect.Effect<OrchestratorMcpThreadReadResult, OrchestratorMcpFailure>;
  readonly sendToThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadSendInput,
  ) => Effect.Effect<OrchestratorMcpThreadSendResult, OrchestratorMcpFailure>;
  readonly waitForThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadWaitInput,
  ) => Effect.Effect<OrchestratorMcpThreadWaitResult, OrchestratorMcpFailure>;
  readonly interruptThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadInterruptInput,
  ) => Effect.Effect<OrchestratorMcpThreadInterruptResult, OrchestratorMcpFailure>;
}

export class OrchestratorMcpService extends Context.Service<
  OrchestratorMcpService,
  OrchestratorMcpServiceShape
>()("@exodus/server/transport/mcp/services/OrchestratorMcpService") {}

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const remoteDelegation = yield* RemoteDelegation.RemoteDelegation;

  const requireProject = (projectId: ProjectId) =>
    projects.getById(projectId).pipe(
      Effect.mapError((error) =>
        failure("orchestration_error", `Unable to read project ${projectId}: ${error.message}`),
      ),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(failure("invalid_request", `Project ${projectId} was not found.`)),
          onSome: Effect.succeed,
        }),
      ),
    );

  const callerContext = makeCallerContext(threadManagement);

  const loadTasks = (threadId: ThreadId, taskIds: ReadonlyArray<NodeId>) =>
    threadManagement.getThreadRecords(threadId, ["subagents"], { subagentIds: taskIds }).pipe(
      Effect.map(({ subagents }) => subagents),
      Effect.mapError((error) =>
        failure("orchestration_error", `Unable to read thread ${threadId}: ${errorMessage(error)}`),
      ),
    );

  const requestKey = (clientRequestId: string | undefined): Effect.Effect<string> =>
    clientRequestId === undefined ? random.uuidV4() : Effect.succeed(clientRequestId);

  const productWorkers = yield* Effect.serviceOption(WorkerTaskQuery);
  const { taskStatus, acknowledgeReadTaskResults } = makeWorkerTaskStatus({
    ...(Option.isSome(productWorkers) ? { productWorkers: productWorkers.value } : {}),
    threadManagement,
    callerContext,
    remoteDelegation,
    loadTasks,
    requestKey,
  });

  const { listThreads, readThread } = makeThreadRead({
    projections: yield* ProjectionStoreV2,
    threadManagement,
    callerContext,
    requireProject,
    acknowledgeReadTaskResults,
  });

  const { sendToThread, waitForThread, interruptThread } = makeThreadControl({
    threadManagement,
    callerContext,
    requestKey,
  });

  return OrchestratorMcpService.of({
    taskStatus,
    listThreads,
    readThread,
    sendToThread,
    waitForThread,
    interruptThread,
  });
});

export const layer: Layer.Layer<
  OrchestratorMcpService,
  never,
  | SecureRandom.SecureRandom
  | ProjectionStoreV2
  | ThreadManagementService.ThreadManagementService
  | ProjectService.ProjectService
  | RemoteDelegation.RemoteDelegation
> = Layer.effect(OrchestratorMcpService, make);

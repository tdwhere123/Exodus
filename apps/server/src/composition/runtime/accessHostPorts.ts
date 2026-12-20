import { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import type { OrchestrationV2TurnItem } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import { layerObservationSources } from "../connectors/observationCollectors.ts";
import { SourceAccessLookupPort } from "../../access/disclosure/sourceAccessPorts.ts";
import * as SecretCheck from "../../access/secrets/SecretCheck.ts";
import * as SecretRequests from "../../access/secrets/SecretRequests.ts";
import { McpObservationRuleAuthorizer } from "../../access/session/McpAccess.ts";
import { authorizeObservationRuleTarget } from "../../automation/delivery/observationClaim.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import { EventSinkV2, liveDomainEvents } from "../../execution/engine/commit/EventSink.ts";
import { RemoteTaskWrites } from "../../execution/kernel/writeAuthority.ts";
import {
  mapProjectionError,
  OrchestratorDomainEventStreamError,
} from "../../execution/kernel/commandErrors.ts";
import * as ProjectionStore from "../../execution/engine/projection/ProjectionStore.ts";
import * as ThreadManagementService from "../../execution/engine/threads/ThreadManagementService.ts";
import * as ProviderRegistry from "../../execution/provider/registry/ProviderRegistry.ts";
import * as PeerRuntimePorts from "../../host/connection/peer/peerRuntimePorts.ts";
import { isPrivateObservationSourceLive } from "../../observation/subscription/externalCollectionAuthority.ts";
import {
  appendObservationChangeInTx,
  notifyObservationCommitted,
} from "../../observation/truth/observationStore.ts";
import * as McpInvocationContext from "../../protocol/command/McpInvocationContext.ts";
import { assertNotLinked } from "../../transport/mcp/access/linkOrigin.ts";
import { readCaller } from "../../transport/mcp/access/threadAccess.ts";
import { readWorkAttemptByChildThreadInTx, readWorkItemInTx } from "../../work/item/workStore.ts";
import * as ManagedProjectFolders from "../../workspace/project/store/ManagedProjectFolders.ts";
import * as ProjectService from "../../workspace/project/store/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../workspace/project/store/RepositoryIdentityResolver.ts";

export const layerSecretCheckProviderPort = Layer.effect(
  SecretCheck.SecretCheckProviderPort,
  Effect.gen(function* () {
    const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
    return SecretCheck.SecretCheckProviderPort.of({
      applySecretAndRefresh: Effect.fn("accessHostPorts.applySecretAndRefresh")(
        function* (reference, value) {
          yield* providerRegistry.applySecretAndRefresh(reference, value);
        },
      ),
    });
  }),
);

export const layerSecretRequestThreadPort = Layer.effect(
  SecretRequests.SecretRequestThreadPort,
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    return {
      getSecretRequestThreadState: Effect.fn("accessHostPorts.getSecretRequestThreadState")(
        function* (threadId) {
          return yield* threads
            .getThreadRecords(threadId, ["runs", "turnItems"], {
              turnItemTypes: ["secret_request"],
              messageRoles: [],
            })
            .pipe(
              Effect.map((records) => ({
                projectId: records.thread.projectId,
                runs: records.runs,
                turnItems: records.turnItems,
              })),
              Effect.mapError(
                (cause) => new SecretRequests.SecretRequestThreadPortError({ cause }),
              ),
            );
        },
      ),
      recordSecretRequest: Effect.fn("accessHostPorts.recordSecretRequest")(function* (command) {
        yield* threads
          .recordAccessRequest(command)
          .pipe(
            Effect.mapError((cause) => new SecretRequests.SecretRequestThreadPortError({ cause })),
          );
      }),
    };
  }),
);

export const layerMcpObservationRuleAuthorizer = Layer.succeed(
  McpObservationRuleAuthorizer,
  Effect.fn("accessHostPorts.authorizeMcpObservationRule")(function* (subscription, rule) {
    return (yield* authorizeObservationRuleTarget(subscription, rule)) !== undefined;
  }),
);

export const layerSourceAccessLookupPort = Layer.effect(
  SourceAccessLookupPort,
  Effect.gen(function* () {
    const admission = yield* CommandAdmission;
    const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
    return {
      isPrivateObservationSourceLive: isPrivateObservationSourceLive(
        yield* EnvironmentSourceRegistry,
      ),
      isScratchProject: folders.isScratchProject,
      readSnapshotToolCeiling: Effect.fn("accessHostPorts.readSnapshotToolCeiling")(
        function* (runId) {
          const snapshot = yield* readExecutionSnapshot({ runId });
          return snapshot?.allowedToolIds;
        },
      ),
      readSnapshotDisclosures: Effect.fn("accessHostPorts.readSnapshotDisclosures")(
        function* (snapshotId) {
          const snapshot = yield* readExecutionSnapshot({ snapshotId });
          return snapshot === undefined ? undefined : (snapshot.disclosures ?? []);
        },
      ),
      readWorkItem: readWorkItemInTx,
      readWorkAttemptByChildThread: readWorkAttemptByChildThreadInTx,
      admitDisclosureCommand: Effect.fn("accessHostPorts.admitDisclosureCommand")(
        function* (envelope, write) {
          return yield* admission.admit(envelope, write);
        },
      ),
      appendDisclosureObservationChange: Effect.fn(
        "accessHostPorts.appendDisclosureObservationChange",
      )(function* (grant, occurredAt, commandRequestId) {
        return yield* appendObservationChangeInTx(
          { kind: "upsert", entity: { entity: "disclosure_grant", value: grant } },
          occurredAt,
          commandRequestId,
        ).pipe(Effect.mapError(() => ({ _tag: "internal_fault" }) as const));
      }),
      notifyDisclosureObservationCommitted: notifyObservationCommitted,
    };
  }),
).pipe(Layer.provide(layerObservationSources));

export const layerPeerForwardingCallerPort = Layer.effect(
  PeerRuntimePorts.PeerForwardingCallerPort,
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    return PeerRuntimePorts.PeerForwardingCallerPort.of({
      resolveForwardingCaller: Effect.fn("accessHostPorts.resolveForwardingCaller")(
        function* (scope) {
          return yield* readCaller().pipe(
            Effect.tap((caller) => assertNotLinked(caller, "use this environment's links")),
            Effect.map(({ caller, limits }) => ({
              caller: caller === undefined ? undefined : { id: caller.id, title: caller.title },
              limits,
            })),
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
          );
        },
      ),
    });
  }),
);

export const layerPeerLinkThreadPort = Layer.effect(
  PeerRuntimePorts.PeerLinkThreadPort,
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    return PeerRuntimePorts.PeerLinkThreadPort.of({
      readLinkRequestCards: Effect.fn("accessHostPorts.readLinkRequestCards")(function* (threadId) {
        return yield* threads
          .getThreadRecords(threadId, ["turnItems"], {
            turnItemTypes: ["link_request"],
            messageRoles: [],
          })
          .pipe(
            Effect.map((records) => ({
              deletedAt: records.thread.deletedAt,
              items: records.turnItems.filter(
                (
                  item,
                ): item is Extract<OrchestrationV2TurnItem, { readonly type: "link_request" }> =>
                  item.type === "link_request",
              ),
            })),
            Effect.mapError((cause) => new PeerRuntimePorts.PeerLinkThreadPortError({ cause })),
          );
      }),
      getThreadRuns: Effect.fn("accessHostPorts.getThreadRuns")(function* (threadId) {
        return yield* threads.getThreadRecords(threadId, ["runs"], { messageRoles: [] }).pipe(
          Effect.map((records) => records.runs),
          Effect.mapError((cause) => new PeerRuntimePorts.PeerLinkThreadPortError({ cause })),
        );
      }),
      recordLinkRequest: Effect.fn("accessHostPorts.recordLinkRequest")(function* (command) {
        yield* threads
          .recordAccessRequest(command)
          .pipe(
            Effect.mapError((cause) => new PeerRuntimePorts.PeerLinkThreadPortError({ cause })),
          );
      }),
    });
  }),
);

export const layerRemoteDelegationRuntimePort = Layer.effect(
  PeerRuntimePorts.RemoteDelegationRuntimePort,
  Effect.gen(function* () {
    const mutateRemoteTask = yield* RemoteTaskWrites;
    const events = yield* EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const projects = yield* ProjectService.ProjectService;
    const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
    const operationError = (cause: unknown) =>
      new PeerRuntimePorts.RemoteDelegationPortError({
        reason: "operation_failed",
        cause,
      });

    return PeerRuntimePorts.RemoteDelegationRuntimePort.of({
      getThreadAndRuns: Effect.fn("accessHostPorts.getThreadAndRuns")(function* (threadId) {
        return yield* projections.getThreadRecords(threadId, ["runs"]).pipe(
          Effect.map((records) => ({ thread: records.thread, runs: records.runs })),
          Effect.mapError(
            (cause) =>
              new PeerRuntimePorts.RemoteDelegationPortError({
                reason:
                  cause._tag === "ProjectionStoreThreadNotFoundError"
                    ? "thread_not_found"
                    : "operation_failed",
                cause,
              }),
          ),
        );
      }),
      getTask: Effect.fn("accessHostPorts.getTask")(function* (parentThreadId, taskId) {
        return yield* projections
          .getThreadRecords(parentThreadId, ["subagents"], { subagentIds: [taskId] })
          .pipe(
            Effect.map(({ thread, subagents }) => ({ thread, task: subagents[0] })),
            Effect.mapError(operationError),
          );
      }),
      listTasks: Effect.fn("accessHostPorts.listTasks")(function* (parentThreadId) {
        return yield* projections.getThreadRecords(parentThreadId, ["subagents"]).pipe(
          Effect.map(({ subagents }) => subagents),
          Effect.mapError(operationError),
        );
      }),
      recordRemoteTask: Effect.fn("accessHostPorts.recordRemoteTask")(function* (request) {
        return yield* mutateRemoteTask({ ...request, type: "delegated_task.remote.request" }).pipe(
          Effect.map(({ storedEvents }) => ({ storedEvents })),
          Effect.mapError(operationError),
        );
      }),
      settleRemoteTask: Effect.fn("accessHostPorts.settleRemoteTask")(function* (result) {
        yield* mutateRemoteTask({ ...result, type: "delegated_task.remote.complete" }).pipe(
          Effect.mapError(operationError),
        );
      }),
      getThreadEventSequence: Effect.fn("accessHostPorts.getThreadEventSequence")(
        function* (threadId) {
          return yield* events
            .latestSequence({ threadId })
            .pipe(mapProjectionError(threadId), Effect.mapError(operationError));
        },
      ),
      streamSubagentUpdatesFrom: (threadId, afterSequence) =>
        events
          .stream({
            threadId,
            afterSequence,
            eventType: "subagent.updated",
            bounded: true,
          })
          .pipe(
            Stream.mapError((cause) =>
              operationError(new OrchestratorDomainEventStreamError({ cause })),
            ),
          ),
      streamRemoteStopsOwed: liveDomainEvents(events).pipe(
        Stream.filterMap((event) =>
          event.type === "subagent.updated" && event.payload.remoteChild?.stoppedThere === false
            ? Result.succeed({ parentThreadId: event.threadId, taskId: event.payload.id })
            : Result.failVoid,
        ),
        Stream.mapError((cause) =>
          operationError(new OrchestratorDomainEventStreamError({ cause })),
        ),
      ),
      getOpenRemoteDelegatedTasks: projections.getOpenRemoteDelegatedTasks.pipe(
        Effect.mapError(operationError),
      ),
      getProjectWorkspaceRoot: Effect.fn("accessHostPorts.getProjectWorkspaceRoot")(
        function* (projectId) {
          const project = yield* projects
            .getById(projectId)
            .pipe(Effect.orElseSucceed(Option.none));
          return Option.isSome(project) ? project.value.workspaceRoot : undefined;
        },
      ),
      resolveRepositoryCanonicalKey: Effect.fn("accessHostPorts.resolveRepositoryCanonicalKey")(
        function* (workspaceRoot) {
          const identity = yield* repositoryIdentities
            .resolve(workspaceRoot)
            .pipe(Effect.orElseSucceed(() => null));
          return identity?.canonicalKey;
        },
      ),
    });
  }),
);

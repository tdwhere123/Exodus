import { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import type { OrchestrationV2TurnItem } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { layerObservationSources } from "../connectors/observationCollectors.ts";
import { SourceAccessLookupPort } from "../../access/disclosure/sourceAccessPorts.ts";
import * as SecretCheck from "../../access/secrets/SecretCheck.ts";
import * as SecretRequests from "../../access/secrets/SecretRequests.ts";
import { McpObservationRuleAuthorizer } from "../../access/session/McpAccess.ts";
import { authorizeObservationRuleTarget } from "../../automation/delivery/observationClaim.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import * as ProjectionStore from "../../execution/engine/projection/ProjectionStore.ts";
import * as ThreadManagementService from "../../execution/engine/threads/ThreadManagementService.ts";
import * as ProviderRegistry from "../../execution/provider/registry/ProviderRegistry.ts";
import * as PeerRuntimePorts from "../../host/connection/peer/peerRuntimePorts.ts";
import * as AwarenessRuntimePorts from "../../host/diagnostics/awarenessRuntimePorts.ts";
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
          .dispatch(command)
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
          .dispatch(command)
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
    const threads = yield* ThreadManagementService.ThreadManagementService;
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
        return yield* threads.getThreadRecords(threadId, ["runs"]).pipe(
          Effect.map((records) => ({ thread: records.thread, runs: records.runs })),
          Effect.mapError(
            (cause) =>
              new PeerRuntimePorts.RemoteDelegationPortError({
                reason:
                  cause._tag === "OrchestratorProjectionError"
                    ? "thread_not_found"
                    : "operation_failed",
                cause,
              }),
          ),
        );
      }),
      getTask: Effect.fn("accessHostPorts.getTask")(function* (parentThreadId, taskId) {
        return yield* threads
          .getThreadRecords(parentThreadId, ["subagents"], { subagentIds: [taskId] })
          .pipe(
            Effect.map(({ thread, subagents }) => ({ thread, task: subagents[0] })),
            Effect.mapError(operationError),
          );
      }),
      listTasks: Effect.fn("accessHostPorts.listTasks")(function* (parentThreadId) {
        return yield* threads.getThreadRecords(parentThreadId, ["subagents"]).pipe(
          Effect.map(({ subagents }) => subagents),
          Effect.mapError(operationError),
        );
      }),
      dispatchRemoteCommand: Effect.fn("accessHostPorts.dispatchRemoteCommand")(
        function* (command) {
          return yield* threads.dispatch(command).pipe(
            Effect.map(({ storedEvents }) => ({ storedEvents })),
            Effect.mapError(operationError),
          );
        },
      ),
      getThreadEventSequence: Effect.fn("accessHostPorts.getThreadEventSequence")(
        function* (threadId) {
          return yield* threads
            .getThreadEventSequence(threadId)
            .pipe(Effect.mapError(operationError));
        },
      ),
      streamSubagentUpdatesFrom: (threadId, afterSequence) =>
        threads
          .streamStoredEventsFrom({
            threadId,
            afterSequence,
            eventType: "subagent.updated",
          })
          .pipe(Stream.mapError(operationError)),
      streamDomainEvents: threads.streamDomainEvents.pipe(Stream.mapError(operationError)),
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

export const layerAgentAwarenessRuntimePort = Layer.effect(
  AwarenessRuntimePorts.AgentAwarenessRuntimePort,
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const projects = yield* ProjectService.ProjectService;
    const toPortError = (cause: unknown) =>
      new AwarenessRuntimePorts.AgentAwarenessPortError({ cause });

    return AwarenessRuntimePorts.AgentAwarenessRuntimePort.of({
      getThreadAwareness: Effect.fn("accessHostPorts.getThreadAwareness")(function* (threadId) {
        return yield* threads.getAgentAwarenessSnapshot(threadId).pipe(
          Effect.map((snapshot) => snapshot.threads[0] ?? null),
          Effect.mapError(toPortError),
        );
      }),
      listAwarenessSnapshot: Effect.fn("accessHostPorts.listAwarenessSnapshot")(function* () {
        return yield* threads.getAgentAwarenessSnapshot().pipe(
          Effect.map((snapshot) => ({ threads: snapshot.threads })),
          Effect.mapError(toPortError),
        );
      }),
      listLiveSubagentThreadIds: Effect.fn("accessHostPorts.listLiveSubagentThreadIds")(
        function* () {
          return yield* threads.listActiveShellIndex().pipe(
            Effect.map((rows) =>
              rows
                .filter(
                  (thread) =>
                    thread.lineage.relationshipToParent === "subagent" && thread.mayBeLive,
                )
                .map((thread) => thread.id),
            ),
            Effect.mapError(toPortError),
          );
        },
      ),
      streamDomainEvents: threads.streamDomainEvents.pipe(Stream.mapError(toPortError)),
      getProject: Effect.fn("accessHostPorts.getProject")(function* (projectId) {
        return yield* projects.getById(projectId).pipe(Effect.mapError(toPortError));
      }),
      listProjects: Effect.fn("accessHostPorts.listProjects")(function* () {
        return yield* projects.snapshot.pipe(
          Effect.map((snapshot) => ({ projects: snapshot.projects })),
          Effect.mapError(toPortError),
        );
      }),
    });
  }),
);

import { receiveProjectGrantDecision } from "@exodus/client-runtime/access";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { ProviderUserInputAnswers } from "@exodus/contracts/execution";
import { AuthAccessWriteScope, AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import { useSelectedWorkDetail } from "./workDetail";
import { useEnvironmentScope } from "~/environments/access";
import { ThreadHistoryController } from "@exodus/client-runtime/execution";
import { createRuntimeCommand } from "@exodus/client-runtime/transport/rpc";
import { makeMilestoneDeepLinkOpenRequest } from "@exodus/client-runtime/protocol/resource-ref";
import type { ArtifactResourceRef, ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { makeDecideHostGrantEnvelope, selectCurrentWorkAttempt } from "@exodus/client-runtime/work";
import type {
  EnvironmentId,
  EntityVersion,
  RequestId,
  RuntimeRequestId,
  ThreadId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import { isRemotePlacement, resolveWorkPlacement } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useGT, useMessages } from "gt-react";
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { ConversationToolTrace } from "~/domains/conversation/trace/ConversationToolTrace";
import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { SpaceStoreContext, type SpaceStore } from "~/space/spaceStore";
import { useAtomCommand } from "~/rpc/atomHooks";
import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "~/environments/environments";
import {
  exodusStreams,
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusPassivePhysicalResource,
} from "~/environments/exodus";
import { useEnvironmentThread } from "~/environments/threads";
import { useSurfaceTheme } from "~/ui/useSurfaceTheme";

import { WorkerReadOnlyView } from "../WorkerReadOnlyView";
import type { WorkerRuntimeRequest } from "../workerTypes";
import { RemoteWorkerDiff } from "./RemoteWorkerDiff";
import type { DispatchWorkerCommand } from "./ConnectedWorkerDelegation";
import {
  acknowledgeWorkerUserViewedReceipt,
  bringWorkerIntoConversationDraft,
  buildAnswerWorkerQuestionEnvelope,
  buildCancelWorkerEnvelope,
  buildOverrideWorkerQuestionEnvelope,
  buildRespondProjectGrantEnvelope,
  buildRespondWorkerApprovalEnvelope,
  buildRetryWorkerEnvelope,
  projectWorkerReadOnlyView,
  type ProjectedWorkerDelegation,
  type WorkerThreadDetailInput,
} from "./workerProjection";

export type ReadWorkerArtifact = (target: ArtifactResourceRef) => Promise<ResourceRef | null>;

export function useWorkerArtifactReadback(environmentId: EnvironmentId | null): ReadWorkerArtifact {
  const store = useContext(SpaceStoreContext);
  const open = useAtomCommand(exodusStreams.openDeepLink, { reportFailure: false });
  return async (target) => {
    if (!environmentId || readPrimaryEnvironmentId() !== environmentId) return null;
    const revision = store.getSnapshot().revision;
    const result = await open({ environmentId, input: makeMilestoneDeepLinkOpenRequest(target) });
    if (
      result._tag !== "Success" ||
      result.value.status !== "allowed" ||
      readPrimaryEnvironmentId() !== environmentId ||
      store.getSnapshot().revision !== revision
    )
      return null;
    const resource = result.value.route.resource;
    if (resource.kind !== "artifact") return resource;
    if (resource.environmentId !== undefined && resource.environmentId !== environmentId)
      return null;
    return { ...resource, environmentId };
  };
}

export interface WorkerLayerSurfaceProps {
  readonly canDecideHostGrants?: boolean | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly readArtifact?: ReadWorkerArtifact | undefined;
  readonly domainState: DomainProjectionState;
  readonly workItemId: WorkItemId;
  readonly status?: "loading" | "ready" | "error" | undefined;
  readonly physicalResourceWait?: PhysicalResourceWaitSummary | null | undefined;
  readonly physicalResourceAdmission?:
    | Pick<PhysicalResourceAdmissionProjectionSnapshotSchema, "operations">
    | null
    | undefined;
  readonly threadDetail?: WorkerThreadDetailInput | undefined;
  readonly appearance?: "light" | "dark" | undefined;
  readonly nowMs?: number | undefined;
  readonly interactionStore?:
    | (Pick<InteractionTargetStore, "getActiveTarget" | "getDraft" | "setDraftText"> &
        Partial<Pick<InteractionTargetStore, "setDraftSelection">>)
    | undefined;
  readonly spaceStore?:
    | Pick<SpaceStore, "popTemporaryLayer" | "openResourceInTemporaryLayer">
    | undefined;
  readonly dispatchCommand?: DispatchWorkerCommand | undefined;
  readonly dispatchProjectDecision?: ((envelope: CommandEnvelope) => Promise<unknown>) | undefined;
  readonly createRequestId?: (() => RequestId) | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly onOpenWorkspaceCopy?: ((delegation: ProjectedWorkerDelegation) => void) | undefined;
  readonly onOpenArtifact?: ((artifactId: string) => void) | undefined;
}

interface WorkerProjectDecision {
  readonly version: EntityVersion;
  readonly envelope: CommandEnvelope;
  readonly receipt: "sending" | "checking" | "unconfirmed" | "confirmed";
}

async function dispatchWorkerAction(
  dispatch: DispatchWorkerCommand,
  envelope: Parameters<DispatchWorkerCommand>[0],
  onFailure: () => void,
  onSettled: () => void,
) {
  try {
    if ((await dispatch(envelope)) === false) onFailure();
  } catch {
    onFailure();
  } finally {
    onSettled();
  }
}

export function WorkerLayerSurface(props: WorkerLayerSurfaceProps) {
  const gt = useGT();
  const resolveMessages = useMessages();
  const { theme, attachTheme } = useSurfaceTheme();
  const viewedDeliveryKeysRef = useRef<Set<string>>(new Set());
  const decidingProjects = useRef(new Set<string>());
  const [projectDecisions, setProjectDecisions] = useState<
    ReadonlyMap<string, WorkerProjectDecision>
  >(() => new Map());
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [submittingRequestIds, setSubmittingRequestIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const interactionStore = props.interactionStore ?? defaultInteractionTargetStore;
  const workspace = useContext(SpaceStoreContext);
  const spaceStore = props.spaceStore ?? workspace;
  const createRequestId = props.createRequestId ?? newExodusRequestId;
  const loadStatus = props.status ?? "ready";

  const projected = projectWorkerReadOnlyView({
    domainState: props.domainState,
    workItemId: props.workItemId,
    physicalResourceWait: props.physicalResourceWait,
    physicalResourceAdmission: props.physicalResourceAdmission,
    threadDetail: props.threadDetail,
    ...(props.nowMs === undefined ? {} : { nowMs: props.nowMs }),
    resolve: resolveMessages,
  });

  const artifactRead = useRef(0);
  const delivery = loadStatus === "ready" ? projected?.delegation.workItem : null;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- invalidate pending Host reads when leaving this delivery, including a changed revision or a hidden view.
  useLayoutEffect(() => {
    if (!delivery) return;
    return () => {
      artifactRead.current++;
    };
  }, [delivery]);
  const { dispatchCommand } = props;
  const unviewedDelivery = loadStatus === "ready" ? (projected?.unviewedDelivery ?? null) : null;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- sends a user-viewed receipt to the server command stream when an unviewed Worker outcome is opened
  useEffect(() => {
    acknowledgeWorkerUserViewedReceipt({
      delivery: unviewedDelivery,
      acknowledgedKeys: viewedDeliveryKeysRef.current,
      dispatchCommand,
      createRequestId,
    });
  }, [unviewedDelivery, viewedDeliveryKeysRef, dispatchCommand, createRequestId]);

  const handleBack = () => {
    if (props.onBack) {
      props.onBack();
      return;
    }
    spaceStore.popTemporaryLayer();
  };

  if (loadStatus === "loading") {
    return <WorkerReadOnlyView state="loading" containerRef={attachTheme} onBack={handleBack} />;
  }

  if (loadStatus === "error") {
    return <WorkerReadOnlyView state="error" containerRef={attachTheme} onBack={handleBack} />;
  }

  if (!projected) {
    return <WorkerReadOnlyView state="missing" containerRef={attachTheme} onBack={handleBack} />;
  }

  const runCommand = (envelope: Parameters<DispatchWorkerCommand>[0], requestKey?: string) => {
    if (!dispatchCommand) return;
    setActionError(null);
    if (requestKey) {
      setSubmittingRequestIds((current) => new Set([...current, requestKey]));
    }
    return dispatchWorkerAction(
      dispatchCommand,
      envelope,
      () => setActionError(gt("Could not confirm the Worker action.")),
      () => {
        if (!requestKey) return;
        setSubmittingRequestIds((current) => {
          const next = new Set(current);
          next.delete(requestKey);
          return next;
        });
      },
    );
  };

  const handleCancel = () => {
    if (!projected.delegation.canCancel) return;
    const envelope = buildCancelWorkerEnvelope(projected.delegation.workItem, createRequestId());
    void runCommand(envelope);
  };

  const handleRetry = () => {
    const envelope = buildRetryWorkerEnvelope(projected.delegation.workItem, createRequestId());
    if (!envelope) return;
    void runCommand(envelope);
  };

  const handleAnswerOrOverrideQuestion = (
    requestId: string,
    answers: ProviderUserInputAnswers,
    mode: "answer" | "override",
  ) => {
    const attempt = projected.delegation.currentAttempt;
    const request = projected.requests.find((candidate) => candidate.id === requestId);
    if (
      !dispatchCommand ||
      !attempt ||
      request?.kind !== "detail_question" ||
      request.questions.length === 0 ||
      request.status !== (mode === "answer" ? "awaiting_user" : "bot_answered")
    )
      return false;
    const builder =
      mode === "override" ? buildOverrideWorkerQuestionEnvelope : buildAnswerWorkerQuestionEnvelope;
    const envelope = builder({
      workItemId: projected.delegation.id,
      attempt,
      runtimeRequestId: requestId as RuntimeRequestId,
      answers,
      requestId: createRequestId(),
    });
    // The form retains the draft and handles rejection or a thrown transport error locally.
    return dispatchCommand(envelope);
  };

  const handleApprovalDecision = (requestId: string, approve: boolean, once = false) => {
    const work = projected.delegation.workItem;
    if (work.status === "waiting" && work.waitingReason === "host_grant_approval") {
      const host = work.hostGrantRequest;
      if (host?.status !== "pending" || host.requestId !== requestId) return;
      void runCommand(
        makeDecideHostGrantEnvelope({
          requestId: createRequestId(),
          grantRequestId: host.requestId,
          decision: approve ? "approve" : "reject",
        }),
        requestId,
      );
      return;
    }
    const grantRequest = projected.projectGrantRequestsById[requestId];
    if (grantRequest) {
      if (
        !projected.requests.some(
          (request) => request.id === requestId && request.status === "awaiting_user",
        )
      )
        return;
      if (grantRequest.targetKind === "project_access") {
        const send = props.dispatchProjectDecision;
        if (!props.canDecideHostGrants || !send || decidingProjects.current.has(requestId)) return;
        const existing = projectDecisions.get(requestId);
        const decision = existing?.version === grantRequest.version ? existing : undefined;
        if (decision?.receipt === "confirmed") return;
        const envelope =
          decision?.envelope ??
          buildRespondProjectGrantEnvelope({
            request: grantRequest,
            approve,
            once,
            requestId: createRequestId(),
          });
        const version = grantRequest.version;
        const storeDecision = (receipt: WorkerProjectDecision["receipt"] | null) => {
          setProjectDecisions((current) => {
            const next = new Map(current);
            if (receipt === null) next.delete(requestId);
            else next.set(requestId, { envelope, version, receipt });
            return next;
          });
        };
        decidingProjects.current.add(requestId);
        setActionError(null);
        storeDecision(decision ? "checking" : "sending");
        void receiveProjectGrantDecision(send, envelope).then(({ receipt }) => {
          decidingProjects.current.delete(requestId);
          if (receipt === null) {
            storeDecision("unconfirmed");
          } else if (receipt.outcome.kind === "success") {
            storeDecision("confirmed");
          } else {
            storeDecision(null);
            setActionError(gt("Could not confirm the Worker action."));
          }
        });
        return;
      }
      const envelope = buildRespondProjectGrantEnvelope({
        request: grantRequest,
        approve,
        once,
        requestId: createRequestId(),
      });
      void runCommand(envelope, requestId);
      return;
    }
    const attempt = projected.delegation.currentAttempt;
    if (!attempt) return;
    const envelope = buildRespondWorkerApprovalEnvelope({
      workItemId: projected.delegation.id,
      attempt,
      runtimeRequestId: requestId as RuntimeRequestId,
      decision: approve ? "accept" : "decline",
      requestId: createRequestId(),
    });
    void runCommand(envelope, requestId);
  };

  const handleBringIntoConversation = () => {
    const insertResult = bringWorkerIntoConversationDraft(interactionStore, {
      workItemId: projected.delegation.id,
      title: projected.identity.title,
      ...(projected.result?.summary ? { summary: projected.result.summary } : {}),
      responsibleBotName: projected.identity.responsibleBotName,
    });
    setActionError(null);
    setActionStatus(
      insertResult.inserted
        ? gt("Added reference to conversation draft.")
        : gt("Select a conversation first to insert a draft reference."),
    );
  };

  const handleOpenArtifact = async (artifactId: string) => {
    const attempt = ++artifactRead.current;
    const work = projected.delegation.workItem;
    // Publication verifies content at delivery; a source revision isn't permission to open
    // today's same-named file in the main checkout (the Worker can use an isolated copy).
    const source = work.artifacts.find(
      (entry) => `${entry.sourceId}@${entry.revision}` === artifactId,
    );
    if (!source || loadStatus !== "ready" || !props.readArtifact) {
      setActionError(gt("Delivery record unavailable."));
      return;
    }
    const target: ArtifactResourceRef = {
      kind: "artifact",
      artifactId,
      sourceId: source.sourceId,
      revision: source.revision,
      workItemId: work.workItemId,
    };
    const route = await props.readArtifact(target).catch(() => null);
    if (attempt !== artifactRead.current) return;
    if (
      route?.kind !== "artifact" ||
      route.artifactId !== artifactId ||
      route.sourceId !== source.sourceId ||
      route.revision !== source.revision ||
      route.workItemId !== work.workItemId ||
      (props.environmentId != null && route.environmentId !== props.environmentId) ||
      (route.environmentId !== undefined && route.environmentId !== props.environmentId) ||
      route.viewId !== undefined
    ) {
      setActionError(gt("Delivery record unavailable."));
      return;
    }
    setActionError(null);
    if (props.onOpenArtifact) props.onOpenArtifact(artifactId);
    else if (!spaceStore.openResourceInTemporaryLayer(route))
      setActionError(gt("Delivery record unavailable."));
  };

  const requestsWithSubmitting = projected.requests.map((request): WorkerRuntimeRequest => {
    const decision = projectDecisions.get(request.id);
    const grant = projected.projectGrantRequestsById[request.id];
    if (request.kind === "permission_approval" && grant?.targetKind === "project_access") {
      if (decision && decision.version === grant.version) {
        if (decision.receipt === "sending") return { ...request, submitting: true };
        if (decision.receipt === "checking")
          return { ...request, decisionReceipt: "unconfirmed", submitting: true };
        return { ...request, decisionReceipt: decision.receipt };
      }
    }
    return submittingRequestIds.has(request.id) ? { ...request, submitting: true } : request;
  });

  const workCanAcceptAnswers =
    projected.delegation.currentAttempt != null &&
    projected.delegation.currentAttempt.phase !== "result_committed" &&
    ["open", "running", "waiting"].includes(projected.delegation.workItem.status);
  const hostApproval = projected.delegation.workItem.hostGrantRequest?.status === "pending";
  const showCancelAction = Boolean(
    projected.delegation.canCancel &&
    props.dispatchCommand &&
    (projected.unknownOutcomeNotice ||
      projected.identity.status === "unknown" ||
      projected.identity.status === "failed"),
  );

  const hasBanners = Boolean(
    projected.waitingResourceNotice ||
    projected.unknownOutcomeNotice ||
    actionStatus ||
    actionError ||
    showCancelAction,
  );

  return (
    <WorkerReadOnlyView
      {...projected.identity}
      location={projected.location}
      containerRef={attachTheme}
      appearance={props.appearance ?? theme.appearance}
      brief={projected.brief}
      onBack={handleBack}
      {...(hasBanners
        ? {
            banners: {
              waitingResourceNotice: projected.waitingResourceNotice,
              unknownOutcomeNotice: projected.unknownOutcomeNotice,
              showCancelAction,
              actionError,
              actionStatus,
            },
          }
        : {})}
      {...(projected.delegation.canCancel && props.dispatchCommand
        ? { onCancel: handleCancel }
        : {})}
      {...(projected.delegation.canRetry && props.dispatchCommand ? { onRetry: handleRetry } : {})}
      {...(projected.restrictedReason ? { restrictedReason: projected.restrictedReason } : {})}
      traceSlot={
        projected.trace && (
          <ConversationToolTrace
            environmentId={props.environmentId}
            summary={projected.trace.summary}
            summaryStep={projected.trace.summaryStep}
            status={projected.trace.status}
            steps={projected.trace.steps}
            {...(projected.trace.durationLabel
              ? { durationLabel: projected.trace.durationLabel }
              : {})}
          />
        )
      }
      {...(requestsWithSubmitting.length > 0 ? { requests: requestsWithSubmitting } : {})}
      {...(props.dispatchCommand && (!hostApproval || props.canDecideHostGrants)
        ? {
            onAnswerQuestion: workCanAcceptAnswers
              ? (requestId, answer) => handleAnswerOrOverrideQuestion(requestId, answer, "answer")
              : undefined,
            onOverrideQuestion: workCanAcceptAnswers
              ? (requestId, answer) => handleAnswerOrOverrideQuestion(requestId, answer, "override")
              : undefined,
            onApproveRequest: (requestId, once) => handleApprovalDecision(requestId, true, once),
            onDenyRequest: (requestId) => handleApprovalDecision(requestId, false),
          }
        : {})}
      {...(projected.result ? { result: projected.result } : {})}
      changeCapsuleSlot={
        props.environmentId &&
        projected.delegation.currentAttempt?.remoteDiff && (
          <RemoteWorkerDiff
            key={projected.delegation.currentAttempt.attemptId}
            environmentId={props.environmentId}
            attemptId={projected.delegation.currentAttempt.attemptId}
            state={projected.delegation.currentAttempt.remoteDiff}
          />
        )
      }
      {...(projected.identity.workspaceCopyLabel &&
      projected.delegation.worktreePath &&
      props.onOpenWorkspaceCopy
        ? { onOpenWorkspaceCopy: () => props.onOpenWorkspaceCopy?.(projected.delegation) }
        : {})}
      onOpenArtifact={handleOpenArtifact}
      onBringIntoConversation={handleBringIntoConversation}
    />
  );
}

export interface ConnectedWorkerLayerViewProps {
  readonly workItemId: WorkItemId;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly interactionStore?:
    | (Pick<InteractionTargetStore, "getActiveTarget" | "getDraft" | "setDraftText"> &
        Partial<Pick<InteractionTargetStore, "setDraftSelection">>)
    | undefined;
  readonly spaceStore?:
    | Pick<SpaceStore, "popTemporaryLayer" | "openResourceInTemporaryLayer">
    | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly onOpenWorkspaceCopy?: ((delegation: ProjectedWorkerDelegation) => void) | undefined;
  readonly onOpenArtifact?: ((artifactId: string) => void) | undefined;
}

const restoreWorkerTrace = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:worker:restore-trace",
  execute: (input: {
    environmentId: EnvironmentId;
    threadId: ThreadId;
    anchors: readonly string[];
  }) =>
    ThreadHistoryController.ThreadHistoryController.pipe(
      Effect.flatMap((history) =>
        Effect.forEach(input.anchors, (anchor) =>
          history.loadEarlier(input.environmentId, input.threadId, undefined, anchor),
        ),
      ),
    ),
});

export function useWorkerThreadDetail(
  environmentId: EnvironmentId | null,
  state: DomainProjectionState,
  workItemId: WorkItemId | null,
) {
  const currentAttempt = workItemId ? selectCurrentWorkAttempt(state, workItemId) : null;
  // A remote attempt has a controller-side placeholder, not a local execution thread.
  const localThreadId =
    currentAttempt && !isRemotePlacement(resolveWorkPlacement(currentAttempt))
      ? currentAttempt.childThreadId
      : null;
  const childThreadState = useEnvironmentThread(environmentId, localThreadId);
  const projection = Option.getOrNull(childThreadState.data);
  const childThreadProjection = projection?.thread.id === localThreadId ? projection : null;
  const restore = useAtomCommand(restoreWorkerTrace, { reportFailure: false });
  const anchors =
    childThreadState.status === "live"
      ? (childThreadProjection?.visibleTurnItems.flatMap((row) =>
          row.visibility === "local" &&
          row.sourceThreadId === localThreadId &&
          row.item.deferredWork
            ? [row.sourceItemId]
            : [],
        ) ?? [])
      : [];
  const hasDeferredWork = anchors.length > 0;
  // Snapshot only the open detail's anchors. The controller advances each cursor
  // itself, so intermediate page merges must not restart the request.
  const restoreVisible = useEffectEvent(
    (host: EnvironmentId, threadId: ThreadId, signal: AbortSignal) => {
      void restore({ environmentId: host, threadId, anchors }, { signal });
    },
  );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- bind outstanding history requests to the open Worker and abort them when it changes or closes.
  useEffect(() => {
    if (!hasDeferredWork || !environmentId || !localThreadId) return;
    const controller = new AbortController();
    restoreVisible(environmentId, localThreadId, controller.signal);
    return () => controller.abort();
  }, [environmentId, localThreadId, hasDeferredWork]);

  if (!childThreadProjection) return null;
  const { thread, runs, messages, turnItems, runtimeRequests } = childThreadProjection;
  return {
    threadId: thread.id,
    detail: {
      runs,
      messages,
      // History merges append recovered items to the local item map.
      turnItems: turnItems.toSorted((a, b) => a.ordinal - b.ordinal),
      runtimeRequests,
      model: thread.modelSelection.model,
      branch: thread.branch,
      worktreePath: thread.worktreePath,
    } satisfies WorkerThreadDetailInput,
  };
}

export function useWorkerCommands(environmentId: EnvironmentId | null) {
  const dispatchExodus = useExodusDispatchCommand({ reportFailure: false });
  const dispatchCommand: DispatchWorkerCommand | undefined =
    environmentId === null
      ? undefined
      : async (envelope) => {
          const result = await dispatchExodus(environmentId, envelope);
          return (
            result._tag === "Success" &&
            result.value.requestId === envelope.requestId &&
            result.value.command === envelope.command &&
            result.value.outcome.kind === "success"
          );
        };

  // Project decisions require the original receipt to reconcile an unknown outcome.
  const dispatchProjectDecision =
    environmentId === null
      ? undefined
      : (envelope: CommandEnvelope) => dispatchExodus(environmentId, envelope);
  return { dispatchCommand, dispatchProjectDecision };
}

export function ConnectedWorkerLayerView(props: ConnectedWorkerLayerViewProps) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId =
    props.environmentId === undefined ? primaryEnvironmentId : props.environmentId;
  const readArtifact = useWorkerArtifactReadback(environmentId);
  const domain = useExodusDomainProjection(environmentId, [
    "bots",
    "bindings",
    "conversations",
    "projectGrantRequests",
    "workItems",
    "workAttempts",
    "workDeliveries",
    "workRevision",
  ]);
  const physicalResource = useExodusPassivePhysicalResource(environmentId);
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const commands = useWorkerCommands(canOperate ? environmentId : null);
  const detail = useSelectedWorkDetail(environmentId, props.workItemId, domain.state);
  const child = useWorkerThreadDetail(
    environmentId,
    detail.state,
    detail.status === "ready" ? props.workItemId : null,
  );
  const status = detail.status === "loading" && domain.status === "error" ? "error" : detail.status;

  return (
    <WorkerLayerSurface
      canDecideHostGrants={canWriteAccess && canOperate}
      key={detail.scopeKey ?? environmentId}
      environmentId={environmentId}
      readArtifact={readArtifact}
      domainState={detail.state}
      workItemId={props.workItemId}
      status={status}
      physicalResourceWait={physicalResource.waitSummary}
      physicalResourceAdmission={physicalResource.admission.state}
      threadDetail={child?.detail}
      interactionStore={props.interactionStore}
      spaceStore={props.spaceStore}
      {...commands}
      onBack={props.onBack}
      onOpenWorkspaceCopy={props.onOpenWorkspaceCopy}
      onOpenArtifact={props.onOpenArtifact}
    />
  );
}

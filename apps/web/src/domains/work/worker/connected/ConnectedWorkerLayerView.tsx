import type { ProviderUserInputAnswers } from "@exodus/contracts/execution";
import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  EnvironmentId,
  RequestId,
  RuntimeRequestId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import * as Option from "effect/Option";
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusPhysicalResource,
} from "~/environments/exodus";
import { useEnvironmentThread } from "~/environments/threads";
import { useSurfaceTheme } from "~/ui/useSurfaceTheme";

import { WorkerReadOnlyView } from "../WorkerReadOnlyView";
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

export interface WorkerLayerSurfaceProps {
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
  readonly createRequestId?: (() => RequestId) | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly onOpenWorkspaceCopy?: ((delegation: ProjectedWorkerDelegation) => void) | undefined;
  readonly onOpenArtifact?: ((artifactId: string) => void) | undefined;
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
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [submittingRequestIds, setSubmittingRequestIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const interactionStore = props.interactionStore ?? defaultInteractionTargetStore;
  const spaceStore = props.spaceStore ?? defaultSpaceStore;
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

  const handleApprovalDecision = (requestId: string, approve: boolean) => {
    const grantRequest = projected.projectGrantRequestsById[requestId];
    if (grantRequest) {
      const envelope = buildRespondProjectGrantEnvelope({
        request: grantRequest,
        approve,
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

  const handleOpenWorkspaceCopy = projected.identity.workspaceCopyLabel
    ? () => {
        if (props.onOpenWorkspaceCopy) {
          props.onOpenWorkspaceCopy(projected.delegation);
          return;
        }
        if (projected.delegation.workItem.projectId) {
          spaceStore.openResourceInTemporaryLayer(
            {
              kind: "git",
              projectId: projected.delegation.workItem.projectId,
            },
            ...(projected.identity.workspaceCopyLabel
              ? [{ label: projected.identity.workspaceCopyLabel }]
              : []),
          );
        }
      }
    : undefined;

  const handleOpenArtifact = (artifactId: string) => {
    const work = projected.delegation.workItem;
    // Publication verifies content at delivery; a source revision isn't permission to open
    // today's same-named file in the main checkout (the Worker can use an isolated copy).
    const source = work.artifacts.find(
      (entry) => `${entry.sourceId}@${entry.revision}` === artifactId,
    );
    if (!source || loadStatus !== "ready") {
      setActionError(gt("Delivery record unavailable."));
      return;
    }
    if (props.onOpenArtifact) {
      props.onOpenArtifact(artifactId);
      return;
    }
    const opened = spaceStore.openResourceInTemporaryLayer({
      kind: "artifact",
      artifactId,
      sourceId: source.sourceId,
      revision: source.revision,
      workItemId: work.workItemId,
    });
    if (!opened) setActionError(gt("Delivery record unavailable."));
  };

  const requestsWithSubmitting = projected.requests.map((request) =>
    submittingRequestIds.has(request.id) ? { ...request, submitting: true } : request,
  );

  const workCanAcceptAnswers =
    projected.delegation.currentAttempt != null &&
    projected.delegation.currentAttempt.phase !== "result_committed" &&
    ["open", "running", "waiting"].includes(projected.delegation.workItem.status);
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
      {...(projected.traceSummary ? { traceSummary: projected.traceSummary } : {})}
      {...(projected.steps.length > 0 ? { steps: projected.steps } : {})}
      {...(requestsWithSubmitting.length > 0 ? { requests: requestsWithSubmitting } : {})}
      {...(props.dispatchCommand
        ? {
            onAnswerQuestion: workCanAcceptAnswers
              ? (requestId, answer) => handleAnswerOrOverrideQuestion(requestId, answer, "answer")
              : undefined,
            onOverrideQuestion: workCanAcceptAnswers
              ? (requestId, answer) => handleAnswerOrOverrideQuestion(requestId, answer, "override")
              : undefined,
            onApproveRequest: (requestId) => handleApprovalDecision(requestId, true),
            onDenyRequest: (requestId) => handleApprovalDecision(requestId, false),
          }
        : {})}
      {...(projected.result ? { result: projected.result } : {})}
      {...(handleOpenWorkspaceCopy ? { onOpenWorkspaceCopy: handleOpenWorkspaceCopy } : {})}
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

export function ConnectedWorkerLayerView(props: ConnectedWorkerLayerViewProps) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId =
    props.environmentId === undefined ? primaryEnvironmentId : props.environmentId;
  const domain = useExodusDomainProjection(environmentId);
  const physicalResource = useExodusPhysicalResource(environmentId);
  const dispatchExodus = useExodusDispatchCommand({ reportFailure: false });

  const workItem = domain.state.workItems[props.workItemId];
  const currentAttempt =
    workItem && workItem.currentAttemptId !== null
      ? (domain.state.workAttempts[workItem.currentAttemptId] ?? null)
      : null;
  const childThreadState = useEnvironmentThread(
    environmentId,
    currentAttempt?.childThreadId ?? null,
  );
  const childThreadProjection = Option.getOrNull(childThreadState.data);

  const threadDetail: WorkerThreadDetailInput | undefined = childThreadProjection
    ? {
        messages: childThreadProjection.messages,
        turnItems: childThreadProjection.turnItems,
        runtimeRequests: childThreadProjection.runtimeRequests,
        model: childThreadProjection.thread.modelSelection.model,
        branch: childThreadProjection.thread.branch,
        worktreePath: childThreadProjection.thread.worktreePath,
      }
    : undefined;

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

  const status =
    domain.status === "error" ? "error" : domain.status !== "ready" ? "loading" : "ready";

  return (
    <WorkerLayerSurface
      key={environmentId}
      domainState={domain.state}
      workItemId={props.workItemId}
      status={status}
      physicalResourceWait={physicalResource.waitSummary}
      physicalResourceAdmission={physicalResource.admission.state}
      threadDetail={threadDetail}
      interactionStore={props.interactionStore}
      spaceStore={props.spaceStore}
      dispatchCommand={dispatchCommand}
      onBack={props.onBack}
      onOpenWorkspaceCopy={props.onOpenWorkspaceCopy}
      onOpenArtifact={props.onOpenArtifact}
    />
  );
}

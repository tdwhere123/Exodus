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
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import { usePrimaryEnvironmentId } from "~/state/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusPhysicalResource,
} from "~/state/exodus";
import { useEnvironmentThread } from "~/state/threads";
import { ArrowBendUpLeft, Clock, Cpu, WarningCircle } from "~/ui/icons";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "~/ui/layout/alert";
import { Skeleton } from "~/ui/layout/skeleton";
import { Button } from "~/ui/primitives/button";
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
import "./connected-worker.css";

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
    | Pick<InteractionTargetStore, "getActiveTarget" | "getDraft" | "setDraftText">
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
  const unviewedDelivery = projected?.unviewedDelivery ?? null;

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
    return (
      <section data-slot="connected-worker-layer" aria-busy="true">
        <div data-slot="connected-worker-state-header">
          <Button size="sm" variant="ghost" onClick={handleBack}>
            <ArrowBendUpLeft size={14} aria-hidden="true" />
            <T>Back to origin</T>
          </Button>
        </div>
        <div data-slot="connected-worker-state" role="status">
          <T>Loading Worker details…</T>
          <Skeleton className="h-16 w-full" />
        </div>
      </section>
    );
  }

  if (loadStatus === "error") {
    return (
      <section data-slot="connected-worker-layer">
        <div data-slot="connected-worker-state-header">
          <Button size="sm" variant="ghost" onClick={handleBack}>
            <ArrowBendUpLeft size={14} aria-hidden="true" />
            <T>Back to origin</T>
          </Button>
        </div>
        <div data-slot="connected-worker-state" role="alert">
          <T>Unable to load this Worker right now.</T>
        </div>
      </section>
    );
  }

  if (!projected) {
    return (
      <section data-slot="connected-worker-layer">
        <div data-slot="connected-worker-state-header">
          <Button size="sm" variant="ghost" onClick={handleBack}>
            <ArrowBendUpLeft size={14} aria-hidden="true" />
            <T>Back to origin</T>
          </Button>
        </div>
        <div data-slot="connected-worker-state">
          <T>This Worker is no longer available.</T>
        </div>
      </section>
    );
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
    answer: string,
    mode: "answer" | "override",
  ) => {
    const attempt = projected.delegation.currentAttempt;
    if (!attempt) return;
    const questionId = projected.questionIdsByRequestId[requestId] ?? requestId;
    const builder =
      mode === "override" ? buildOverrideWorkerQuestionEnvelope : buildAnswerWorkerQuestionEnvelope;
    const envelope = builder({
      workItemId: projected.delegation.id,
      attempt,
      runtimeRequestId: requestId as RuntimeRequestId,
      questionId,
      answer,
      requestId: createRequestId(),
    });
    void runCommand(envelope, requestId);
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
          spaceStore.openResourceInTemporaryLayer({
            kind: "git",
            projectId: projected.delegation.workItem.projectId,
          });
        }
      }
    : undefined;

  const requestsWithSubmitting = projected.requests.map((request) =>
    submittingRequestIds.has(request.id) ? { ...request, submitting: true } : request,
  );

  const needsExternalCancelButton =
    projected.delegation.canCancel &&
    (projected.identity.status === "unknown" || projected.identity.status === "failed");

  const hasBanners = Boolean(
    projected.waitingResourceNotice ||
    projected.unknownOutcomeNotice ||
    actionStatus ||
    actionError ||
    needsExternalCancelButton,
  );

  return (
    <div ref={attachTheme} data-slot="connected-worker-layer">
      {hasBanners && (
        <div data-slot="connected-worker-banners">
          {projected.waitingResourceNotice && (
            <Alert variant="warning" data-slot="worker-resource-wait-notice">
              <Cpu size={16} aria-hidden="true" />
              <AlertTitle>
                <T>Waiting for host physical resources</T>
              </AlertTitle>
              <AlertDescription>{projected.waitingResourceNotice}</AlertDescription>
            </Alert>
          )}
          {projected.unknownOutcomeNotice && (
            <Alert variant="info" data-slot="worker-unknown-outcome-notice">
              <Clock size={16} aria-hidden="true" />
              <AlertTitle>
                <T>Verifying outcome...</T>
              </AlertTitle>
              <AlertDescription>{projected.unknownOutcomeNotice}</AlertDescription>
              {projected.delegation.canCancel && props.dispatchCommand && (
                <AlertAction>
                  <Button size="sm" variant="outline" onClick={handleCancel}>
                    <T>Cancel Worker</T>
                  </Button>
                </AlertAction>
              )}
            </Alert>
          )}
          {!projected.unknownOutcomeNotice &&
            needsExternalCancelButton &&
            props.dispatchCommand && (
              <div data-slot="connected-worker-notice-actions">
                <Button size="sm" variant="outline" onClick={handleCancel}>
                  <T>Cancel Worker</T>
                </Button>
              </div>
            )}
          {actionError && (
            <Alert variant="error">
              <WarningCircle size={16} aria-hidden="true" />
              <AlertDescription>{actionError}</AlertDescription>
            </Alert>
          )}
          {actionStatus && (
            <p data-slot="connected-worker-feedback" role="status">
              {actionStatus}
            </p>
          )}
        </div>
      )}
      <div data-slot="connected-worker-view-host">
        <WorkerReadOnlyView
          {...projected.identity}
          appearance={props.appearance ?? theme.appearance}
          brief={projected.brief}
          onBack={handleBack}
          {...(projected.delegation.canCancel && props.dispatchCommand
            ? { onCancel: handleCancel }
            : {})}
          {...(projected.delegation.canRetry && props.dispatchCommand
            ? { onRetry: handleRetry }
            : {})}
          {...(projected.restrictedReason ? { restrictedReason: projected.restrictedReason } : {})}
          {...(projected.traceSummary ? { traceSummary: projected.traceSummary } : {})}
          {...(projected.steps.length > 0 ? { steps: projected.steps } : {})}
          {...(requestsWithSubmitting.length > 0 ? { requests: requestsWithSubmitting } : {})}
          {...(props.dispatchCommand
            ? {
                onAnswerQuestion: (requestId, answer) =>
                  handleAnswerOrOverrideQuestion(requestId, answer, "answer"),
                onOverrideQuestion: (requestId, answer) =>
                  handleAnswerOrOverrideQuestion(requestId, answer, "override"),
                onApproveRequest: (requestId) => handleApprovalDecision(requestId, true),
                onDenyRequest: (requestId) => handleApprovalDecision(requestId, false),
              }
            : {})}
          {...(projected.result ? { result: projected.result } : {})}
          {...(handleOpenWorkspaceCopy ? { onOpenWorkspaceCopy: handleOpenWorkspaceCopy } : {})}
          {...(props.onOpenArtifact ? { onOpenArtifact: props.onOpenArtifact } : {})}
          onBringIntoConversation={handleBringIntoConversation}
        />
      </div>
    </div>
  );
}

export interface ConnectedWorkerLayerViewProps {
  readonly workItemId: WorkItemId;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly interactionStore?:
    | Pick<InteractionTargetStore, "getActiveTarget" | "getDraft" | "setDraftText">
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
        turnItems: childThreadProjection.turnItems,
        runtimeRequests: childThreadProjection.runtimeRequests,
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

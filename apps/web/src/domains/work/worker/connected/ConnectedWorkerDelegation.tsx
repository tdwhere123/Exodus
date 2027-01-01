import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { WorkerDispatchAnchorL1 } from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type {
  BindingId,
  ConversationId,
  EnvironmentId,
  RequestId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import { useGT, useMessages } from "gt-react";
import { useContext, useEffect, useRef, useState } from "react";

import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { withUiCleanup } from "~/ui/withUiCleanup";
import { SpaceStoreContext, type SpaceStore } from "~/space/spaceStore";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusPassivePhysicalResource,
} from "~/environments/exodus";

import { WorkerDelegationStack } from "../WorkerDelegationStack";
import { useTimelineWorkBatch } from "~/environments/workBatch";
import {
  acknowledgeWorkerUiDeliveredReceipts,
  bringWorkerIntoConversationDraft,
  buildRetryWorkerEnvelope,
  projectWorkerDelegations,
  toWorkerStackItems,
  type ProjectedWorkerDelegation,
  type WorkerThreadDetailInput,
} from "./workerProjection";

export type DispatchWorkerCommand = (
  envelope: CommandEnvelope,
) => Promise<boolean> | boolean | void;

export interface WorkerDelegationSurfaceProps {
  readonly anchors?: readonly Pick<WorkerDispatchAnchorL1, "workItemId">[];
  readonly loading?: boolean;
  readonly errorMessage?: string | undefined;
  readonly domainState: DomainProjectionState;
  readonly conversationId?: ConversationId | undefined;
  readonly bindingId?: BindingId | undefined;
  readonly physicalResourceWait?: PhysicalResourceWaitSummary | null | undefined;
  readonly physicalResourceAdmission?:
    | Pick<PhysicalResourceAdmissionProjectionSnapshotSchema, "operations">
    | null
    | undefined;
  readonly threadDetailsByThreadId?:
    | Readonly<Record<string, WorkerThreadDetailInput | undefined>>
    | undefined;
  readonly defaultExpanded?: boolean | undefined;
  readonly elapsedLabel?: string | undefined;
  readonly nowMs?: number | undefined;
  readonly interactionStore?:
    | (Pick<InteractionTargetStore, "getActiveTarget" | "getDraft" | "setDraftText"> &
        Partial<Pick<InteractionTargetStore, "setDraftSelection">>)
    | undefined;
  readonly spaceStore?: Pick<SpaceStore, "openResourceInTemporaryLayer"> | undefined;
  readonly dispatchCommand?: DispatchWorkerCommand | undefined;
  readonly createRequestId?: (() => RequestId) | undefined;
  readonly onInspectWorker?: ((workItemId: WorkItemId) => void) | undefined;
  readonly onOpenWorkspaceCopy?: ((delegation: ProjectedWorkerDelegation) => void) | undefined;
}

export function WorkerDelegationSurface(props: WorkerDelegationSurfaceProps) {
  const gt = useGT();
  const resolveMessages = useMessages();
  const [feedback, setFeedback] = useState<string | null>(null);
  const pendingRetryIds = useRef(new Set<WorkItemId>());
  const deliveredReceiptKeysRef = useRef<Set<string>>(new Set());

  const interactionStore = props.interactionStore ?? defaultInteractionTargetStore;
  const workspace = useContext(SpaceStoreContext);
  const spaceStore = props.spaceStore ?? workspace;
  const createRequestId = props.createRequestId ?? newExodusRequestId;

  const delegations = projectWorkerDelegations({
    domainState: props.domainState,
    workItemIds: props.anchors && new Set(props.anchors.map((anchor) => anchor.workItemId)),
    ...(props.conversationId === undefined ? {} : { conversationId: props.conversationId }),
    ...(props.bindingId === undefined ? {} : { bindingId: props.bindingId }),
    physicalResourceWait: props.physicalResourceWait,
    physicalResourceAdmission: props.physicalResourceAdmission,
    ...(props.threadDetailsByThreadId === undefined
      ? {}
      : { threadDetailsByThreadId: props.threadDetailsByThreadId }),
    ...(props.nowMs === undefined ? {} : { nowMs: props.nowMs }),
    resolve: resolveMessages,
  });

  const { dispatchCommand } = props;
  const undeliveredDeliveries = delegations.flatMap((delegation) =>
    delegation.needsUiDeliveredReceipt && delegation.latestDelivery !== null
      ? [delegation.latestDelivery]
      : [],
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- sends UI delivery receipts to the server command stream when unacknowledged Worker deliveries render
  useEffect(() => {
    acknowledgeWorkerUiDeliveredReceipts({
      deliveries: undeliveredDeliveries,
      acknowledgedKeys: deliveredReceiptKeysRef.current,
      dispatchCommand,
      createRequestId,
    });
  }, [undeliveredDeliveries, deliveredReceiptKeysRef, dispatchCommand, createRequestId]);

  const handleInspectWorker = (workItemId: WorkItemId) => {
    if (props.onInspectWorker) {
      props.onInspectWorker(workItemId);
      return;
    }
    spaceStore.openResourceInTemporaryLayer({
      kind: "background-work",
      filter: { workItemId },
    });
  };

  const handleBringIntoConversation = (delegation: ProjectedWorkerDelegation) => {
    const result = bringWorkerIntoConversationDraft(interactionStore, {
      workItemId: delegation.id,
      title: delegation.row.title,
      responsibleBotName: delegation.responsibleBotName,
    });
    setFeedback(
      result.inserted
        ? gt("Added reference to conversation draft.")
        : gt("Select a conversation first to insert a draft reference."),
    );
  };

  const handleRetryWorker = useStableCallback((delegation: ProjectedWorkerDelegation) => {
    if (!dispatchCommand || pendingRetryIds.current.has(delegation.id)) return;
    const envelope = buildRetryWorkerEnvelope(delegation.workItem, createRequestId());
    if (!envelope) return;
    pendingRetryIds.current.add(delegation.id);
    setFeedback(null);
    const reportFailure = () => setFeedback(gt("Could not confirm the Worker action."));
    void withUiCleanup(
      async () => {
        try {
          if ((await dispatchCommand(envelope)) !== true) reportFailure();
        } catch {
          reportFailure();
        }
      },
      () => {
        pendingRetryIds.current.delete(delegation.id);
      },
    );
  });

  const stackItems = toWorkerStackItems(delegations, {
    onInspectWorker: handleInspectWorker,
    onBringIntoConversation: handleBringIntoConversation,
    onRetryWorker: props.dispatchCommand ? handleRetryWorker : undefined,
    onOpenWorkspaceCopy: props.onOpenWorkspaceCopy,
    resolve: resolveMessages,
  });

  const resolvedElapsedLabel = props.elapsedLabel ?? delegations[0]?.elapsedLabel;

  return (
    <WorkerDelegationStack
      workers={stackItems}
      {...(props.defaultExpanded === undefined ? {} : { defaultExpanded: props.defaultExpanded })}
      {...(resolvedElapsedLabel ? { elapsedLabel: resolvedElapsedLabel } : {})}
      feedback={props.loading ? gt("Loading…") : feedback}
      errorMessage={props.errorMessage}
    />
  );
}

export interface ConnectedWorkerDelegationProps {
  readonly anchors: readonly WorkerDispatchAnchorL1[];
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly conversationId?: ConversationId | undefined;
  readonly bindingId?: BindingId | undefined;
  readonly defaultExpanded?: boolean | undefined;
  readonly elapsedLabel?: string | undefined;
  readonly interactionStore?:
    | (Pick<InteractionTargetStore, "getActiveTarget" | "getDraft" | "setDraftText"> &
        Partial<Pick<InteractionTargetStore, "setDraftSelection">>)
    | undefined;
  readonly spaceStore?: Pick<SpaceStore, "openResourceInTemporaryLayer"> | undefined;
  readonly onInspectWorker?: ((workItemId: WorkItemId) => void) | undefined;
  readonly onOpenWorkspaceCopy?: ((delegation: ProjectedWorkerDelegation) => void) | undefined;
}

export function ConnectedWorkerDelegation(props: ConnectedWorkerDelegationProps) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId =
    props.environmentId === undefined ? primaryEnvironmentId : props.environmentId;
  const domain = useExodusDomainProjection(environmentId, [
    "bots",
    "conversations",
    "workRevision",
    "workItems",
    "workAttempts",
    "workDeliveries",
    "bindings",
    "grants",
    "projectGrantRequests",
  ]);
  const conversationId = props.conversationId ?? props.anchors[0]?.conversationId ?? null;
  const exactConversation = props.anchors.every(
    (anchor) => anchor.conversationId === conversationId,
  )
    ? conversationId
    : null;
  const batch = useTimelineWorkBatch(
    environmentId,
    exactConversation,
    props.bindingId,
    props.anchors.map((anchor) => anchor.workItemId),
    domain.state,
    domain.status === "ready",
  );
  const physicalResource = useExodusPassivePhysicalResource(environmentId);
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

  return (
    <WorkerDelegationSurface
      key={batch.scopeKey ?? "pending"}
      domainState={batch.state}
      loading={batch.status === "loading"}
      errorMessage={
        domain.status === "error" || batch.status === "error"
          ? gt("Unable to load delegated Workers.")
          : undefined
      }
      anchors={props.anchors}
      conversationId={props.conversationId}
      bindingId={props.bindingId}
      physicalResourceWait={physicalResource.waitSummary}
      physicalResourceAdmission={physicalResource.admission.state}
      defaultExpanded={props.defaultExpanded}
      elapsedLabel={props.elapsedLabel}
      interactionStore={props.interactionStore}
      spaceStore={props.spaceStore}
      dispatchCommand={
        domain.status === "ready" && batch.status === "ready" ? dispatchCommand : undefined
      }
      onInspectWorker={props.onInspectWorker}
      onOpenWorkspaceCopy={props.onOpenWorkspaceCopy}
    />
  );
}

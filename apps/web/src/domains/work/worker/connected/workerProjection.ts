import type { WorkItemId } from "@exodus/contracts/protocol/identity";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

import type { WorkerStackItem } from "../workerTypes";
import type { ProjectedWorkerDelegation } from "./workerDelegationProjection";

export {
  acknowledgeWorkerUiDeliveredReceipts,
  acknowledgeWorkerUserViewedReceipt,
  bringWorkerIntoConversationDraft,
  buildAnswerWorkerQuestionEnvelope,
  buildCancelWorkerEnvelope,
  buildMarkWorkerUiDeliveredEnvelope,
  buildMarkWorkerUserViewedEnvelope,
  buildOverrideWorkerQuestionEnvelope,
  buildRespondProjectGrantEnvelope,
  buildRespondWorkerApprovalEnvelope,
  buildRetryWorkerEnvelope,
  type WorkerDraftCitationInput,
  type WorkerDraftInsertResult,
} from "./workerCommands";
export {
  describeGlobalHostResourceNotice,
  projectWorkerDelegations,
  type BackgroundWorkDispatcherFilter,
  type BackgroundWorkGroupKey,
  type GlobalHostResourceNotice,
  type ProjectWorkerDelegationsInput,
  type ProjectedWorkerDelegation,
  type WorkerDispatcherKind,
  type WorkerThreadDetailInput,
} from "./workerDelegationProjection";
export {
  groupBackgroundWorkItems,
  type BackgroundWorkBotOption,
  type BackgroundWorkFilterCriteria,
  type GroupedBackgroundWork,
} from "./workerGrouping";
export {
  projectWorkerReadOnlyView,
  type ProjectedWorkerReadOnlyView,
} from "./workerReadOnlyProjection";

export function toWorkerStackItems(
  delegations: ReadonlyArray<ProjectedWorkerDelegation>,
  handlers: {
    readonly onInspectWorker: (workItemId: WorkItemId) => void;
    readonly onBringIntoConversation?:
      | ((delegation: ProjectedWorkerDelegation) => void)
      | undefined;
    readonly onRetryWorker?: ((delegation: ProjectedWorkerDelegation) => void) | undefined;
    readonly onOpenWorkspaceCopy?: ((delegation: ProjectedWorkerDelegation) => void) | undefined;
    readonly resolve?: MessageResolver | undefined;
  },
): ReadonlyArray<WorkerStackItem> {
  const resolve = handlers.resolve ?? m;
  return delegations.map((delegation): WorkerStackItem => {
    let quickActionLabel: string | undefined;
    let onQuickAction: (() => void) | undefined;

    if (delegation.status === "completed" && handlers.onBringIntoConversation) {
      quickActionLabel = resolve(msg("Bring into conversation"));
      onQuickAction = () => handlers.onBringIntoConversation?.(delegation);
    } else if (delegation.canRetry && delegation.status === "failed" && handlers.onRetryWorker) {
      quickActionLabel = resolve(msg("Retry"));
      onQuickAction = () => handlers.onRetryWorker?.(delegation);
    } else if (
      delegation.status === "waiting_approval" ||
      delegation.status === "waiting_question"
    ) {
      quickActionLabel = resolve(msg("View request"));
      onQuickAction = () => handlers.onInspectWorker(delegation.id);
    }

    return {
      id: delegation.id,
      title: delegation.row.title,
      status: delegation.status,
      dispatcherBotId: delegation.dispatcherBotId,
      dispatchedByName: delegation.dispatchedByName,
      responsibleBotName: delegation.responsibleBotName,
      ...(delegation.responsibleBotPortraitSrc
        ? { responsibleBotPortraitSrc: delegation.responsibleBotPortraitSrc }
        : {}),
      ...(delegation.modelLabel ? { modelLabel: delegation.modelLabel } : {}),
      ...(delegation.workspaceCopyLabel
        ? { workspaceCopyLabel: delegation.workspaceCopyLabel }
        : {}),
      ...(delegation.workspaceCopyLabel && delegation.worktreePath && handlers.onOpenWorkspaceCopy
        ? { onOpenWorkspaceCopy: () => handlers.onOpenWorkspaceCopy?.(delegation) }
        : {}),
      onOpenWorker: () => handlers.onInspectWorker(delegation.id),
      ...(delegation.elapsedLabel ? { elapsedLabel: delegation.elapsedLabel } : {}),
      ...(delegation.detail ? { detail: delegation.detail } : {}),
      ...(quickActionLabel && onQuickAction ? { quickActionLabel, onQuickAction } : {}),
    };
  });
}

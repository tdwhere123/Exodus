import type { BotId } from "@exodus/contracts/protocol/identity";
import type { BackgroundWorkFilter } from "@exodus/contracts/protocol/resource-ref";

import type {
  BackgroundWorkDispatcherFilter,
  ProjectedWorkerDelegation,
} from "./workerDelegationProjection";

export interface BackgroundWorkFilterCriteria {
  readonly resourceFilter?: BackgroundWorkFilter | undefined;
  readonly dispatcher?: BackgroundWorkDispatcherFilter | undefined;
  readonly responsibleBotId?: BotId | "all" | undefined;
}

export interface BackgroundWorkBotOption {
  readonly botId: BotId;
  readonly name: string;
  readonly portraitSrc?: string | undefined;
}

export interface GroupedBackgroundWork {
  readonly needsYou: ReadonlyArray<ProjectedWorkerDelegation>;
  readonly running: ReadonlyArray<ProjectedWorkerDelegation>;
  readonly completed: ReadonlyArray<ProjectedWorkerDelegation>;
  readonly bots: ReadonlyArray<BackgroundWorkBotOption>;
  readonly totalCount: number;
  readonly filteredCount: number;
}

export function groupBackgroundWorkItems(
  items: ReadonlyArray<ProjectedWorkerDelegation>,
  criteria: BackgroundWorkFilterCriteria = {},
): GroupedBackgroundWork {
  const botMap = new Map<BotId, BackgroundWorkBotOption>();
  for (const item of items) {
    if (!botMap.has(item.responsibleBotId)) {
      botMap.set(item.responsibleBotId, {
        botId: item.responsibleBotId,
        name: item.responsibleBotName,
        ...(item.responsibleBotPortraitSrc ? { portraitSrc: item.responsibleBotPortraitSrc } : {}),
      });
    }
  }

  const { resourceFilter, dispatcher = "all", responsibleBotId = "all" } = criteria;
  const filtered = items.filter((item) => {
    if (resourceFilter?.workItemId && item.id !== resourceFilter.workItemId) return false;
    if (
      resourceFilter?.responsibleBotId &&
      item.responsibleBotId !== resourceFilter.responsibleBotId
    ) {
      return false;
    }
    if (
      resourceFilter?.originConversationId &&
      item.row.originConversationId !== resourceFilter.originConversationId
    ) {
      return false;
    }
    if (resourceFilter?.projectId && item.workItem.projectId !== resourceFilter.projectId) {
      return false;
    }
    if (resourceFilter?.status && item.workItem.status !== resourceFilter.status) return false;
    if (dispatcher !== "all" && item.dispatcherKind !== dispatcher) return false;
    if (responsibleBotId !== "all" && item.responsibleBotId !== responsibleBotId) return false;
    return true;
  });

  const needsYou: ProjectedWorkerDelegation[] = [];
  const running: ProjectedWorkerDelegation[] = [];
  const completed: ProjectedWorkerDelegation[] = [];

  for (const item of filtered) {
    if (item.group === "needs_you") needsYou.push(item);
    else if (item.group === "running") running.push(item);
    else completed.push(item);
  }

  return {
    needsYou,
    running,
    completed,
    bots: [...botMap.values()].sort((left, right) => left.name.localeCompare(right.name)),
    totalCount: items.length,
    filteredCount: filtered.length,
  };
}

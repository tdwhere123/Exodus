import type { WorkHistoryView } from "../history/workHistoryQuery";
import {
  projectWorkerDelegations,
  type GroupedBackgroundWork,
  type ProjectedWorkerDelegation,
  type ProjectWorkerDelegationsInput,
} from "../worker/connected/workerProjection";

/** Keep live groups owned by their current projection. Only the Completed group is page-backed. */
export function applyWorkHistory(
  grouped: GroupedBackgroundWork,
  history: WorkHistoryView | null,
  input: ProjectWorkerDelegationsInput,
): GroupedBackgroundWork {
  if (history === null) return grouped;
  const page = history.page;
  if (!page) return { ...grouped, completed: [] };
  const workItems = Object.fromEntries(
    page.items.map((item) => [item.workItem.workItemId, item.workItem] as const),
  );
  const workAttempts = Object.fromEntries(
    page.items.flatMap(({ currentAttempt }) =>
      currentAttempt ? [[currentAttempt.attemptId, currentAttempt] as const] : [],
    ),
  );
  const workDeliveries = Object.fromEntries(
    page.items.flatMap(({ latestDelivery }) =>
      latestDelivery ? [[latestDelivery.deliveryId, latestDelivery] as const] : [],
    ),
  );
  const bindings = Object.fromEntries(
    page.items.flatMap(({ workerBinding }) =>
      workerBinding ? [[workerBinding.bindingId, workerBinding] as const] : [],
    ),
  );
  const projected = new Map(
    projectWorkerDelegations({
      ...input,
      domainState: { ...input.domainState, workItems, workAttempts, workDeliveries, bindings },
    }).map((row) => [row.id, row]),
  );
  // Keep the server keyset order, including the stable ordering of equal timestamps.
  const completed = page.items.flatMap(({ workItem }): ProjectedWorkerDelegation[] => {
    const row = projected.get(workItem.workItemId);
    return row ? [row] : [];
  });
  const bots = page.responsibleBotIds.map(
    (botId) =>
      grouped.bots.find((bot) => bot.botId === botId) ?? {
        botId,
        name: input.domainState.bots[botId]?.name ?? botId,
      },
  );
  return {
    ...grouped,
    completed,
    totalCount: page.totalCount,
    filteredCount: page.filteredCount,
    bots: bots.toSorted((left, right) => left.name.localeCompare(right.name)),
  };
}

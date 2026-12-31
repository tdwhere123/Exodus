import { useAtomValue } from "@effect/atom-react";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { createWorkHistoryQuery } from "@exodus/client-runtime/work";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  WorkDetailFound,
  WorkHistoryCursor,
  WorkHistoryRequest,
  WorkHistoryResponse,
} from "@exodus/contracts/work";
import { Atom } from "effect/reactivity";
import { useEffect, useEffectEvent, useState } from "react";
import { environmentCatalog } from "~/connection/catalog";
import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentSession, useEnvironmentScope } from "~/environments/access";
import { useAtomCommand } from "~/rpc/atomHooks";
import { matchingWorkDetail } from "../worker/connected/workDetail";

const readHistory = createWorkHistoryQuery(connectionAtomRuntime);
const IDLE_SESSION = Atom.make(null);
const IDLE_GENERATION = Atom.make(0);
type Page = Extract<WorkHistoryResponse, { kind: "page" }>;
/** UI-visible chain of confirmed page rows; counts remain the actual server snapshot. */
type WorkHistoryCriteria = Omit<WorkHistoryRequest, "cursor">;
type Phase = "loading" | "loading_more" | "ready" | "error";
interface QueryIdentity {
  readonly key: string | null;
  readonly bridge: readonly unknown[];
}
interface HistoryState {
  readonly identity: QueryIdentity;
  readonly page: Page | null;
  readonly cursor: WorkHistoryCursor | null;
  readonly phase: Phase;
}
export interface WorkHistoryView {
  readonly page: Page | null;
  readonly phase: Phase;
  readonly loadMore: () => void;
  readonly canRetry: boolean;
  readonly retry: () => void;
}

function sameIdentity(left: QueryIdentity, right: QueryIdentity) {
  return (
    left.key === right.key &&
    left.bridge.length === right.bridge.length &&
    left.bridge.every((value, index) => value === right.bridge[index])
  );
}

function initial(identity: QueryIdentity): HistoryState {
  return { identity, page: null, cursor: null, phase: "loading" };
}

function matchesRequest(item: WorkDetailFound, input: WorkHistoryCriteria) {
  const { workItem } = item;
  const filter = input.filter;
  return (
    matchingWorkDetail(workItem.workItemId, item) !== null &&
    (workItem.status === "completed" || workItem.status === "cancelled") &&
    (!filter?.workItemId || filter.workItemId === workItem.workItemId) &&
    (!filter?.responsibleBotId || filter.responsibleBotId === workItem.responsibleBotId) &&
    (!filter?.originConversationId ||
      filter.originConversationId === workItem.origin.conversationId) &&
    (!filter?.projectId || filter.projectId === workItem.projectId) &&
    (!filter?.status || filter.status === workItem.status) &&
    (input.dispatcher === "all" || input.dispatcher === workItem.origin.initiator.kind) &&
    (!input.responsibleBotId || input.responsibleBotId === workItem.responsibleBotId)
  );
}

function sameCounts(left: Page, right: Page) {
  return (
    left.totalCount === right.totalCount &&
    left.filteredCount === right.filteredCount &&
    left.completedCount === right.completedCount &&
    left.responsibleBotIds.length === right.responsibleBotIds.length &&
    left.responsibleBotIds.every((id, index) => id === right.responsibleBotIds[index])
  );
}

function acceptPage(
  current: HistoryState,
  input: WorkHistoryCriteria,
  response: WorkHistoryResponse,
): HistoryState {
  if (response.kind !== "page") {
    if (response.kind === "denied" || current.cursor === null)
      return { ...initial(current.identity), phase: "error" };
    return initial(current.identity);
  }
  if (
    current.cursor !== null &&
    current.page &&
    (!sameCounts(current.page, response) || response.asOfSequence < current.page.asOfSequence)
  )
    return initial(current.identity);
  const items = [
    ...(current.cursor === null ? [] : (current.page?.items ?? [])),
    ...response.items,
  ];
  const distinct = new Set(items.map((item) => item.workItem.workItemId));
  if (
    response.items.length > input.limit ||
    response.items.some((item) => !matchesRequest(item, input)) ||
    response.completedCount > response.filteredCount ||
    response.filteredCount > response.totalCount ||
    distinct.size !== items.length ||
    items.length > response.completedCount ||
    (response.nextCursor === null
      ? items.length !== response.completedCount
      : items.length >= response.completedCount ||
        response.items.length === 0 ||
        response.nextCursor === current.cursor)
  )
    return { ...initial(current.identity), phase: "error" };
  return { ...current, page: { ...response, items }, cursor: null, phase: "ready" };
}

/** Only the open list owns its page chain. A changed Host/subject/filter or actual Work
 * projection revision discards that chain; never preserve an old page across revocation. */
export function useWorkHistory(
  environmentId: EnvironmentId | null,
  enabled: boolean,
  input: WorkHistoryCriteria,
  state: DomainProjectionState,
): WorkHistoryView | null {
  const session = useAtomValue(
    environmentId ? environmentSession.verifiedSessionAtom(environmentId) : IDLE_SESSION,
  );
  const generation = useAtomValue(
    environmentId ? environmentCatalog.sessionGenerationAtom(environmentId) : IDLE_GENERATION,
  );
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const allowed =
    enabled &&
    environmentId !== null &&
    canRead &&
    session !== null &&
    session !== "unauthenticated" &&
    session.localSubjectId !== undefined &&
    !state.replaying &&
    state.resync === null &&
    state.pendingSnapshot === null;
  const identity: QueryIdentity = {
    key: allowed
      ? JSON.stringify([environmentId, session.localSubjectId, generation, input])
      : null,
    // Current bridge is the same data that drives the hot sections; no token/ordinary thread event invalidation.
    bridge: allowed
      ? [
          state.workRevision,
          state.workItems,
          state.workAttempts,
          state.workDeliveries,
          state.bindings,
          state.bots,
          state.conversations,
          state.projectGrantRequests,
          state.cursor?.streamId,
        ]
      : [],
  };
  const [query, setQuery] = useState<HistoryState>(() => initial(identity));
  const current = sameIdentity(query.identity, identity) ? query : initial(identity);
  if (current !== query) setQuery(current);
  const request = useAtomCommand(readHistory, { reportFailure: false });
  const load = useEffectEvent(
    (host: EnvironmentId, cursor: WorkHistoryCursor | null, signal: AbortSignal) =>
      request(
        { environmentId: host, input: { ...input, ...(cursor === null ? {} : { cursor }) } },
        { signal },
      ),
  );
  const finishPage = useEffectEvent((current: HistoryState, value: WorkHistoryResponse | null) =>
    setQuery((previous) =>
      previous !== current
        ? previous
        : value === null
          ? { ...current, phase: "error" }
          : acceptPage(current, input, value),
    ),
  );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the visible list owns one abortable cursor page; scope or actual history revision invalidates the page chain.
  useEffect(() => {
    if (
      !environmentId ||
      current.identity.key === null ||
      (current.phase !== "loading" && current.phase !== "loading_more")
    )
      return;
    const controller = new AbortController();
    const finish = (value: WorkHistoryResponse | null) => {
      if (controller.signal.aborted) return;
      finishPage(current, value);
    };
    void load(environmentId, current.cursor, controller.signal)
      .then((result) => finish(result._tag === "Success" ? result.value : null))
      .catch(() => finish(null));
    return () => controller.abort();
  }, [environmentId, current]);
  if (!enabled) return null;
  const denied =
    environmentId === null ||
    session === "unauthenticated" ||
    (session !== null && (!canRead || session.localSubjectId === undefined));
  return {
    page: denied ? null : current.page,
    phase: denied ? "error" : current.phase,
    canRetry: !denied && current.identity.key !== null,
    loadMore: () => {
      if (current.phase === "ready" && current.page?.nextCursor)
        setQuery({ ...current, cursor: current.page.nextCursor, phase: "loading_more" });
    },
    retry: () => {
      if (current.phase === "error")
        setQuery({ ...current, phase: current.cursor === null ? "loading" : "loading_more" });
    },
  };
}

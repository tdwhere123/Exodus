import { useAtomValue } from "@effect/atom-react";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { createWorkBatchQuery, matchingWorkDetail } from "@exodus/client-runtime/work";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import type {
  BindingId,
  ConversationId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import {
  WORK_BATCH_LIMIT,
  type ProjectWorkBatchRequest,
  type TimelineWorkBatchRequest,
  type WorkBatchRequest,
  type WorkBatchResponse,
  type WorkDetailFound,
} from "@exodus/contracts/work";
import { Atom } from "effect/reactivity";
import { useEffect, useEffectEvent, useState } from "react";
import { environmentCatalog } from "~/connection/catalog";
import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentSession, useEnvironmentScope } from "~/environments/access";
import { useAtomCommand } from "~/rpc/atomHooks";

const readBatch = createWorkBatchQuery(connectionAtomRuntime);
const IDLE_SESSION = Atom.make(null);
const IDLE_GENERATION = Atom.make(0);
type TimelineInput = Omit<TimelineWorkBatchRequest, "asOfSequence">;
type ProjectInput = Omit<ProjectWorkBatchRequest, "asOfSequence">;
type BatchInput = TimelineInput | ProjectInput;
type BatchResult =
  | {
      readonly kind: "ready";
      readonly items: readonly WorkDetailFound[];
      readonly nonWorkerThreadIds?: readonly ThreadId[];
    }
  | { readonly kind: "error" | "stale" };
type BatchRead = (
  input: WorkBatchRequest,
  signal: AbortSignal,
) => Promise<WorkBatchResponse | null>;

function validTimelineRows(items: readonly WorkDetailFound[], input: TimelineInput) {
  const requested = new Set(input.workItemIds);
  const seen = new Set<WorkItemId>();
  return items.every((item) => {
    const { workItem } = item;
    const id = workItem.workItemId;
    const valid =
      requested.has(id) &&
      !seen.has(id) &&
      matchingWorkDetail(id, item) !== null &&
      workItem.origin.conversationId === input.conversationId &&
      (input.bindingId === undefined || workItem.origin.bindingId === input.bindingId);
    seen.add(id);
    return valid;
  });
}

function validProjectRows(
  input: ProjectInput,
  items: readonly WorkDetailFound[],
  nonWorkers: readonly ThreadId[],
) {
  const requested = new Set(input.childThreadIds);
  const seen = new Set<ThreadId>();
  const workIds = new Set<WorkItemId>();
  return (
    items.every((item) => {
      const { workItem, currentAttempt, workerBinding } = item;
      if (
        !currentAttempt ||
        !workerBinding ||
        matchingWorkDetail(workItem.workItemId, item) === null
      )
        return false;
      const thread = currentAttempt.childThreadId;
      const valid =
        requested.has(thread) &&
        !seen.has(thread) &&
        !workIds.has(workItem.workItemId) &&
        (workItem.projectId === input.projectId || workerBinding.projectId === input.projectId) &&
        (workItem.targetEnvironmentId ?? "local") === "local" &&
        (currentAttempt.targetEnvironmentId ?? "local") === "local" &&
        workItem.remoteProjectId == null &&
        currentAttempt.remoteProjectId == null;
      seen.add(thread);
      workIds.add(workItem.workItemId);
      return valid;
    }) &&
    nonWorkers.every((id) => {
      const valid = requested.has(id) && !seen.has(id);
      seen.add(id);
      return valid;
    })
  );
}

function chunkIds<T>(ids: readonly T[]) {
  const unique = [...new Set(ids)];
  const chunks: T[][] = [];
  for (let offset = 0; offset < unique.length; offset += WORK_BATCH_LIMIT)
    chunks.push(unique.slice(offset, offset + WORK_BATCH_LIMIT));
  return chunks;
}
function batchInputs(input: BatchInput): readonly BatchInput[] {
  return "workItemIds" in input
    ? chunkIds(input.workItemIds).map((workItemIds) => ({ ...input, workItemIds }))
    : chunkIds(input.childThreadIds).map((childThreadIds) => ({ ...input, childThreadIds }));
}

/** One complete, revision-consistent metadata read across bounded transport batches. */
async function readScopedWorkBatch(
  input: BatchInput,
  read: BatchRead,
  signal: AbortSignal,
): Promise<BatchResult> {
  const queries = batchInputs(input);
  for (let retry = 0; retry < 2; retry++) {
    let sequence: number | undefined;
    const items: WorkDetailFound[] = [];
    const nonWorkerThreadIds: ThreadId[] = [];
    const seenWork = new Set<WorkItemId>();
    let stale = false;
    for (const query of queries) {
      if (signal.aborted) return { kind: "error" };
      const response = await read(
        { ...query, ...(sequence === undefined ? {} : { asOfSequence: sequence }) },
        signal,
      );
      if (signal.aborted || response === null || response.kind === "denied")
        return { kind: "error" };
      if (response.kind === "stale") {
        stale = true;
        break;
      }
      if ("workItemIds" in query) {
        if (response.kind !== "rows" || !validTimelineRows(response.items, query))
          return { kind: "error" };
      } else {
        if (
          response.kind !== "worktree_rows" ||
          !validProjectRows(query, response.items, response.nonWorkerThreadIds)
        )
          return { kind: "error" };
        nonWorkerThreadIds.push(...response.nonWorkerThreadIds);
      }
      if (sequence !== undefined && response.asOfSequence < sequence) return { kind: "error" };
      if (response.items.some(({ workItem }) => seenWork.has(workItem.workItemId)))
        return { kind: "error" };
      response.items.forEach(({ workItem }) => seenWork.add(workItem.workItemId));
      sequence ??= response.asOfSequence;
      items.push(...response.items);
    }
    if (!stale)
      return { kind: "ready", items, ...("childThreadIds" in input ? { nonWorkerThreadIds } : {}) };
  }
  return { kind: "stale" };
}

export const readTimelineWorkBatch = (input: TimelineInput, read: BatchRead, signal: AbortSignal) =>
  readScopedWorkBatch(input, read, signal);
export const readProjectWorktreeBatch = (
  input: ProjectInput,
  read: BatchRead,
  signal: AbortSignal,
) => readScopedWorkBatch(input, read, signal);

function projectBatch(
  state: DomainProjectionState,
  items: readonly WorkDetailFound[],
): DomainProjectionState {
  return {
    ...state,
    workItems: Object.fromEntries(items.map(({ workItem }) => [workItem.workItemId, workItem])),
    workAttempts: Object.fromEntries(
      items.flatMap(({ currentAttempt }) =>
        currentAttempt ? [[currentAttempt.attemptId, currentAttempt]] : [],
      ),
    ),
    workDeliveries: Object.fromEntries(
      items.flatMap(({ latestDelivery }) =>
        latestDelivery ? [[latestDelivery.deliveryId, latestDelivery]] : [],
      ),
    ),
    bindings: Object.fromEntries(
      items.flatMap(({ workerBinding }) =>
        workerBinding ? [[workerBinding.bindingId, workerBinding]] : [],
      ),
    ),
  };
}
type Identity = { readonly key: string | null; readonly bridge: readonly unknown[] };
type Answer = { readonly identity: Identity; readonly result: BatchResult | null };
const sameIdentity = (a: Identity, b: Identity) =>
  a.key === b.key &&
  a.bridge.length === b.bridge.length &&
  a.bridge.every((value, i) => value === b.bridge[i]);

function useScopedWorkBatch(
  environmentId: EnvironmentId | null,
  input: BatchInput | null,
  state: DomainProjectionState,
  enabled: boolean,
  witness: string | null,
) {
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
    input !== null &&
    canRead &&
    session !== null &&
    session !== "unauthenticated" &&
    session.localSubjectId !== undefined &&
    !state.replaying &&
    state.resync === null &&
    state.pendingSnapshot === null;
  const identity: Identity = {
    key: allowed
      ? JSON.stringify([environmentId, session.localSubjectId, generation, input, witness])
      : null,
    bridge: allowed
      ? [
          state.workRevision,
          state.workItems,
          state.workAttempts,
          state.workDeliveries,
          state.bots,
          state.bindings,
          state.conversations,
          state.grants,
          state.projectGrantRequests,
          state.cursor?.streamId,
        ]
      : [],
  };
  const [query, setQuery] = useState<Answer>(() => ({ identity, result: null }));
  const current = sameIdentity(query.identity, identity) ? query : { identity, result: null };
  if (current !== query) setQuery(current);
  const command = useAtomCommand(readBatch, { reportFailure: false });
  const load = useEffectEvent((host: EnvironmentId, signal: AbortSignal) =>
    input === null
      ? Promise.resolve({ kind: "error" } as const)
      : readScopedWorkBatch(
          input,
          async (input, signal) => {
            const result = await command({ environmentId: host, input }, { signal });
            return result._tag === "Success" ? result.value : null;
          },
          signal,
        ),
  );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- exact metadata is owned by this visible Host/scope/revision and aborted on scope change.
  useEffect(() => {
    if (current.identity.key === null || !environmentId || current.result !== null) return;
    const controller = new AbortController();
    const finish = (result: BatchResult) => {
      if (!controller.signal.aborted)
        setQuery((previous) => (previous === current ? { ...current, result } : previous));
    };
    void load(environmentId, controller.signal)
      .then(finish)
      .catch(() => finish({ kind: "error" }));
    return () => controller.abort();
  }, [current, environmentId]);
  const denied =
    environmentId === null ||
    session === "unauthenticated" ||
    (session !== null && (!canRead || session.localSubjectId === undefined));
  const result = denied || !enabled ? null : current.result;
  const status =
    input === null
      ? "ready"
      : denied
        ? "error"
        : result === null
          ? "loading"
          : result.kind === "ready"
            ? "ready"
            : "error";
  return { result, status, scopeKey: denied ? null : identity.key };
}

export function useTimelineWorkBatch(
  environmentId: EnvironmentId | null,
  conversationId: ConversationId | null,
  bindingId: BindingId | undefined,
  workItemIds: readonly WorkItemId[],
  state: DomainProjectionState,
  enabled: boolean,
) {
  const input =
    conversationId !== null && workItemIds.length > 0
      ? {
          conversationId,
          ...(bindingId === undefined ? {} : { bindingId }),
          workItemIds: [...new Set(workItemIds)].sort(),
        }
      : null;
  const { result, status, scopeKey } = useScopedWorkBatch(
    environmentId,
    input,
    state,
    enabled,
    null,
  );
  return {
    state: projectBatch(state, result?.kind === "ready" ? result.items : []),
    status: conversationId === null && workItemIds.length > 0 ? "error" : status,
    scopeKey,
  };
}

export function useProjectWorktreeBatch(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
  childThreadIds: readonly ThreadId[],
  state: DomainProjectionState,
  enabled: boolean,
  witness: string | null,
) {
  const input =
    projectId !== null && childThreadIds.length > 0
      ? { projectId, childThreadIds: [...new Set(childThreadIds)].sort() }
      : null;
  const { result, status, scopeKey } = useScopedWorkBatch(
    environmentId,
    input,
    state,
    enabled,
    witness,
  );
  return {
    items: result?.kind === "ready" ? result.items : [],
    nonWorkerThreadIds: result?.kind === "ready" ? (result.nonWorkerThreadIds ?? []) : [],
    status,
    scopeKey,
  };
}

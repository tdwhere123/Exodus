import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import type { EnvironmentId, WorkItemId } from "@exodus/contracts/protocol/identity";
import type { WorkDetailResponse } from "@exodus/contracts/work";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  createWorkDetailQuery,
  matchingWorkDetail,
  selectCurrentWorkAttempt,
  selectLatestWorkDeliveryForItem,
} from "@exodus/client-runtime/work";
import { Atom } from "effect/reactivity";
import { useEffect, useEffectEvent, useState } from "react";
import { environmentCatalog } from "~/connection/catalog";
import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentSession, useEnvironmentScope } from "~/environments/access";
import { useAtomCommand } from "~/rpc/atomHooks";

const readWorkDetail = createWorkDetailQuery(connectionAtomRuntime);
const IDLE_SESSION = Atom.make(null);
const IDLE_GENERATION = Atom.make(0);
type ViewStatus = "loading" | "ready" | "error";

export { matchingWorkDetail };

/** Existing Worker selectors see one exact canonical item, never stale siblings or another Host's history. */
function projectSelectedWorkDetail(
  state: DomainProjectionState,
  workItemId: WorkItemId | null,
  detail: WorkDetailResponse | null,
): DomainProjectionState {
  const found = matchingWorkDetail(workItemId, detail);
  const attempt = found?.currentAttempt;
  const delivery = found?.latestDelivery;
  const binding = found?.workerBinding;
  return {
    ...state,
    workItems: found ? { [found.workItem.workItemId]: found.workItem } : {},
    workAttempts: attempt ? { [attempt.attemptId]: attempt } : {},
    workDeliveries: delivery ? { [delivery.deliveryId]: delivery } : {},
    bindings: binding ? { [binding.bindingId]: binding } : {},
  };
}

export function useSelectedWorkDetail(
  environmentId: EnvironmentId | null,
  workItemId: WorkItemId | null,
  state: DomainProjectionState,
): {
  readonly state: DomainProjectionState;
  readonly status: ViewStatus;
  readonly scopeKey: string | null;
} {
  const session = useAtomValue(
    environmentId ? environmentSession.verifiedSessionAtom(environmentId) : IDLE_SESSION,
  );
  const generation = useAtomValue(
    environmentId ? environmentCatalog.sessionGenerationAtom(environmentId) : IDLE_GENERATION,
  );
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const allowed =
    environmentId !== null &&
    workItemId !== null &&
    canRead &&
    !state.replaying &&
    state.resync === null &&
    state.pendingSnapshot === null &&
    session !== null &&
    session !== "unauthenticated" &&
    session.localSubjectId !== undefined;
  const liveWork = workItemId ? state.workItems[workItemId] : undefined;
  const liveAttempt = workItemId ? selectCurrentWorkAttempt(state, workItemId) : null;
  const liveDelivery = workItemId ? selectLatestWorkDeliveryForItem(state, workItemId) : null;
  const liveBinding = liveAttempt ? state.bindings[liveAttempt.bindingId] : undefined;
  // Local identity includes session generation and all selected live revisions. A request from any
  // older selection, authorization, or connection is never rendered even if it arrives late.
  const scopeKey = allowed
    ? JSON.stringify([environmentId, session.localSubjectId, generation, workItemId])
    : null;
  const key =
    scopeKey !== null
      ? JSON.stringify([
          scopeKey,
          state.workRevision,
          liveWork?.version,
          liveAttempt?.attemptId,
          liveAttempt?.version,
          liveDelivery?.deliveryId,
          liveDelivery?.version,
          liveBinding?.version,
          liveBinding?.status,
          liveBinding?.workLocationCwd,
          state.cursor?.streamId,
        ])
      : null;
  const read = useAtomCommand(readWorkDetail, { reportFailure: false });
  const [answer, setAnswer] = useState<{
    readonly key: string;
    readonly detail: WorkDetailResponse | null;
  } | null>(null);
  const load = useEffectEvent((host: EnvironmentId, work: WorkItemId, signal: AbortSignal) =>
    read({ environmentId: host, input: { workItemId: work } }, { signal }),
  );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- exact read owned by the selected Work, Host and verified session; abort on departure or live revision change.
  useEffect(() => {
    if (key === null || !environmentId || !workItemId) return;
    const controller = new AbortController();
    void load(environmentId, workItemId, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted)
          setAnswer({ key, detail: result._tag === "Success" ? result.value : null });
      })
      .catch(() => {
        if (!controller.signal.aborted) setAnswer({ key, detail: null });
      });
    return () => controller.abort();
  }, [key, environmentId, workItemId]);
  if (answer !== null && answer.key !== key) setAnswer(null);
  const current = key !== null && answer?.key === key ? answer : null;
  const detail = current?.detail ?? null;
  const found = matchingWorkDetail(workItemId, detail);
  const bot = found ? state.bots[found.workItem.responsibleBotId] : undefined;
  const deleted = bot?.lifecycle === "deleted" || bot?.deletionBarrierAt != null;
  const denied =
    (environmentId === null && workItemId !== null) ||
    deleted ||
    session === "unauthenticated" ||
    (session !== null && (!canRead || session.localSubjectId === undefined));
  const status: ViewStatus =
    workItemId === null
      ? "ready"
      : denied
        ? "error"
        : current === null
          ? "loading"
          : matchingWorkDetail(workItemId, detail) || detail?.kind === "not_found"
            ? "ready"
            : "error";
  return {
    state: projectSelectedWorkDetail(state, workItemId, denied ? null : detail),
    status,
    scopeKey: denied ? null : scopeKey,
  };
}

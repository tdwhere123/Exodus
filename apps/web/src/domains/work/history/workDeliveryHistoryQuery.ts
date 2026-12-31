import { useAtomValue } from "@effect/atom-react";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { createWorkDeliveryHistoryQuery } from "@exodus/client-runtime/work";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  WorkDeliveryHistoryCursor,
  WorkDeliveryHistoryRequest,
  WorkDeliveryHistoryResponse,
  WorkDeliveryHistoryRow,
} from "@exodus/contracts/work";
import { Atom } from "effect/reactivity";
import { useEffect, useEffectEvent, useState } from "react";
import { environmentCatalog } from "~/connection/catalog";
import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentSession, useEnvironmentScope } from "~/environments/access";
import { useAtomCommand } from "~/rpc/atomHooks";

const read = createWorkDeliveryHistoryQuery(connectionAtomRuntime);
const idleSession = Atom.make(null);
const idleGeneration = Atom.make(0);
type Phase = "loading" | "loading_more" | "ready" | "error";
type Identity = { readonly key: string | null; readonly bridge: readonly unknown[] };
type History = {
  readonly identity: Identity;
  readonly rows: readonly WorkDeliveryHistoryRow[];
  readonly cursor: WorkDeliveryHistoryCursor | null;
  readonly nextCursor: WorkDeliveryHistoryCursor | null;
  readonly sequence: number;
  readonly phase: Phase;
};
const sameIdentity = (left: Identity, right: Identity) =>
  left.key === right.key &&
  left.bridge.length === right.bridge.length &&
  left.bridge.every((value, i) => value === right.bridge[i]);
const initial = (identity: Identity): History => ({
  identity,
  rows: [],
  cursor: null,
  nextCursor: null,
  sequence: 0,
  phase: "loading",
});
const compare = (left: WorkDeliveryHistoryRow, right: WorkDeliveryHistoryRow) =>
  right.publishedAt.localeCompare(left.publishedAt) ||
  left.deliveryId.localeCompare(right.deliveryId);
const accept = (
  current: History,
  response: WorkDeliveryHistoryResponse | null,
  request: WorkDeliveryHistoryRequest,
): History => {
  if (response?.kind === "stale_cursor" && current.cursor !== null)
    return initial(current.identity);
  if (!response || response.kind !== "page")
    return { ...initial(current.identity), phase: "error" };
  const rows = [...current.rows, ...response.items];
  if (
    response.items.length > request.limit ||
    response.asOfSequence < current.sequence ||
    response.items.some(
      (row) =>
        (request.botId !== undefined && row.responsibleBotId !== request.botId) ||
        (request.projectId !== undefined && row.projectId !== request.projectId),
    ) ||
    new Set(rows.map((row) => row.deliveryId)).size !== rows.length ||
    rows.some((row, i) => i > 0 && compare(rows[i - 1]!, row) > 0) ||
    (response.nextCursor !== null &&
      (response.items.length === 0 || response.nextCursor === current.cursor))
  )
    return { ...initial(current.identity), phase: "error" };
  return {
    ...current,
    rows,
    cursor: null,
    nextCursor: response.nextCursor,
    sequence: response.asOfSequence,
    phase: "ready",
  };
};

export function useDeliveryHistory(
  environmentId: EnvironmentId | null,
  request: WorkDeliveryHistoryRequest,
  domain: DomainProjectionState,
  ready: boolean,
) {
  const session = useAtomValue(
    environmentId ? environmentSession.verifiedSessionAtom(environmentId) : idleSession,
  );
  const generation = useAtomValue(
    environmentId ? environmentCatalog.sessionGenerationAtom(environmentId) : idleGeneration,
  );
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const allowed =
    environmentId !== null &&
    ready &&
    canRead &&
    session !== null &&
    session !== "unauthenticated" &&
    session.localSubjectId !== undefined &&
    !domain.replaying &&
    domain.resync === null &&
    domain.pendingSnapshot === null;
  const identity: Identity = {
    key: allowed
      ? JSON.stringify([environmentId, session.localSubjectId, generation, request])
      : null,
    bridge: allowed
      ? [
          domain.workItems,
          domain.workAttempts,
          domain.workDeliveries,
          domain.bots,
          domain.conversations,
          domain.bindings,
          domain.projectGrantRequests,
          domain.cursor?.streamId,
          domain.workRevision,
        ]
      : [],
  };
  const [state, setState] = useState<History>(() => initial(identity));
  const current = sameIdentity(state.identity, identity) ? state : initial(identity);
  if (current !== state) setState(current);
  const command = useAtomCommand(read, { reportFailure: false });
  const load = useEffectEvent(
    (host: EnvironmentId, cursor: WorkDeliveryHistoryCursor | null, signal: AbortSignal) =>
      command(
        { environmentId: host, input: { ...request, ...(cursor === null ? {} : { cursor }) } },
        { signal },
      ),
  );
  const finish = useEffectEvent((loading: History, response: WorkDeliveryHistoryResponse | null) =>
    setState((prev) => (prev === loading ? accept(prev, response, request) : prev)),
  );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- The visible authorized history page owns one abortable RPC and invalidates it at a Host/subject/revision change.
  useEffect(() => {
    if (
      !environmentId ||
      current.identity.key === null ||
      (current.phase !== "loading" && current.phase !== "loading_more")
    )
      return;
    const controller = new AbortController();
    const done = (response: WorkDeliveryHistoryResponse | null) => {
      if (!controller.signal.aborted) finish(current, response);
    };
    void load(environmentId, current.cursor, controller.signal)
      .then((result) => done(result._tag === "Success" ? result.value : null))
      .catch(() => done(null));
    return () => controller.abort();
  }, [environmentId, current]);
  return {
    rows: allowed ? current.rows : [],
    phase: current.phase,
    available: allowed,
    canLoadMore: allowed && current.phase === "ready" && current.nextCursor !== null,
    loadMore: () => {
      if (current.phase === "ready" && current.nextCursor !== null)
        setState({ ...current, cursor: current.nextCursor, phase: "loading_more" });
    },
    retry: () => setState(initial(identity)),
  };
}

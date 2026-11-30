import { useAtomValue } from "@effect/atom-react";
import { derivePendingThreadRequests } from "@exodus/client-runtime/execution";
import { selectThreadBindingIndex } from "@exodus/client-runtime/protocol/projection";
import { createEnvironmentRpcCommand } from "@exodus/client-runtime/transport/rpc";
import { ORCHESTRATION_V2_WS_METHODS } from "@exodus/contracts/execution";
import type { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useLocale, useMessages } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { usePrimaryEnvironmentId } from "~/state/environments";
import {
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusObservationProjection,
} from "~/state/exodus";
import { environmentShell } from "~/state/shell";
import { environmentThreadDetails } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  projectAttention,
  type AttentionThread,
  type DispatchAttentionCommand,
} from "./attentionController";

const idleShellAtom = Atom.make(null);

const threadDetailsAtom = Atom.family((key: string) => {
  const [environmentId, ...threadIds] = JSON.parse(key) as [EnvironmentId, ...ThreadId[]];
  return Atom.make((get) => {
    let loading = false;
    let error = false;
    const details = threadIds.map((threadId) => {
      const ref = { environmentId, threadId };
      const status = get(environmentThreadDetails.statusAtom(ref));
      const threadError = get(environmentThreadDetails.errorAtom(ref));
      if (status === "live") return get(environmentThreadDetails.quietThreadAtom(ref))?.projection;
      if (threadError !== null) error = true;
      else if (status !== "deleted") loading = true;
      return undefined;
    });
    return { details, loading, error };
  }).pipe(Atom.setIdleTTL(0));
});

type ThreadDetailsValue =
  ReturnType<typeof threadDetailsAtom> extends Atom.Atom<infer A> ? A : never;
const emptyThreadDetails: ThreadDetailsValue = { details: [], loading: false, error: false };
const noDetailsAtom: Atom.Atom<ThreadDetailsValue> = Atom.make(emptyThreadDetails);

const respondToThreadRequest = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "attention.respondToThreadRequest",
  tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
});

export function useAttentionController(environmentId?: EnvironmentId | null, visible = true) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const target = visible
    ? environmentId === undefined
      ? primaryEnvironmentId
      : environmentId
    : null;
  const domain = useExodusDomainProjection(target);
  const observation = useExodusObservationProjection(target);
  const shell = useAtomValue(
    target === null ? idleShellAtom : environmentShell.stateValueAtom(target),
  );
  const bindings = selectThreadBindingIndex(domain.state);
  const shellSnapshot = shell === null ? null : Option.getOrNull(shell.snapshot);
  const candidates =
    shellSnapshot?.threads.filter(
      (thread) =>
        thread.pendingRuntimeRequest !== null && bindings.get(thread.id)?.status === "valid",
    ) ?? [];
  const { details, loading, error } = useAtomValue(
    target === null || candidates.length === 0
      ? noDetailsAtom
      : threadDetailsAtom(JSON.stringify([target, ...candidates.map((thread) => thread.id)])),
  );
  const locale = useLocale();
  const resolve = useMessages();
  const dispatchExodus = useExodusDispatchCommand({ reportFailure: false });
  const dispatchOrchestration = useAtomCommand(respondToThreadRequest, { reportFailure: false });

  const threads = candidates.flatMap((shellThread, index): AttentionThread[] => {
    const detail = details[index];
    if (!detail) return [];
    const { approvals, userInputs } = derivePendingThreadRequests(detail);
    const sourceItemIds = new Map<string, string>();
    for (const item of detail.turnItems) {
      if (item.type === "approval_request" || item.type === "user_input_request") {
        sourceItemIds.set(item.requestId, item.id);
      }
    }
    return [
      {
        id: shellThread.id,
        title: shellThread.title,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        updatedAt: DateTime.formatIso(shellThread.updatedAt),
        runtimeRequests: detail.runtimeRequests,
        approvals,
        userInputs,
        sourceItemIds,
      },
    ];
  });

  const projection = projectAttention({
    domainState: domain.state,
    observationState: observation.state,
    threads,
    locale,
    resolve,
  });
  const status =
    domain.status === "error" ||
    observation.status === "error" ||
    (shell !== null && Option.isSome(shell.error)) ||
    error
      ? "error"
      : domain.status !== "ready" ||
          observation.status !== "ready" ||
          shell?.status !== "live" ||
          loading
        ? "loading"
        : "ready";

  const dispatch: DispatchAttentionCommand = async (command) => {
    if (target === null || status !== "ready") return false;
    if (command.channel === "orchestration") {
      const result = await dispatchOrchestration({
        environmentId: target,
        input: command.envelope,
      });
      return result._tag === "Success";
    }
    const result = await dispatchExodus(target, command.envelope);
    return (
      result._tag === "Success" &&
      result.value.requestId === command.envelope.requestId &&
      result.value.command === command.envelope.command &&
      result.value.outcome.kind === "success"
    );
  };

  return { projection, status, dispatch } as const;
}

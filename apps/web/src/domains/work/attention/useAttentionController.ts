import { useAtomValue } from "@effect/atom-react";
import { derivePendingThreadRequests } from "@exodus/client-runtime/execution";
import { selectThreadBindingIndex } from "@exodus/client-runtime/protocol/projection";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import {
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import {
  IsoDateTime,
  RuntimeRequestId,
  type EnvironmentId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useLocale, useMessages } from "gt-react";

import { useEnvironment, usePrimaryEnvironmentId } from "~/environments/environments";
import { useProjects } from "~/environments/entities";
import { dispatchOrchestrationCommand } from "~/environments/access";
import {
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusObservationProjection,
} from "~/environments/exodus";
import { environmentShell } from "~/environments/shell";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { serverEnvironment } from "~/environments/server";
import { useEnvironmentScope } from "~/environments/access";
import { environmentThreadDetails } from "~/environments/threads";
import { useAtomCommand } from "~/rpc/atomHooks";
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

export function buildAttentionThread(
  shellThread: Pick<
    OrchestrationV2ThreadShell,
    "id" | "title" | "updatedAt" | "pendingRuntimeRequest"
  >,
  detail: Parameters<typeof derivePendingThreadRequests>[0],
): AttentionThread {
  const { approvals, userInputs } = derivePendingThreadRequests(detail);
  const sourceItemIds = new Map<string, string>();
  let pendingTurnCard:
    | Extract<OrchestrationV2TurnItem, { readonly type: "secret_request" | "link_request" }>
    | undefined;
  const closedTurnCardIds = new Set<string>();

  for (const item of detail.turnItems) {
    if (item.type === "approval_request" || item.type === "user_input_request") {
      sourceItemIds.set(item.requestId, item.id);
    } else if (item.type === "secret_request") {
      const requestId = RuntimeRequestId.make(item.id);
      if (item.secretStatus === "pending") {
        sourceItemIds.set(requestId, item.id);
        if (shellThread.pendingRuntimeRequest?.id === requestId) {
          pendingTurnCard = item;
        }
      } else {
        closedTurnCardIds.add(requestId);
      }
    } else if (item.type === "link_request") {
      const requestId = RuntimeRequestId.make(item.id);
      if (item.linkStatus === "pending") {
        sourceItemIds.set(requestId, item.id);
        if (shellThread.pendingRuntimeRequest?.id === requestId) {
          pendingTurnCard = item;
        }
      } else {
        closedTurnCardIds.add(requestId);
      }
    }
  }

  const pendingReq = shellThread.pendingRuntimeRequest;
  const hasMatchingRuntimeRequest =
    pendingReq !== null &&
    detail.runtimeRequests.some((candidate) => candidate.id === pendingReq.id);

  let runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest> | undefined =
    detail.runtimeRequests;
  let hasPendingUserInput = false;
  let pendingUserInputAt: string | null = null;

  if (
    pendingReq !== null &&
    pendingReq.kind === "user_input" &&
    !hasMatchingRuntimeRequest &&
    !closedTurnCardIds.has(pendingReq.id)
  ) {
    const createdIso = IsoDateTime.make(DateTime.formatIso(pendingReq.createdAt));
    if (pendingTurnCard !== undefined && pendingTurnCard.nodeId !== null) {
      runtimeRequests = [
        ...detail.runtimeRequests,
        {
          id: pendingReq.id,
          nodeId: pendingTurnCard.nodeId,
          providerTurnId: pendingTurnCard.providerTurnId,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "message" },
          createdAt: pendingReq.createdAt,
          resolvedAt: null,
          ...(pendingReq.userOnly ? { escalatedToUserAt: createdIso } : {}),
        },
      ];
    } else if (detail.runtimeRequests.length === 0) {
      runtimeRequests = undefined;
      hasPendingUserInput = true;
      pendingUserInputAt = createdIso;
    }
  }

  return {
    id: shellThread.id,
    title: shellThread.title,
    hasPendingApprovals: false,
    hasPendingUserInput,
    pendingUserInputAt,
    updatedAt: DateTime.formatIso(shellThread.updatedAt),
    ...(runtimeRequests === undefined ? {} : { runtimeRequests }),
    approvals,
    userInputs,
    sourceItemIds,
  };
}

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
  const workflows = useEnvironmentQuery(
    target === null ? null : serverEnvironment.workflowsLive({ environmentId: target, input: {} }),
    resolve,
  );
  const workflowQuestions = workflows.isSuccess ? workflows.data?.questions : undefined;
  const canOperateWorkflows = useEnvironmentScope(target, AuthOrchestrationOperateScope);
  const workflowsConnected = useEnvironment(target)?.connection.phase === "connected";
  const canAnswerWorkflowQuestions = canOperateWorkflows && workflowsConnected;
  const answerWorkflow = useAtomCommand(serverEnvironment.answerWorkflowQuestion, {
    reportFailure: false,
  });
  const dispatchExodus = useExodusDispatchCommand({ reportFailure: false });
  const dispatchOrchestration = useAtomCommand(dispatchOrchestrationCommand, {
    reportFailure: false,
  });

  const threads = candidates.flatMap((shellThread, index): AttentionThread[] => {
    const detail = details[index];
    if (!detail) return [];
    return [buildAttentionThread(shellThread, detail)];
  });

  const projects = useProjects();
  const projectNames = new Map(
    projects
      .filter((project) => project.environmentId === target)
      .map((project) => [project.id, project.title] as const),
  );

  const projection = projectAttention({
    domainState: domain.state,
    observationState: observation.state,
    threads,
    ...(workflowQuestions === undefined ? {} : { workflowQuestions }),
    canAnswerWorkflowQuestions,
    projectNames,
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
    if (command.channel === "workflow") {
      if (
        !canAnswerWorkflowQuestions ||
        !workflowQuestions?.some(
          ({ runId, name }) => runId === command.input.runId && name === command.input.name,
        )
      )
        return false;
      return (
        (await answerWorkflow({ environmentId: target, input: command.input }))._tag === "Success"
      );
    }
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

  return { projection, status, dispatch, environmentId: target } as const;
}

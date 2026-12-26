import { useAtomValue } from "@effect/atom-react";
import { derivePendingThreadRequests } from "@exodus/client-runtime/execution";
import { selectThreadBindingIndex } from "@exodus/client-runtime/protocol/projection";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import { environmentSessionGenerationAtom } from "@exodus/client-runtime/transport/rpc";
import type { ExecutionThreadShell } from "@exodus/contracts/execution";
import type { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { msg, useLocale, useMessages } from "gt-react";

import { useViewAvailability } from "~/space/layout/useViewAvailability";
import { connectionAtomRuntime } from "~/connection/runtime";
import { pendingExtensionRequestsQuery } from "~/domains/environment/observation/observationQueries";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { retryAttentionRequest, useComposerAttention } from "./composerAttention";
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
const idleGeneration = Atom.make(0);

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
  shellThread: Pick<ExecutionThreadShell, "id" | "title" | "updatedAt" | "pendingRuntimeRequest">,
  detail: Parameters<typeof derivePendingThreadRequests>[0],
): AttentionThread {
  const { approvals, userInputs } = derivePendingThreadRequests(detail);
  const sourceItemIds = new Map<string, string>();
  const summary = shellThread.pendingRuntimeRequest;
  let pendingCard = null;
  for (const item of detail.turnItems) {
    if (item.type === "approval_request" || item.type === "user_input_request") {
      sourceItemIds.set(item.requestId, item.id);
    } else if (
      summary?.userOnly &&
      String(summary.id) === item.id &&
      item.nodeId !== null &&
      ((item.type === "secret_request" && item.secretStatus === "pending") ||
        (item.type === "link_request" && item.linkStatus === "pending"))
    ) {
      pendingCard = summary;
      sourceItemIds.set(summary.id, item.id);
    }
  }

  return {
    id: shellThread.id,
    title: shellThread.title,
    updatedAt: DateTime.formatIso(shellThread.updatedAt),
    source: { pendingRuntimeRequest: pendingCard },
    runtimeRequests: detail.runtimeRequests,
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
  const domain = useExodusDomainProjection(target, [
    "bots",
    "bindings",
    "conversations",
    "rooms",
    "roomMembers",
    "projectGrantRequests",
    "workItems",
    "workAttempts",
    "workDeliveries",
    "automationReports",
  ]);
  const observation = useExodusObservationProjection(target, undefined, [
    "subscriptions",
    "cursors",
    "coverageIntervals",
    "events",
    "correlations",
    "rules",
    "deliveries",
    "automationGrants",
  ]);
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
  const workflowView = useViewAvailability("workflow");
  const workflows = useEnvironmentQuery(
    target === null || !workflowView.enabled
      ? null
      : serverEnvironment.workflowsLive({ environmentId: target, input: {} }),
    resolve,
  );
  const workflowQuestions = workflows.isSuccess ? workflows.data?.questions : undefined;
  const canOperateWorkflows = useEnvironmentScope(target, AuthOrchestrationOperateScope);
  const canWriteAccess = useEnvironmentScope(target, AuthAccessWriteScope);
  const workflowsConnected = useEnvironment(target)?.connection.phase === "connected";
  const canManageExtensions = useEnvironmentScope(target, AuthSettingsWriteScope);
  const generation = useAtomValue(
    target ? environmentSessionGenerationAtom(connectionAtomRuntime, target) : idleGeneration,
  );
  const enabled = workflowsConnected && canOperateWorkflows && canManageExtensions;
  const pendingExtensions = useEnvironmentQuery(
    target && generation && enabled
      ? pendingExtensionRequestsQuery({
          environmentId: target,
          input: { environmentId: target, generation },
        })
      : null,
  );
  const extensionRequests =
    target &&
    enabled &&
    pendingExtensions.isSuccess &&
    pendingExtensions.data?.kind === "pendingRequests"
      ? pendingExtensions.data.items.map((request) => ({ ...request, environmentId: target }))
      : [];
  const composerRequests = useComposerAttention(
    defaultInteractionTargetStore,
    workflowsConnected && canOperateWorkflows ? target : null,
    domain.state,
  );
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
    ...(enabled &&
    (!generation ||
      !pendingExtensions.isSuccess ||
      pendingExtensions.data?.kind !== "pendingRequests")
      ? {
          pendingNotice: resolve(
            pendingExtensions.isPending || !generation
              ? msg("Checking installation requests…")
              : msg("Installation requests could not be verified."),
          ),
        }
      : {}),
    extensionRequests,
    composerRequests,
    domainState: domain.state,
    observationState: observation.state,
    threads,
    ...(workflowQuestions === undefined ? {} : { workflowQuestions }),
    canAnswerWorkflowQuestions,
    canDecideHostGrants: canWriteAccess && canOperateWorkflows,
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
    if (command.channel === "composer") {
      if (command.request.environmentId !== target || !canOperateWorkflows) return false;
      return retryAttentionRequest(defaultInteractionTargetStore, command.request, (envelope) =>
        dispatchExodus(target, envelope),
      );
    }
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

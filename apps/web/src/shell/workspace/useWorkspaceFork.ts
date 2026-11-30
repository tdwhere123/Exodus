import {
  makeCreateNativeForkEnvelope,
  selectForkById,
  selectMainBindingForBot,
} from "@exodus/client-runtime/conversation";
import type { EnvironmentThreadState } from "@exodus/client-runtime/execution";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  latestProviderTurnForAttempt,
  type OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { ConversationId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { msg } from "gt-react";
import { useRef } from "react";

import {
  formatBotConfigFailureCause,
  formatCommandReceiptError,
} from "~/domains/relations/bot-config/ConnectedBotConfigModal";
import { m } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadProjection } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { newExodusRequestId, useExodusDispatchCommand } from "~/state/exodus";
import { environmentThreadDetails, useEnvironmentThread } from "~/state/threads";
import { toastManager } from "~/ui/layout/toast";
import { captureWorkspaceFocus } from "./useExodusWorkspaceActions";

const loadForkLayer = () => import("~/domains/conversation/fork/connected/ForkLayerView");

export type OriginThreadLoadState =
  | { readonly status: "unbound" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string | null }
  | { readonly status: "ready"; readonly projection: OrchestrationV2ThreadProjection };

export function resolveOriginThreadLoadState(
  bound: boolean,
  state: EnvironmentThreadState,
): OriginThreadLoadState {
  if (!bound) return { status: "unbound" };
  if (Option.isSome(state.error)) {
    return { status: "error", message: state.error.value };
  }
  if (state.status === "deleted") {
    return { status: "error", message: null };
  }
  if (state.status === "live" && Option.isSome(state.data)) {
    return { status: "ready", projection: state.data.value };
  }
  return { status: "loading" };
}

function latestClosedForkRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "providerTurns" | "providerThreads">,
) {
  return projection.runs
    .toSorted((a, b) => b.ordinal - a.ordinal)
    .find((run) => {
      if (run.status !== "completed" || run.completedAt === null) return false;
      const turn = latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId);
      const session = projection.providerThreads.find(
        (thread) => thread.id === run.providerThreadId,
      );
      return (
        session?.nativeThreadRef?.strength === "strong" &&
        turn?.providerThreadId === session.id &&
        turn.status === "completed" &&
        turn.completedAt !== null &&
        turn.nativeTurnRef?.strength === "strong"
      );
    });
}

export function useWorkspaceFork({
  activeConversation,
  dispatchCommand,
  domainState,
  environmentId,
  onCreated,
}: {
  readonly activeConversation: DomainProjectionState["conversations"][string] | null | undefined;
  readonly dispatchCommand: ReturnType<typeof useExodusDispatchCommand>;
  readonly domainState: DomainProjectionState;
  readonly environmentId: EnvironmentId | null;
  readonly onCreated: (conversationId: ConversationId) => void;
}) {
  const forkInFlight = useRef(false);
  const originFork =
    activeConversation?.kind === "fork"
      ? selectForkById(domainState, activeConversation.conversationId)
      : null;
  const originBinding =
    activeConversation?.kind === "main"
      ? selectMainBindingForBot(domainState, activeConversation.botId)
      : originFork?.status === "active"
        ? domainState.bindings[originFork.bindingId]
        : null;
  const hasValidOriginBinding =
    environmentId !== null &&
    Boolean(activeConversation) &&
    originBinding?.status === "valid" &&
    originBinding.conversationId === activeConversation?.conversationId;
  const originThreadRef =
    hasValidOriginBinding && originBinding
      ? { environmentId, threadId: originBinding.threadId }
      : null;
  const originThread = useQuietThreadProjection(originThreadRef);
  const rawOriginThreadState = useEnvironmentThread(
    originThreadRef?.environmentId ?? null,
    originThreadRef?.threadId ?? null,
  );
  const originThreadLoadState = resolveOriginThreadLoadState(
    hasValidOriginBinding,
    rawOriginThreadState,
  );

  const retryOriginThreadLoad = () => {
    if (originThreadRef === null) return;
    appAtomRegistry.refresh(environmentThreadDetails.stateAtom(originThreadRef));
  };

  const handleCreateFork = (continuation?: { targetProjectId: ProjectId | null }) => {
    if (forkInFlight.current || environmentId !== readPrimaryEnvironmentId()) return;
    const showError = (description: string) =>
      toastManager.add({ type: "error", title: m(msg("Could not create Fork")), description });
    if (
      environmentId === null ||
      !activeConversation ||
      originBinding?.status !== "valid" ||
      originBinding.conversationId !== activeConversation.conversationId
    ) {
      showError(m(msg("Start a conversation before creating a Fork.")));
      return;
    }
    const origin = {
      originConversationId: activeConversation.conversationId,
      originBindingId: originBinding.bindingId,
    };
    const canFocus = captureWorkspaceFocus(environmentId);
    const originProjectId = originBinding.projectId;
    const offerContinuation = (description: string, targetProjectId = originProjectId) => {
      if (!canFocus()) return;
      const id = toastManager.add({
        type: "info",
        title: m(msg("Native Fork unavailable")),
        description,
        actionProps: {
          children: m(msg("Summary continuation")),
          onClick: () => {
            if (forkInFlight.current || !canFocus()) return;
            toastManager.close(id);
            handleCreateFork({ targetProjectId });
          },
        },
      });
    };

    if (!continuation) {
      if (originThreadLoadState.status === "loading") {
        toastManager.add({
          type: "info",
          title: m(msg("Loading conversation history")),
          description: m(
            msg("Wait for this conversation to finish loading before creating a Fork."),
          ),
        });
        return;
      }
      if (originThreadLoadState.status === "error") {
        const errorToastId = toastManager.add({
          type: "error",
          title: m(msg("Could not load conversation history")),
          description:
            originThreadLoadState.message ??
            m(msg("Failed to read thread details for native Fork. Retry loading the thread.")),
          actionProps: {
            children: m(msg("Retry")),
            onClick: () => {
              toastManager.close(errorToastId);
              retryOriginThreadLoad();
            },
          },
        });
        return;
      }
      if (originThreadLoadState.status !== "ready") {
        showError(m(msg("Start a conversation before creating a Fork.")));
        return;
      }
    }

    const cut =
      !continuation && originThreadLoadState.status === "ready"
        ? latestClosedForkRun(originThreadLoadState.projection)
        : undefined;
    if (!cut && !continuation) {
      return offerContinuation(
        m(msg("This conversation has no closed native cut point available.")),
      );
    }

    const create = async () => {
      const requestId = newExodusRequestId();
      let envelope: Parameters<typeof dispatchCommand>[1] | undefined =
        cut && !continuation
          ? makeCreateNativeForkEnvelope({ ...origin, originCutRunId: cut.id, requestId })
          : undefined;
      if (continuation) {
        const { buildSummaryContinuationEnvelope } = await loadForkLayer();
        if (!canFocus()) return;
        const plan = buildSummaryContinuationEnvelope({
          ...origin,
          ...continuation,
          domainState,
          requestId,
        });
        if (plan.kind !== "envelope") return void showError(plan.message);
        envelope = plan.envelope;
      }
      if (!envelope) return;
      const result = await dispatchCommand(environmentId, envelope);
      if (result._tag === "Failure") {
        showError(formatBotConfigFailureCause(result.cause));
        return;
      }
      const { command, outcome } = result.value;
      if (
        (command !== "fork.createNative" && command !== "fork.createSummaryContinuation") ||
        command !== envelope.command
      ) {
        showError(m(msg("Unexpected command receipt received.")));
      } else if (outcome.kind === "error") {
        showError(formatCommandReceiptError(outcome.error));
      } else if (
        command === "fork.createNative" &&
        outcome.value.kind === "cross_project_requires_summary_continuation"
      ) {
        offerContinuation(outcome.value.message, outcome.value.targetProjectId);
      } else if (
        command === "fork.createNative" &&
        outcome.value.kind === "native_fork_unavailable"
      ) {
        offerContinuation(outcome.value.message, outcome.value.originProjectId);
      } else if (outcome.value.kind !== "created") {
        showError(outcome.value.message);
      } else if (canFocus()) {
        onCreated(outcome.value.fork.forkConversationId);
      }
    };
    forkInFlight.current = true;
    void create()
      .catch(() => showError(m(msg("Could not create Fork. Try again."))))
      .finally(() => {
        forkInFlight.current = false;
      });
  };

  return {
    handleCreateFork,
    originBinding,
    originThread,
    originThreadLoadState,
    retryOriginThreadLoad,
  };
}

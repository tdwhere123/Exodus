import {
  makeCreateNativeForkEnvelope,
  selectForkById,
  selectMainBindingForBot,
} from "@exodus/client-runtime/conversation";
import type { EnvironmentThreadState } from "@exodus/client-runtime/execution";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import {
  latestProviderTurnForAttempt,
  type ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import type { ConversationId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { msg, useGT } from "gt-react";
import { useRef, type RefObject } from "react";

import {
  formatBotConfigFailureCause,
  formatCommandReceiptError,
} from "~/domains/relations/bot-config/ConnectedBotConfigModal";
import { m } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadProjection } from "~/environments/entities";
import { readPrimaryEnvironmentId } from "~/environments/environments";
import { newExodusRequestId, useExodusDispatchCommand } from "~/environments/exodus";
import { environmentThreadDetails, useEnvironmentThread } from "~/environments/threads";
import { toastManager } from "~/ui/layout/toast";

import {
  buildNativeForkEnvelope,
  buildSummaryContinuationEnvelope,
  classifyForkCreateOutcome,
} from "./forkController";

export type OriginThreadLoadState =
  | { readonly status: "unbound" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string | null }
  | { readonly status: "ready"; readonly projection: ExecutionThreadProjection };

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
  projection: Pick<ExecutionThreadProjection, "runs" | "providerTurns" | "providerThreads">,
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

function showOriginForkError(description: string) {
  toastManager.add({
    type: "error",
    title: m(msg("Could not create Fork")),
    description,
  });
}

type ForkCreateEnvelope = Parameters<ReturnType<typeof useExodusDispatchCommand>>[1];

function forkCreateNativeIntentKey(
  environmentId: EnvironmentId,
  originConversationId: ConversationId,
  originBindingId: string,
  originCutRunId: string | null | undefined,
  targetProjectId: ProjectId | null | undefined,
): string {
  return JSON.stringify([
    environmentId,
    "fork.createNative",
    originConversationId,
    originBindingId,
    originCutRunId ?? null,
    targetProjectId ?? null,
  ]);
}

function forkCreateSummaryIntentKey(
  environmentId: EnvironmentId,
  originConversationId: ConversationId,
  originBindingId: string,
  targetProjectId: ProjectId | null | undefined,
): string {
  return JSON.stringify([
    environmentId,
    "fork.createSummaryContinuation",
    originConversationId,
    originBindingId,
    targetProjectId ?? null,
  ]);
}

function isConfirmedForkCreateResult(
  result: Awaited<ReturnType<ReturnType<typeof useExodusDispatchCommand>>>,
  envelope: ForkCreateEnvelope,
): boolean {
  if (result._tag !== "Success") return false;
  const { command, requestId, outcome } = result.value;
  if (
    (command !== "fork.createNative" && command !== "fork.createSummaryContinuation") ||
    command !== envelope.command ||
    requestId !== envelope.requestId
  ) {
    return false;
  }
  if (outcome.kind === "success") {
    return true;
  }
  const errorTag: string = outcome.error._tag;
  return errorTag !== "unknown_outcome" && errorTag !== "internal_fault";
}

async function dispatchOriginForkCreation(input: {
  readonly environmentId: EnvironmentId;
  readonly dispatchCommand: ReturnType<typeof useExodusDispatchCommand>;
  readonly envelope: Parameters<ReturnType<typeof useExodusDispatchCommand>>[1];
  readonly canFocus: () => boolean;
  readonly onFocusConversation: (conversationId: ConversationId) => void;
  readonly onOfferContinuation: (description: string, targetProjectId: ProjectId | null) => void;
  readonly onConfirmed: () => void;
}) {
  const result = await input.dispatchCommand(input.environmentId, input.envelope);
  if (isConfirmedForkCreateResult(result, input.envelope)) {
    input.onConfirmed();
  }
  if (result._tag === "Failure") {
    showOriginForkError(formatBotConfigFailureCause(result.cause));
    return;
  }
  const { command, requestId, outcome } = result.value;
  if (
    (command !== "fork.createNative" && command !== "fork.createSummaryContinuation") ||
    command !== input.envelope.command ||
    requestId !== input.envelope.requestId
  ) {
    showOriginForkError(m(msg("Unexpected command receipt received.")));
  } else if (outcome.kind === "error") {
    showOriginForkError(formatCommandReceiptError(outcome.error));
  } else if (
    command === "fork.createNative" &&
    outcome.value.kind === "cross_project_requires_summary_continuation"
  ) {
    input.onOfferContinuation(outcome.value.message, outcome.value.targetProjectId);
  } else if (command === "fork.createNative" && outcome.value.kind === "native_fork_unavailable") {
    input.onOfferContinuation(outcome.value.message, outcome.value.originProjectId);
  } else if (outcome.value.kind !== "created") {
    showOriginForkError(outcome.value.message);
  } else if (input.canFocus()) {
    input.onFocusConversation(outcome.value.fork.forkConversationId);
  }
}

export interface UseForkCreationInput {
  readonly activeConversation: DomainProjectionState["conversations"][string] | null | undefined;
  readonly dispatchCommand?: ReturnType<typeof useExodusDispatchCommand> | undefined;
  readonly domainState: DomainProjectionState;
  readonly environmentId: EnvironmentId | null;
  readonly captureFocus?: ((environmentId: EnvironmentId | null) => () => boolean) | undefined;
  readonly onFocusConversation: (conversationId: ConversationId) => void;
}

export function useForkCreation({
  activeConversation,
  dispatchCommand: dispatchCommandOverride,
  domainState,
  environmentId,
  captureFocus,
  onFocusConversation,
}: UseForkCreationInput) {
  const defaultDispatch = useExodusDispatchCommand({ reportFailure: false });
  const dispatchCommand = dispatchCommandOverride ?? defaultDispatch;
  const forkInFlight = useRef(false);
  const pendingEnvelopesRef = useRef<Map<string, ForkCreateEnvelope>>(new Map());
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
    { quiet: true },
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
    if (
      environmentId === null ||
      !activeConversation ||
      originBinding?.status !== "valid" ||
      originBinding.conversationId !== activeConversation.conversationId
    ) {
      showOriginForkError(m(msg("Start a conversation before creating a Fork.")));
      return;
    }
    const origin = {
      originConversationId: activeConversation.conversationId,
      originBindingId: originBinding.bindingId,
    };
    const canFocus = captureFocus
      ? captureFocus(environmentId)
      : () => environmentId === readPrimaryEnvironmentId();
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
        showOriginForkError(m(msg("Start a conversation before creating a Fork.")));
        return;
      }
    }

    const cut =
      !continuation && originThreadLoadState.status === "ready"
        ? latestClosedForkRun(originThreadLoadState.projection)
        : undefined;
    if (!cut && !continuation) {
      offerContinuation(m(msg("This conversation has no closed native cut point available.")));
      return;
    }

    let intentKey: string | null = null;
    let envelope: ForkCreateEnvelope | undefined;
    if (cut && !continuation) {
      intentKey = forkCreateNativeIntentKey(
        environmentId,
        origin.originConversationId,
        origin.originBindingId,
        cut.id,
        undefined,
      );
      envelope =
        pendingEnvelopesRef.current.get(intentKey) ??
        makeCreateNativeForkEnvelope({
          ...origin,
          originCutRunId: cut.id,
          requestId: newExodusRequestId(),
        });
    } else if (continuation) {
      intentKey = forkCreateSummaryIntentKey(
        environmentId,
        origin.originConversationId,
        origin.originBindingId,
        continuation.targetProjectId,
      );
      const pending = pendingEnvelopesRef.current.get(intentKey);
      if (pending !== undefined) {
        envelope = pending;
      } else {
        const plan = buildSummaryContinuationEnvelope({
          ...origin,
          ...continuation,
          domainState,
          requestId: newExodusRequestId(),
        });
        if (plan.kind !== "envelope") {
          showOriginForkError(plan.message);
          return;
        }
        envelope = plan.envelope;
      }
    }
    if (!envelope || intentKey === null) return;

    const activeIntentKey = intentKey;
    pendingEnvelopesRef.current.set(activeIntentKey, envelope);
    forkInFlight.current = true;
    void dispatchOriginForkCreation({
      environmentId,
      dispatchCommand,
      envelope,
      canFocus,
      onFocusConversation,
      onOfferContinuation: offerContinuation,
      onConfirmed: () => {
        if (pendingEnvelopesRef.current.get(activeIntentKey) === envelope) {
          pendingEnvelopesRef.current.delete(activeIntentKey);
        }
      },
    })
      .catch(() => showOriginForkError(m(msg("Could not create Fork. Try again."))))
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

async function runForkFromTimelineItem(input: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  readonly domainState: DomainProjectionState;
  readonly item: TimelineWindowItem;
  readonly inFlightRef: RefObject<boolean>;
  readonly pendingEnvelopesRef: RefObject<Map<string, ForkCreateEnvelope>>;
  readonly dispatch: ReturnType<typeof useExodusDispatchCommand>;
  readonly captureFocus: (environmentId: EnvironmentId) => () => boolean;
  readonly onFocusConversation: (conversationId: ConversationId) => void;
  readonly failureTitle: string;
  readonly genericFailureDescription: string;
}) {
  if (input.inFlightRef.current) return;
  const intentKey = forkCreateNativeIntentKey(
    input.environmentId,
    input.conversationId,
    input.item.bindingId,
    input.item.runId,
    input.item.projectId,
  );
  const pending = input.pendingEnvelopesRef.current.get(intentKey);
  const built = buildNativeForkEnvelope({
    domainState: input.domainState,
    originConversationId: input.conversationId,
    originBindingId: input.item.bindingId,
    item: input.item,
    targetProjectId: input.item.projectId,
    requestId: pending?.requestId ?? newExodusRequestId(),
  });
  if (built.kind !== "envelope") {
    toastManager.add({
      type: "error",
      title: input.failureTitle,
      description: built.eligibility.disabledMessage,
    });
    return;
  }
  const envelope = pending ?? built.envelope;
  input.pendingEnvelopesRef.current.set(intentKey, envelope);
  const isFocusCurrent = input.captureFocus(input.environmentId);
  input.inFlightRef.current = true;
  let dispatchResult: Awaited<ReturnType<typeof input.dispatch>>;
  try {
    dispatchResult = await input.dispatch(input.environmentId, envelope);
  } catch {
    input.inFlightRef.current = false;
    toastManager.add({
      type: "error",
      title: input.failureTitle,
      description: input.genericFailureDescription,
    });
    return;
  }
  input.inFlightRef.current = false;
  if (isConfirmedForkCreateResult(dispatchResult, envelope)) {
    if (input.pendingEnvelopesRef.current.get(intentKey) === envelope) {
      input.pendingEnvelopesRef.current.delete(intentKey);
    }
  }
  const outcome = classifyForkCreateOutcome(dispatchResult);
  if (outcome.kind === "created") {
    if (isFocusCurrent()) {
      input.onFocusConversation(outcome.result.fork.forkConversationId);
    }
    return;
  }
  const receipt = dispatchResult._tag === "Success" ? dispatchResult.value : null;
  const guidance =
    receipt?.command === "fork.createNative" &&
    receipt.requestId === envelope.requestId &&
    receipt.outcome.kind === "success"
      ? receipt.outcome.value
      : null;
  const exactCutUnavailable =
    guidance?.kind === "native_fork_unavailable" &&
    guidance.originConversationId === built.eligibility.originConversationId &&
    guidance.originBindingId === built.eligibility.originBindingId &&
    guidance.originProjectId === built.eligibility.targetProjectId &&
    isFocusCurrent();
  toastManager.add({
    type: "error",
    title: input.failureTitle,
    description: exactCutUnavailable
      ? m(
          msg(
            "An exact Fork is unavailable from this message. Try an earlier finished exchange, or open New Fork and choose Summary continuation if offered. A summary may include newer context and does not stop at this message.",
          ),
        )
      : outcome.message,
  });
}

export interface UseForkFromTimelineItemInput {
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  /** Read when the fork is requested, so the cut is checked against the current projection. */
  readonly readDomainState: () => DomainProjectionState;
  readonly enabled: boolean;
  readonly captureFocus?: ((environmentId: EnvironmentId) => () => boolean) | undefined;
  readonly onFocusConversation: (conversationId: ConversationId) => void;
}

export function useForkFromTimelineItem({
  environmentId,
  conversationId,
  readDomainState,
  enabled,
  captureFocus,
  onFocusConversation,
}: UseForkFromTimelineItemInput): ((item: TimelineWindowItem) => void) | undefined {
  const gt = useGT();
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const inFlightRef = useRef(false);
  const pendingEnvelopesRef = useRef<Map<string, ForkCreateEnvelope>>(new Map());
  if (!enabled) return undefined;

  const resolvedCaptureFocus =
    captureFocus ?? ((envId: EnvironmentId) => () => envId === readPrimaryEnvironmentId());
  const failureTitle = gt("Could not fork from this message");
  const genericFailureDescription = gt("Could not create Fork. Try again.");

  return (item: TimelineWindowItem) => {
    void runForkFromTimelineItem({
      environmentId,
      conversationId,
      domainState: readDomainState(),
      item,
      inFlightRef,
      pendingEnvelopesRef,
      dispatch,
      captureFocus: resolvedCaptureFocus,
      onFocusConversation,
      failureTitle,
      genericFailureDescription,
    });
  };
}

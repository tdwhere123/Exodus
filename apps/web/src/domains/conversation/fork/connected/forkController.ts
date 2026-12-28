import { canReadRegisteredProject } from "@exodus/client-runtime/protocol/projection";
import { selectBotById } from "@exodus/client-runtime/bot";
import {
  makeBringBackForkConclusionEnvelope,
  makeCreateNativeForkEnvelope,
  makeCreateSummaryContinuationEnvelope,
  makeForkClearQueueEnvelope,
  makeForkStopRunEnvelope,
  makeUpdateForkModelOverrideEnvelope,
  selectForkById,
} from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  ForkBringBackConclusionCommand,
  ForkCreateNativeCommand,
  ForkCreateSummaryContinuationCommand,
  ForkUpdateModelOverrideCommand,
  type CompactionId,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  RequestId,
  type BindingId,
  type BotId,
  type ConversationId,
  type EntityVersion,
  type PiModelSelection,
  type ProjectId,
  type RunAttemptId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { randomUUID } from "~/host/identity/clientIds";

import {
  evaluateForkCutPointEligibility,
  type ForkCutPointEligibilityInput,
  type ForkCutPointEligibilityResult,
} from "./forkEligibility";
import {
  classifyForkBringBackDispatchResult,
  classifyForkCreateFailure,
  classifyForkCreateOutcome,
  classifyForkModelOverrideDispatchResult,
  formatForkDisabledReason,
  type ForkBringBackOutcome,
  type ForkCreateClassificationInput,
  type ForkCreateFailureClassification,
  type ForkCreateOutcome,
  type ForkCutPointDisabledReason,
  type ForkDispatchInput,
  type ForkModelOverrideOutcome,
} from "./forkOutcomes";
import {
  extractForkBringBackCandidates,
  projectForkAnchorCardState,
  projectForkLayerState,
  type ForkAnchorCardProjection,
  type ForkBringBackCandidate,
  type ForkLayerProjection,
  type ForkModelOption,
  type ForkProjectLike,
} from "./forkProjections";

export {
  evaluateForkCutPointEligibility,
  type ForkCutPointEligibilityInput,
  type ForkCutPointEligibilityResult,
};

export {
  classifyForkBringBackDispatchResult,
  classifyForkCreateFailure,
  classifyForkCreateOutcome,
  classifyForkModelOverrideDispatchResult,
  type ForkBringBackOutcome,
  type ForkCreateClassificationInput,
  type ForkCreateFailureClassification,
  type ForkCreateOutcome,
  type ForkCutPointDisabledReason,
  type ForkDispatchInput,
  type ForkModelOverrideOutcome,
};

export {
  extractForkBringBackCandidates,
  projectForkAnchorCardState,
  projectForkLayerState,
  type ForkAnchorCardProjection,
  type ForkBringBackCandidate,
  type ForkLayerProjection,
  type ForkModelOption,
  type ForkProjectLike,
};

export { makeBringBackForkConclusionEnvelope, makeCreateSummaryContinuationEnvelope };

export function deriveForkModelOptionsFromProviders(
  providers: readonly ServerProvider[],
): readonly ForkModelOption[] {
  const options: ForkModelOption[] = [];
  for (const provider of providers) {
    if (!provider.enabled) continue;
    for (const model of provider.models) {
      options.push({
        label: model.name || model.slug,
        selection: { instanceId: provider.instanceId, model: model.slug, effort: null },
      });
    }
  }
  return options;
}

export type NativeForkEnvelopeBuildResult =
  | {
      readonly kind: "envelope";
      readonly envelope: CommandEnvelope<typeof ForkCreateNativeCommand>;
      readonly eligibility: Extract<ForkCutPointEligibilityResult, { readonly eligible: true }>;
    }
  | {
      readonly kind: "cross_project_requires_summary";
      readonly eligibility: Extract<ForkCutPointEligibilityResult, { readonly eligible: false }>;
    }
  | {
      readonly kind: "ineligible";
      readonly eligibility: Extract<ForkCutPointEligibilityResult, { readonly eligible: false }>;
    };

export type SummaryContinuationEnvelopeBuildResult =
  | {
      readonly kind: "envelope";
      readonly envelope: CommandEnvelope<typeof ForkCreateSummaryContinuationCommand>;
    }
  | {
      readonly kind: "grant_required";
      readonly botId: BotId;
      readonly projectId: ProjectId;
      readonly message: string;
    }
  | {
      readonly kind: "unavailable";
      readonly reason: ForkCutPointDisabledReason;
      readonly message: string;
    };

const makeReqId = (requestId?: string): RequestId => RequestId.make(requestId ?? randomUUID());

export function buildNativeForkEnvelope(
  input: ForkCutPointEligibilityInput & {
    readonly title?: string | undefined;
    readonly modelOverride?: PiModelSelection | null | undefined;
    readonly requestId?: string | undefined;
  },
): NativeForkEnvelopeBuildResult {
  const eligibility = evaluateForkCutPointEligibility(input);
  if (!eligibility.eligible) {
    return eligibility.reason === "cross_project_requires_summary"
      ? { kind: "cross_project_requires_summary", eligibility }
      : { kind: "ineligible", eligibility };
  }
  const trimmedTitle = input.title?.trim();
  return {
    kind: "envelope",
    eligibility,
    envelope: makeCreateNativeForkEnvelope({
      requestId: makeReqId(input.requestId),
      originConversationId: eligibility.originConversationId,
      originBindingId: eligibility.originBindingId,
      originCutRunId: eligibility.originCutRunId,
      targetProjectId: eligibility.targetProjectId,
      ...(trimmedTitle ? { title: trimmedTitle } : {}),
      ...(input.modelOverride === undefined ? {} : { modelOverride: input.modelOverride }),
    }),
  };
}

export function buildSummaryContinuationEnvelope(input: {
  readonly domainState: DomainProjectionState;
  readonly originConversationId: ConversationId;
  readonly originBindingId: BindingId;
  readonly targetProjectId: ProjectId | null;
  readonly title?: string | undefined;
  readonly modelOverride?: PiModelSelection | null | undefined;
  readonly explicitSources?: ReadonlyArray<SourceRevisionRef> | undefined;
  readonly confirmedCompactionId?: CompactionId | null | undefined;
  readonly requestId?: string | undefined;
}): SummaryContinuationEnvelopeBuildResult {
  const originConversation = input.domainState.conversations[input.originConversationId];
  if (originConversation === undefined) {
    return {
      kind: "unavailable",
      reason: "origin_unavailable",
      message: formatForkDisabledReason("origin_unavailable"),
    };
  }
  if (originConversation.kind === "room") {
    return {
      kind: "unavailable",
      reason: "room_fork_not_supported",
      message: formatForkDisabledReason("room_fork_not_supported"),
    };
  }
  const bot = selectBotById(input.domainState, originConversation.botId);
  if (bot === undefined || bot.lifecycle !== "active" || bot.deletionBarrierAt !== null) {
    return {
      kind: "unavailable",
      reason: "bot_inactive",
      message: formatForkDisabledReason("bot_inactive"),
    };
  }
  const originBinding = input.domainState.bindings[input.originBindingId];
  if (
    originBinding === undefined ||
    originBinding.conversationId !== input.originConversationId ||
    (originBinding.kind !== "bot_main" && originBinding.kind !== "bot_fork") ||
    originBinding.status !== "valid"
  ) {
    return {
      kind: "unavailable",
      reason: "binding_invalidated",
      message: formatForkDisabledReason("binding_invalidated"),
    };
  }
  if (
    input.targetProjectId !== null &&
    !canReadRegisteredProject(input.domainState, bot.botId, input.targetProjectId)
  ) {
    return {
      kind: "grant_required",
      botId: bot.botId,
      projectId: input.targetProjectId,
      message: formatForkDisabledReason("project_grant_required"),
    };
  }
  const trimmedTitle = input.title?.trim();
  return {
    kind: "envelope",
    envelope: makeCreateSummaryContinuationEnvelope({
      requestId: makeReqId(input.requestId),
      originConversationId: input.originConversationId,
      originBindingId: input.originBindingId,
      targetProjectId: input.targetProjectId,
      ...(trimmedTitle ? { title: trimmedTitle } : {}),
      ...(input.modelOverride === undefined ? {} : { modelOverride: input.modelOverride }),
      ...(input.explicitSources === undefined ? {} : { explicitSources: input.explicitSources }),
      ...(input.confirmedCompactionId === undefined
        ? {}
        : { confirmedCompactionId: input.confirmedCompactionId }),
    }),
  };
}

export function buildForkModelOverrideEnvelope(input: {
  readonly domainState: DomainProjectionState;
  readonly forkConversationId: ConversationId;
  readonly modelOverride: PiModelSelection | null;
  readonly expectedVersion?: EntityVersion | undefined;
  readonly requestId?: string | undefined;
}):
  | {
      readonly kind: "envelope";
      readonly envelope: CommandEnvelope<typeof ForkUpdateModelOverrideCommand>;
    }
  | { readonly kind: "unavailable"; readonly message: string } {
  const fork = selectForkById(input.domainState, input.forkConversationId);
  if (fork === null || fork.status === "failed" || fork.status === "archived") {
    return { kind: "unavailable", message: m(msg("Fork is unavailable for model updates.")) };
  }
  const bot = selectBotById(input.domainState, fork.botId);
  if (bot === undefined || bot.lifecycle !== "active" || bot.deletionBarrierAt !== null) {
    return { kind: "unavailable", message: formatForkDisabledReason("bot_inactive") };
  }
  return {
    kind: "envelope",
    envelope: makeUpdateForkModelOverrideEnvelope({
      requestId: makeReqId(input.requestId),
      forkConversationId: fork.forkConversationId,
      modelOverride: input.modelOverride,
      expectedVersion: input.expectedVersion ?? fork.version,
    }),
  };
}

export function buildBringBackConclusionEnvelope(input: {
  readonly domainState: DomainProjectionState;
  readonly forkConversationId: ConversationId;
  readonly citedSource: SourceRevisionRef;
  readonly note?: string | undefined;
  readonly requestId?: string | undefined;
}):
  | {
      readonly kind: "envelope";
      readonly envelope: CommandEnvelope<typeof ForkBringBackConclusionCommand>;
      readonly zeroWake: true;
    }
  | { readonly kind: "unavailable"; readonly message: string } {
  const fork = selectForkById(input.domainState, input.forkConversationId);
  const binding = fork ? input.domainState.bindings[fork.bindingId] : undefined;
  if (fork === null || fork.status !== "active" || binding?.status !== "valid") {
    return {
      kind: "unavailable",
      message: m(msg("Fork must be active before bringing a conclusion back.")),
    };
  }
  const bot = selectBotById(input.domainState, fork.botId);
  if (bot === undefined || bot.lifecycle !== "active" || bot.deletionBarrierAt !== null) {
    return { kind: "unavailable", message: formatForkDisabledReason("bot_inactive") };
  }
  const origin = input.domainState.conversations[fork.originConversationId];
  if (origin?.kind === "room") {
    return { kind: "unavailable", message: formatForkDisabledReason("room_fork_not_supported") };
  }
  if (input.citedSource.sourceId.trim().length === 0) {
    return {
      kind: "unavailable",
      message: m(msg("Choose a valid Fork source citation to bring back.")),
    };
  }
  const trimmedNote = input.note?.trim();
  return {
    kind: "envelope",
    zeroWake: true,
    envelope: makeBringBackForkConclusionEnvelope({
      requestId: makeReqId(input.requestId),
      forkConversationId: fork.forkConversationId,
      citedSource: input.citedSource,
      ...(trimmedNote ? { note: trimmedNote } : {}),
    }),
  };
}

/**
 * Closing the temporary Fork layer stops/clears any active Fork execution and pops the layer.
 * Backend Fork commands have no archive mutation; closing keeps the persisted Fork intact.
 */
export function planForkLayerClose(input: {
  readonly forkConversationId: ConversationId;
  readonly activeRun?: { readonly runId: RunId; readonly attemptVersion: RunAttemptId } | null;
  readonly pausedQueueVersion?: number | null;
  readonly requestId?: () => string;
}) {
  const nextReqId = input.requestId ?? randomUUID;
  return {
    popTemporaryLayer: true as const,
    stopRunEnvelope:
      input.activeRun != null
        ? makeForkStopRunEnvelope({
            requestId: makeReqId(nextReqId()),
            forkConversationId: input.forkConversationId,
            runId: input.activeRun.runId,
            expectedVersion: input.activeRun.attemptVersion,
          })
        : null,
    clearQueueEnvelope:
      input.pausedQueueVersion != null && input.pausedQueueVersion >= 1
        ? makeForkClearQueueEnvelope({
            requestId: makeReqId(nextReqId()),
            forkConversationId: input.forkConversationId,
            expectedPauseVersion: input.pausedQueueVersion,
          })
        : null,
  };
}

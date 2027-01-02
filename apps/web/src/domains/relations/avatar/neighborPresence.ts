import { msg } from "gt-react";
import {
  getComposerSendScope,
  type ComposerSendState,
} from "@exodus/client-runtime/conversation/composer";
import type { PendingThreadRequests } from "@exodus/client-runtime/execution";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { environmentThreadDetails } from "~/environments/threads";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import { selectBotPresence, type BotPresenceSummary } from "@exodus/client-runtime/bot";
import { selectMainBindingForBot } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useQuietThreadProjection, useQuietThreadShells } from "~/environments/entities";
import { useEnvironment } from "~/environments/environments";
import { useEnvironmentScope } from "~/environments/access";
import type { MainPortraitReactionSource } from "./neighborReactions";
export { useMainPortraitReactions } from "./neighborReactions";
export type { MainPortraitReactionSource } from "./neighborReactions";

import type { PortraitActivity } from "~/ui/motion/PortraitStage";

/** null means no credible activity, including unknown, failure and lifecycle transitions. */
export function neighborActivity(
  presence: BotPresenceSummary | null | undefined,
  scope: "main" | "neighbor" = "main",
): PortraitActivity | null {
  if (presence?.bot.lifecycle !== "active") return null;
  const main = presence.mainConversation;
  if (main.state === "unknown" || main.state === "invalidated" || main.state === "failed") {
    return null;
  }
  if (main.state === "waiting") return "waiting";
  if (main.state === "active") return main.isRunning ? "thinking" : "waiting";
  if (scope === "neighbor") {
    if (presence.dimensions.pendingAttention.hasPending) return "waiting";
    if (presence.dimensions.backgroundWork.runningCount > 0) return "working";
    if (presence.dimensions.backgroundWork.hasFailure) return null;
  }
  // Unread and new outcomes are attention markers, not evidence of current activity.
  return "idle";
}

/** Scope the quiet shell to the current Main binding, never another Host or a Fork. */
export function useMainBotPresence(
  environmentId: EnvironmentId | null,
  domainState: DomainProjectionState,
  botId: BotId | null,
  ready: boolean,
): BotPresenceSummary | null {
  const binding = botId === null ? null : selectMainBindingForBot(domainState, botId);
  const threads = useQuietThreadShells(
    environmentId !== null && binding && ready
      ? { environmentId, threadIds: [binding.threadId] }
      : null,
  );
  if (!ready || botId === null || environmentId === null) return null;
  const thread = threads.find(
    (shell) => shell.environmentId === environmentId && shell.id === binding?.threadId,
  );
  return (
    selectBotPresence({
      domainState,
      botId,
      threads: thread ? [thread] : [],
      attentionItems: [],
    }) ?? null
  );
}

function statusMessage({ bot, mainConversation }: BotPresenceSummary) {
  if (bot.lifecycle === "archived") return msg("Archived");
  if (bot.lifecycle === "deleting") return msg("Deleting…");
  if (bot.lifecycle === "deleted") return msg("Deleted");
  switch (mainConversation.state) {
    case "active":
      return mainConversation.isRunning
        ? msg("Replying")
        : msg("{count} queued", { count: mainConversation.queuedCount });
    case "waiting":
      return msg("Waiting");
    case "failed":
      return msg("Last turn failed");
    case "invalidated":
      return msg("Binding invalidated");
    case "unbound":
    case "idle":
      return null;
    case "unknown":
      return msg("Unknown");
  }
}

/** Shared Main caption semantics: local send state never claims a running turn. */
export function mainPresenceFeedback(
  presence: BotPresenceSummary | null,
  projectionReady: boolean,
  sendPhase: ComposerSendState["phase"] | undefined,
) {
  const state =
    presence?.bot.lifecycle === "active"
      ? presence.mainConversation.state
      : presence?.bot.lifecycle;
  const replying = state === "active" && presence?.mainConversation.isRunning;
  if (
    (!projectionReady || state === "unknown" || state === "idle" || state === "unbound") &&
    sendPhase === "sending"
  ) {
    return { state: "sending", message: msg("Sending…"), replying: false };
  }
  if (
    !projectionReady ||
    (state === "unknown" && (sendPhase === "accepted_running" || sendPhase === "accepted_queued"))
  ) {
    return { state: "loading", message: msg("Loading conversation state…"), replying: false };
  }
  return {
    state: state ?? "unknown",
    message: presence ? statusMessage(presence) : msg("Unknown"),
    replying,
  };
}

const IDLE_PENDING_REQUESTS = Atom.make<PendingThreadRequests | null>(null);

/** The quiet, actual Thread run/request records (not an inferred shell idle or unread count).
 * The already used detail atom shares the mounted timeline's subscription and ignores streamed text. */
export function useMainPortraitReactionSource(
  environmentId: EnvironmentId | null,
  presence: BotPresenceSummary | null,
  ready: boolean,
): MainPortraitReactionSource | null {
  const main = presence?.mainConversation;
  const valid =
    ready &&
    presence?.bot.lifecycle === "active" &&
    main != null &&
    main.state !== "unknown" &&
    main.state !== "invalidated" &&
    main.threadId !== null &&
    main.conversationId !== null;
  const connected = useEnvironment(environmentId)?.connection.phase === "connected";
  const ref =
    valid && connected && environmentId !== null && main.threadId !== null
      ? { environmentId, threadId: main.threadId }
      : null;
  const detail = useQuietThreadProjection(ref);
  // This existing selector only publishes identified, live, renderable requests.
  // A null result also excludes cached thread history during reconnect/resync.
  const pending = useAtomValue(
    ref ? environmentThreadDetails.pendingRequestsAtom(ref) : IDLE_PENDING_REQUESTS,
  );
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  if (
    !ref ||
    !detail ||
    !pending ||
    detail.environmentId !== ref.environmentId ||
    detail.projection.thread.id !== ref.threadId ||
    main?.conversationId == null
  )
    return null;
  return {
    sendScope: getComposerSendScope(ref.environmentId, main.conversationId),
    bindingKey: JSON.stringify([ref.environmentId, main.conversationId, ref.threadId]),
    runs: detail.projection.runs,
    attentionIds: canOperate
      ? [
          ...pending.approvals
            .filter((request) => request.responseCapability === "live")
            .map((request) => request.requestId),
          ...pending.userInputs
            .filter((request) => request.responseCapability !== "not_resumable")
            .map((request) => request.requestId),
        ]
      : null,
  };
}

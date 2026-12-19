import { ConnectedForkAnchorCard } from "../fork/connected/ConnectedForkAnchorCard";
import {
  mergeRuntimeRequestStatus,
  TimelineRuntimeRequestCard,
} from "../timeline/TimelineRuntimeRequestCard";
import { TimelinePrivateRequestCard } from "../timeline/requests/TimelinePrivateRequestCard";
import { ConnectedWorkerDelegation } from "../../work/worker/connected/ConnectedWorkerDelegation";
import type { ForkAnchorL1 } from "@exodus/contracts/conversation";
import type { ConversationId } from "@exodus/contracts/protocol/identity";

import {
  defaultRichContentRegistry,
  type RichContentRegistry,
  type RichL1CardRegistration,
  type TimelineItemCardL1,
  type WorkerGroupCardL1,
} from "./registry/richContentRegistry";

const initializedRegistries = new WeakSet<object>();

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTimelineItemCardOf<
  Kind extends "approval_request" | "user_input_request" | "secret_request" | "link_request",
>(kind: Kind, card: unknown): card is TimelineItemCardL1<Kind> {
  if (!isRecord(card) || card.kind !== kind || !isRecord(card.row)) return false;
  const { item } = card.row;
  return isRecord(item) && item.type === kind;
}

function isWorkerGroupCard(card: unknown): card is WorkerGroupCardL1 {
  return (
    isRecord(card) &&
    card.kind === "worker_group" &&
    typeof card.bindingId === "string" &&
    Array.isArray(card.anchors)
  );
}

function isForkAnchorCard(card: unknown): card is ForkAnchorL1 {
  return (
    isRecord(card) &&
    card.kind === "fork_cut_point" &&
    typeof card.forkConversationId === "string" &&
    typeof card.anchorId === "string"
  );
}

const forkAnchorRegistration: RichL1CardRegistration<ForkAnchorL1> = {
  kind: "fork_cut_point",
  validate: isForkAnchorCard,
  render: ({ card, context }) => (
    <ConnectedForkAnchorCard
      anchor={card}
      environmentId={context.environmentId}
      onOpenForkLayer={
        context.onAction
          ? (forkConversationId: ConversationId, anchor: ForkAnchorL1) => {
              context.onAction?.({
                type: "open_fork_layer",
                forkConversationId,
                anchor,
              });
            }
          : undefined
      }
    />
  ),
};

const workerGroupRegistration: RichL1CardRegistration<WorkerGroupCardL1> = {
  kind: "worker_group",
  validate: isWorkerGroupCard,
  render: ({ card, context }) => {
    if (context.renderWorkerDelegationSlot) {
      return context.renderWorkerDelegationSlot({
        bindingId: card.bindingId,
        anchors: card.anchors,
      });
    }
    const conversationId = card.anchors[0]?.conversationId;
    if (!conversationId) return null;
    return (
      <ConnectedWorkerDelegation
        anchors={card.anchors}
        environmentId={context.environmentId}
        conversationId={conversationId}
        bindingId={card.bindingId}
      />
    );
  },
};

function createRuntimeRequestL1Registration<Kind extends "approval_request" | "user_input_request">(
  kind: Kind,
): RichL1CardRegistration<TimelineItemCardL1<Kind>> {
  return {
    kind,
    validate: (card): card is TimelineItemCardL1<Kind> => isTimelineItemCardOf(kind, card),
    render: ({ card, context }) => (
      <TimelineRuntimeRequestCard
        row={card.row}
        runtimeRequestStatus={mergeRuntimeRequestStatus(
          context.runtimeRequestStatus,
          card.row.runtimeRequestStatus,
        )}
        onRespondRuntimeRequest={context.onRespondRuntimeRequest}
        onRespondApproval={context.onRespondApproval}
        onRespondUserInput={context.onRespondUserInput}
      />
    ),
  };
}

function createPrivateRequestL1Registration<Kind extends "secret_request" | "link_request">(
  kind: Kind,
): RichL1CardRegistration<TimelineItemCardL1<Kind>> {
  return {
    kind,
    validate: (card): card is TimelineItemCardL1<Kind> => isTimelineItemCardOf(kind, card),
    render: ({ card, context }) => (
      <TimelinePrivateRequestCard row={card.row} environmentId={context.environmentId ?? null} />
    ),
  };
}

const TIMELINE_L1_REGISTRATIONS = [
  forkAnchorRegistration,
  workerGroupRegistration,
  createRuntimeRequestL1Registration("approval_request"),
  createRuntimeRequestL1Registration("user_input_request"),
  createPrivateRequestL1Registration("secret_request"),
  createPrivateRequestL1Registration("link_request"),
] as const;

export function registerTimelineL1Cards(
  registry: RichContentRegistry = defaultRichContentRegistry,
): RichContentRegistry {
  if (typeof registry.getL1Card !== "function" || typeof registry.registerL1Card !== "function") {
    return registry;
  }
  for (const registration of TIMELINE_L1_REGISTRATIONS) {
    if (registry.getL1Card(registration.kind) === undefined) {
      registry.registerL1Card(registration as RichL1CardRegistration);
    }
  }
  initializedRegistries.add(registry);
  return registry;
}

export function ensureDefaultTimelineL1Cards(
  registry: RichContentRegistry = defaultRichContentRegistry,
): RichContentRegistry {
  if (!initializedRegistries.has(registry)) {
    registerTimelineL1Cards(registry);
  }
  return registry;
}

import { selectActiveBots } from "@exodus/client-runtime/bot";
import {
  makeMainResumeQueueEnvelope,
  makeMainSendEnvelope,
  makeMainStopRunEnvelope,
  makeSendRoomMessageEnvelope,
  selectActiveRoomMembers,
  selectMainSendEligibility,
  selectRoomCoordinator,
  selectRooms,
  selectRoomTimelineMessages,
} from "@exodus/client-runtime/conversation";
import {
  resolveActiveThreadRun,
  type EnvironmentThreadState,
} from "@exodus/client-runtime/execution";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import type { BotId, EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";

export type Contact = {
  readonly name: string;
  readonly avatar: string | null;
} & (
  | { readonly kind: "main"; readonly id: BotId; readonly primary: boolean }
  | { readonly kind: "room"; readonly id: RoomId }
);

export function contactKey(contact: Contact) {
  return contact.kind + ":" + contact.id;
}

export function contactsFor(state: DomainProjectionState): Contact[] {
  const contacts: Contact[] = selectActiveBots(state)
    .map((bot) => ({
      kind: "main" as const,
      id: bot.botId,
      primary: bot.isMain,
      name: bot.name,
      avatar: bot.avatar,
    }))
    .sort((a, b) => Number(b.primary) - Number(a.primary));
  for (const room of selectRooms(state)) {
    contacts.push({ kind: "room", id: room.roomId, name: room.name, avatar: null });
  }
  return contacts;
}

export function mainAccess(
  state: DomainProjectionState,
  environmentId: EnvironmentId,
  botId: BotId,
  projects: readonly EnvironmentProject[],
) {
  return selectMainSendEligibility(state, botId, (id) =>
    projects.some((p) => p.id === id && p.environmentId === environmentId && p.isScratch === true),
  );
}

export type Message = {
  readonly id: string;
  readonly mine: boolean;
  readonly text: string;
  readonly author?: string;
  readonly interrupted?: boolean;
  readonly deliveryProblem?: boolean;
};

export function mainView(state: EnvironmentThreadState) {
  const thread = Option.getOrNull(state.data);
  const live = state.status === "live" && thread !== null && Option.isNone(state.error);
  const run = thread && resolveActiveThreadRun(thread);
  const pause = thread?.thread.queuePause;
  const pending = thread?.runtimeRequests.find((r) => r.status === "pending");
  const rows: Message[] = [];
  let bodies: ReadonlyMap<string, string> | undefined;
  // Only render the Host's public turn items. Raw messages also include background input.
  for (const { item } of thread?.visibleTurnItems ?? []) {
    if (item.type !== "assistant_message" && item.type !== "user_message") continue;
    if (item.type === "user_message" && item.idleCompaction) continue;
    if (item.textOmitted && !bodies)
      bodies = new Map(thread?.messages.map((message) => [message.id, message.text]));
    const text = item.textOmitted ? bodies?.get(item.messageId) : item.text;
    if (!text && !item.attachments?.length) continue;
    rows.push({ id: item.messageId, mine: item.type === "user_message", text: text ?? "" });
  }
  return {
    live,
    failed: state.status === "deleted" || state.status === "absent" || Option.isSome(state.error),
    rows,
    running: run !== null,
    pending: pending?.kind,
    queued: thread?.runs.filter((record) => record.status === "queued").length ?? 0,
    stop:
      live && run?.activeAttemptId
        ? { runId: run.id, runAttemptVersion: run.activeAttemptId }
        : null,
    pauseVersion: live && pause?.hold != null ? pause.version : null,
  };
}

export function roomView(state: DomainProjectionState, roomId: RoomId) {
  const coordinator = selectRoomCoordinator(state, roomId);
  const members = selectActiveRoomMembers(state, roomId).flatMap((member) => {
    const bot = state.bots[member.botId];
    return bot?.lifecycle === "active" ? [bot] : [];
  });
  const rows: Message[] = [];
  const unconfirmed = new Set<string>();
  for (const delivery of Object.values(state.recipientDeliveries)) {
    if (delivery.status !== "unknown" && delivery.status !== "rejected") continue;
    const message = state.roomMessages[delivery.messageId];
    if (message?.roomId === roomId && delivery.messageRevision === message.revision) {
      unconfirmed.add(message.messageId);
    }
  }
  for (const message of selectRoomTimelineMessages(state, roomId)) {
    if (message.publicationStatus === "deleted") continue;
    const author = message.author;
    rows.push({
      id: message.messageId,
      mine: author.kind === "user",
      text: message.bodyText,
      ...(author.kind === "bot" ? { author: state.bots[author.botId]?.name ?? "Bot" } : {}),
      interrupted: message.publicationStatus === "interrupted",
      deliveryProblem: author.kind === "user" && unconfirmed.has(message.messageId),
    });
  }
  return { coordinator: coordinator?.isValid ? coordinator.bot : null, members, rows };
}

export type SendTarget =
  | { readonly kind: "main"; readonly botId: BotId; readonly expectedVersion: number | null }
  | { readonly kind: "room"; readonly roomId: RoomId; readonly recipient: BotId | null };

export function sendMessage(target: SendTarget, text: string, requestId: string) {
  return target.kind === "main"
    ? makeMainSendEnvelope({
        requestId,
        botId: target.botId,
        expectedVersion: target.expectedVersion,
        text,
      })
    : makeSendRoomMessageEnvelope({
        requestId,
        roomId: target.roomId,
        text,
        ...(target.recipient === null
          ? {}
          : { mentions: [{ kind: "bot", botId: target.recipient }] }),
      });
}

export function controlRun(botId: BotId, view: ReturnType<typeof mainView>, requestId: string) {
  if (view.stop) return makeMainStopRunEnvelope({ requestId, botId, ...view.stop });
  if (view.pauseVersion !== null) {
    return makeMainResumeQueueEnvelope({
      requestId,
      botId,
      expectedPauseVersion: view.pauseVersion,
    });
  }
  return null;
}

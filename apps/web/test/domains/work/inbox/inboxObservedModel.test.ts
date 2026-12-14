import { Room } from "@exodus/contracts/conversation";
import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ActivityFeedItem } from "@exodus/client-runtime/work";
import { ObservationSubscription, normalizeMailFilter } from "@exodus/contracts/observation";
import {
  Bot,
  Conversation,
  ObservationDeliveryId,
  ObservationEventId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import type { ResourceRef, ResourceRefResolution } from "@exodus/contracts/protocol/resource-ref";
import { decodeSync, decodeUnknownSync } from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";

import { observedInboxSource } from "~/domains/work/inbox/sources/inboxObservedModel";
import { openCurrentInboxSource } from "~/domains/work/inbox/sources/inboxSourceAccess";

import { workItem } from "../attention/attentionFixtures";

const stamp = "2026-12-14T03:56:00.000Z";
const decode = decodeUnknownSync(ObservationSubscription);
const sourceRef = { sourceId: SourceId.make("source:not-a-sender"), revision: Revision.make(2) };
const eventId = ObservationEventId.make("evt:fixture");
const deliveryId = ObservationDeliveryId.make("notification:fixture");

function observed(sub: ObservationSubscription) {
  const item: ActivityFeedItem = {
    id: "delivery-id",
    kind: "observation_notification",
    title: "Same title",
    status: "delivered",
    target: target(sub),
    occurredAt: stamp,
    wakesModel: false,
    subscriptionId: sub.subscriptionId,
    botId: null,
    projectId: null,
    inboxNotification: { sourceRef, eventId, deliveryId },
  };
  return observedInboxSource(item, emptyDomainProjectionState, {
    ...emptyObservationProjectionState,
    subscriptions: { [sub.subscriptionId]: sub },
  });
}

function sub(
  id: string,
  kind: string,
  targetKey: string,
  filterDigest = "sample",
  credentialScopeKey = "sample-credential",
) {
  return decode({
    subscriptionId: id,
    sourceKind: kind,
    targetKey,
    filterDigest,
    credentialScopeKey,
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    version: 1,
    createdAt: stamp,
    updatedAt: stamp,
  });
}

function target(subscription: ObservationSubscription): ResourceRef {
  return {
    kind: "observation",
    subscriptionId: subscription.subscriptionId,
    sourceId: sourceRef.sourceId,
    eventId,
  };
}

it("groups a Gmail account across filters but does not use an identical From, title or label as its identity", () => {
  const filter = normalizeMailFilter({ accountId: "first", sender: "same@example.test" });
  const otherFilter = normalizeMailFilter({ accountId: "first", label: "same-label" });
  const a = observed(sub("sub:a", "external.mail", "gmail:first", filter));
  const b = observed(sub("sub:b", "external.mail", "gmail:second", filter));
  const anotherWatcherForA = observed(sub("sub:c", "external.mail", "gmail:first", otherFilter));
  expect(a?.kind).toBe("gmail");
  expect(a?.scope).toBe(anotherWatcherForA?.scope);
  expect(a?.scope).not.toBe(b?.scope);
  expect(a?.label).toBeUndefined();
  expect(a?.scope).not.toContain("same@example.test");
  expect(
    observed(sub("sub:invalid", "external.mail", "gmail:unknown", "From: same@example.test")),
  ).toBeUndefined();
  expect(
    observed(sub("sub:revoked", "external.mail", "gmail:first", filter, "revoked-key"))?.scope,
  ).not.toBe(a?.scope);
});

it("keeps same-domain RSS feeds separate while omitting URL parameters from the label", () => {
  const a = observed(
    sub("sub:feed1", "external.news", "https://news.example.test/first?token=never-show"),
  );
  const b = observed(sub("sub:feed2", "external.news", "https://news.example.test/second"));
  expect(a?.kind).toBe("rss");
  expect(a?.label).toBe("news.example.test");
  expect(a?.label).toBe(b?.label);
  expect(a?.scope).not.toBe(b?.scope);
  expect(a?.scope).not.toContain("never-show");
});

it("never opens a denied, mismatched or old-Host source after an asynchronous permission check", async () => {
  const selected = target(sub("sub:active", "external.news", "https://news.example.test/rss"));
  let generation = 1;
  const flight = Promise.withResolvers<ResourceRefResolution>();
  const open = vi.fn(() => true);
  const run = openCurrentInboxSource({
    target: selected,
    expectedSource: sourceRef,
    isCurrent: () => generation === 1,
    resolve: () => flight.promise,
    open,
  });
  generation = 2;
  flight.resolve({ status: "allowed", route: { resource: selected, ...sourceRef } });
  await expect(run).resolves.toBe(false);
  expect(open).not.toHaveBeenCalled();
  for (const reply of [
    { status: "denied", reason: "not_found" },
    {
      status: "allowed",
      route: {
        resource: target(sub("sub:other", "external.news", "https://news.example.test/rss")),
        ...sourceRef,
      },
    },
    { status: "allowed", route: { resource: selected, sourceId: sourceRef.sourceId } },
    { status: "allowed", route: { resource: selected, ...sourceRef, revision: Revision.make(3) } },
  ] as const) {
    await expect(
      openCurrentInboxSource({
        target: selected,
        expectedSource: sourceRef,
        isCurrent: () => true,
        resolve: async () => reply,
        open,
      }),
    ).resolves.toBe(false);
  }
  expect(open).not.toHaveBeenCalled();
  await expect(
    openCurrentInboxSource({
      target: selected,
      expectedSource: sourceRef,
      isCurrent: () => true,
      resolve: async () => ({ status: "allowed", route: { resource: selected, ...sourceRef } }),
      open,
    }),
  ).resolves.toBe(true);
  expect(open).toHaveBeenCalledExactlyOnceWith({ ...selected, sourceRevision: sourceRef.revision });
});

it("reads the current responsible Bot behind a Room result, never the known Room coordinator's avatar", () => {
  const work = workItem("running");
  const origin = work.origin;
  if (origin.conversationId === null)
    throw new Error("Expected a conversation-scoped work fixture");
  const bot = decodeSync(Bot)({
    botId: work.responsibleBotId,
    name: "Reads research",
    avatar: "ada",
    identityColor: "sage",
    defaultModel: null,
    lifecycle: "active",
    deletionBarrierAt: null,
    isMain: false,
    version: 1,
    createdAt: stamp,
    updatedAt: stamp,
  });
  const coordinator = decodeSync(Bot)({
    ...bot,
    botId: "bot:coordinator",
    name: "Coordinator",
    avatar: "alan",
  });
  const room = decodeSync(Room)({
    roomId: "room:research",
    conversationId: "conversation:room",
    name: "Research Room",
    coordinatorBotId: coordinator.botId,
    projectId: null,
    nextSeq: 1,
    revision: 1,
    createdAt: stamp,
    updatedAt: stamp,
  });
  const conversation = decodeSync(Conversation)({
    kind: "room",
    roomId: room.roomId,
    conversationId: room.conversationId,
    version: 1,
    createdAt: stamp,
    updatedAt: stamp,
  });
  const item: ActivityFeedItem = {
    id: "delivery:work",
    kind: "work_delivery",
    botId: bot.botId,
    projectId: null,
    subscriptionId: null,
    title: "Result",
    status: "result_published",
    occurredAt: stamp,
    wakesModel: false,
    target: { kind: "background-work", filter: { workItemId: work.workItemId } },
  };
  const domain = {
    ...emptyDomainProjectionState,
    bots: { [bot.botId]: bot, [coordinator.botId]: coordinator },
    rooms: { [room.roomId]: room },
    conversations: { [conversation.conversationId]: conversation },
    workItems: {
      [work.workItemId]: {
        ...work,
        origin: { ...origin, conversationId: room.conversationId },
      },
    },
  };
  expect(observedInboxSource(item, domain, emptyObservationProjectionState)).toMatchObject({
    kind: "bot",
    label: "Research Room",
    responsibleBot: { botId: bot.botId, name: "Reads research", avatar: "ada" },
  });
  expect(
    observedInboxSource(
      item,
      {
        ...domain,
        bots: { ...domain.bots, [bot.botId]: { ...bot, avatar: "grace" } },
      },
      emptyObservationProjectionState,
    )?.responsibleBot?.avatar,
  ).toBe("grace");
  expect(
    observedInboxSource(
      item,
      {
        ...domain,
        bots: { [coordinator.botId]: coordinator },
      },
      emptyObservationProjectionState,
    )?.responsibleBot,
  ).toBeUndefined();
  expect(
    observedInboxSource(
      {
        ...item,
        botId: coordinator.botId,
      },
      domain,
      emptyObservationProjectionState,
    )?.responsibleBot,
  ).toBeUndefined();
});

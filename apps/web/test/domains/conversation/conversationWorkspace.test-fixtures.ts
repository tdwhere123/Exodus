import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { RichReplayedView } from "@exodus/contracts/content";
import {
  RoomMessage,
  type TimelineRulerResponse,
  type TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  Revision,
  RoomId,
  RunId,
  SourceId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";

export const environmentId = EnvironmentId.make("env-test");
export const mainId = ConversationId.make("conversation-main");
export const roomConversationId = ConversationId.make("conversation-room");
export const forkId = ConversationId.make("conversation-fork");
export const botId = BotId.make("bot-mira");
export const roomId = RoomId.make("room-study");
export const projectId = ProjectId.make("project-exodus");
const ISO_NOW = "2026-11-30T10:00:00.000Z";
const DT_NOW = DateTime.makeUnsafe(ISO_NOW);
const decodeRoomMessageId = Schema.decodeSync(RoomMessage.fields.messageId);

export function roomHistoryMessage(): RoomMessage {
  return {
    messageId: decodeRoomMessageId("room-msg-1"),
    roomId,
    seq: PositiveInt.make(1),
    author: { kind: "bot", botId },
    sourceId: SourceId.make("room-msg:1"),
    revision: Revision.make(1),
    publicationStatus: "committed",
    replyToMessageId: null,
    mentions: [],
    bodyText: "Room milestone check",
    nativeSource: null,
    createdAt: ISO_NOW,
    updatedAt: ISO_NOW,
  };
}

export function makeWorkspaceDomainState(): DomainProjectionState {
  const versioned = { version: EntityVersion.make(1), createdAt: ISO_NOW, updatedAt: ISO_NOW };
  return {
    ...emptyDomainProjectionState,
    bots: {
      [botId]: {
        botId,
        name: "Mira",
        avatar: "mira",
        identityColor: "ember",
        defaultModel: null,
        lifecycle: "active",
        isMain: true,
        deletionBarrierAt: null,
        version: EntityVersion.make(1),
        createdAt: ISO_NOW,
        updatedAt: ISO_NOW,
      },
    },
    conversations: {
      [mainId]: { conversationId: mainId, kind: "main", botId, ...versioned },
      [roomConversationId]: {
        conversationId: roomConversationId,
        kind: "room",
        roomId,
        ...versioned,
      },
      [forkId]: { conversationId: forkId, kind: "fork", botId, ...versioned },
    },
    bindings: {
      [sampleForkReply.bindingId]: {
        bindingId: sampleForkReply.bindingId,
        conversationId: mainId,
        botId,
        kind: "bot_main",
        generation: PositiveInt.make(1),
        projectId: null,
        threadId: sampleForkReply.threadId,
        status: "valid",
        invalidationReason: null,
        version: EntityVersion.make(1),
        createdAt: ISO_NOW,
        updatedAt: ISO_NOW,
      },
    },
  };
}

export const sampleRuler: TimelineRulerResponse = {
  conversationId: mainId,
  snapshotVersion: NonNegativeInt.make(2),
  totalVisibleTurns: NonNegativeInt.make(4),
  buckets: [],
  anchors: [],
};

export const sampleSearchTransport = {
  search: vi.fn(() =>
    Effect.succeed({
      conversationId: mainId,
      snapshotVersion: NonNegativeInt.make(2),
      query: "test",
      totalHits: NonNegativeInt.make(0),
      hits: [],
      hasMore: false,
    }),
  ),
};

export const sampleForkReply: TimelineWindowItem = {
  displayOrder: NonNegativeInt.make(1),
  conversationId: forkId,
  bindingId: BindingId.make("binding-fork"),
  bindingGeneration: PositiveInt.make(1),
  threadId: ThreadId.make("thread-fork"),
  projectId,
  turnItemId: TurnItemId.make("turn-fork-reply"),
  runId: RunId.make("run-fork-1"),
  messageId: MessageId.make("msg-fork-1"),
  item: {
    id: TurnItemId.make("turn-fork-reply"),
    threadId: ThreadId.make("thread-fork"),
    runId: RunId.make("run-fork-1"),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: NonNegativeInt.make(1),
    status: "completed",
    title: null,
    startedAt: DT_NOW,
    completedAt: DT_NOW,
    updatedAt: DT_NOW,
    type: "assistant_message",
    messageId: MessageId.make("msg-fork-1"),
    text: "Fork conclusion ready to bring back.",
    streaming: false,
  },
  textPreview: "Fork conclusion ready to bring back.",
  createdAt: ISO_NOW,
};

export const sampleProviders: readonly ServerProvider[] = [
  {
    instanceId: ProviderInstanceId.make("pi-main"),
    driver: ProviderDriverKind.make("pi"),
    displayName: "Pi",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: ISO_NOW,
    models: [
      {
        slug: "claude-sonnet-4",
        name: "Claude Sonnet 4",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
];

export function toolRow(output: unknown, toolName = "dynamic_tool"): TimelineWindowItem {
  return {
    conversationId: mainId,
    projectId,
    turnItemId: TurnItemId.make("tool"),
    bindingId: BindingId.make("binding"),
    createdAt: ISO_NOW,
    item: { type: "dynamic_tool", toolName, output },
  } as unknown as TimelineWindowItem;
}

export const l2View: RichReplayedView = {
  viewId: "view-1" as RichReplayedView["viewId"],
  author: { kind: "system", originBindingId: BindingId.make("binding") },
  conversationId: mainId,
  roomId: null,
  workItemId: null,
  projectId,
  sourceVersion: EntityVersion.make(1),
  title: "Metrics",
  state: {},
  nodes: [
    [
      "metric",
      {
        id: "cmp-1" as RichReplayedView["nodes"][number][1]["id"],
        label: "Latency",
        value: "42ms",
      },
    ],
  ],
  referencedSources: [],
  status: "active",
  savedName: null,
  pinned: false,
  reusable: false,
  savedAt: null,
  createdAt: ISO_NOW,
  updatedAt: ISO_NOW,
  deletedAt: null,
};

export const artifactView: RichReplayedView = {
  viewId: "view-art" as RichReplayedView["viewId"],
  author: { kind: "system", originBindingId: BindingId.make("binding") },
  conversationId: mainId,
  roomId: null,
  workItemId: null,
  projectId,
  sourceVersion: EntityVersion.make(1),
  title: "Artifact",
  state: {},
  nodes: [
    [
      "artifact",
      {
        id: "art-1" as RichReplayedView["nodes"][number][1]["id"],
        sourceRef: { sourceId: SourceId.make("src-1"), revision: Revision.make(1) },
        previewMode: "file",
        metadata: {
          resourceKind: "text",
          mimeType: "text/plain",
          byteSize: NonNegativeInt.make(42),
          location: {
            kind: "project_relative",
            projectId,
            relativePath: "README.md" as never,
          },
        },
      },
    ],
  ],
  referencedSources: [],
  status: "active",
  savedName: null,
  pinned: false,
  reusable: false,
  savedAt: null,
  createdAt: ISO_NOW,
  updatedAt: ISO_NOW,
  deletedAt: null,
};

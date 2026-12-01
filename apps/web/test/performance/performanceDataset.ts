import { foldDomainProjectionStream } from "@exodus/client-runtime/protocol/projection";
import type {
  TimelineAnchorL1,
  TimelineRulerResponse,
  TimelineWindowAroundResponse,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  AnchorId,
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  RoomId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import type { TimelineQueries } from "~/domains/conversation/timeline/timelineQueries";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { makeThreadProjectionFixture } from "../test-fixtures";

const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);

export const BENCHMARK_ENV_ID = EnvironmentId.make("env-perf-baseline");
export const BENCHMARK_PROJECT_ID = ProjectId.make("proj-exodus-core");
export const BENCHMARK_SECONDARY_PROJECT_ID = ProjectId.make("proj-exodus-docs");
const BENCHMARK_PROVIDER_ID = ProviderInstanceId.make("pi");

export const BENCHMARK_BOTS = [
  { botId: BotId.make("bot-lin"), name: "Lin", avatar: "lin", color: "ember", isMain: true },
  { botId: BotId.make("bot-mira"), name: "Mira", avatar: "mira", color: "grove", isMain: false },
  { botId: BotId.make("bot-sage"), name: "Sage", avatar: "sage", color: "ocean", isMain: false },
  { botId: BotId.make("bot-kai"), name: "Kai", avatar: "kai", color: "ember", isMain: false },
] as const;

export const BENCHMARK_ROOM_CONVERSATION_ID = ConversationId.make("conv-room-architecture");

const BENCHMARK_ROOMS = [
  {
    roomId: RoomId.make("room-architecture"),
    conversationId: BENCHMARK_ROOM_CONVERSATION_ID,
    name: "架构推演室 · Architecture",
  },
  {
    roomId: RoomId.make("room-verification"),
    conversationId: ConversationId.make("conv-room-verification"),
    name: "验收同步室 · Verification",
  },
] as const;

export const SEGMENTS_PER_CONVERSATION = 16;
const ITEMS_PER_SEGMENT = 75;

const CODE_SNIPPETS = [
  [
    "```ts",
    "export function projectVisibleSegmentBindings(bindings: readonly SegmentBinding[]) {",
    "  return bindings.filter((entry) => entry.status === 'valid' && entry.isCurrent);",
    "}",
    "```",
  ].join("\n"),
  [
    "```sql",
    "SELECT binding_id, turn_item_id, display_order",
    "FROM conversation_timeline_items",
    "WHERE conversation_id = ?1 ORDER BY display_order DESC LIMIT 80;",
    "```",
  ].join("\n"),
] as const;

function mainConversationIdForBot(botId: BotId): ConversationId {
  return ConversationId.make(`conv-main-${botId}`);
}

function segmentBindingId(botId: BotId, generation: number): BindingId {
  return BindingId.make(`bind-${botId}-seg-${generation}`);
}

export function segmentThreadId(botId: BotId, generation: number): ThreadId {
  return ThreadId.make(`thread-${botId}-seg-${generation}`);
}

function isoAtMinuteOffset(minutes: number): string {
  const base = Date.UTC(2026, 10, 30, 8, 0, 0);
  return new Date(base + minutes * 60_000).toISOString();
}

function buildMixedReplyMarkdown(index: number, generation: number): string {
  const snippet = CODE_SNIPPETS[index % CODE_SNIPPETS.length]!;
  return [
    `### 第 ${generation} 执行段 · 回合 ${index} 分析结论`,
    "",
    `已完成中英文混排渲染、增量订阅与虚拟列表窗口核对（Turn #${index}）：`,
    `- **权威状态源**：仅由 \`client-runtime\` 投影驱动，避免隐藏保活容器触发无效重算；`,
    `- **滚动连续性**：保持 \`LegendList\` 视口锚定、章节跳读与代码高亮稳定布局。`,
    "",
    snippet,
  ].join("\n");
}

function makeTurnItem(input: {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly ordinal: number;
  readonly iso: string;
  readonly kind: "user" | "tool_read" | "tool_search" | "assistant";
  readonly text: string;
  readonly streaming?: boolean;
}): { readonly item: OrchestrationV2TurnItem; readonly messageId: MessageId | null } {
  const timestamp = DateTime.makeUnsafe(input.iso);
  const base = {
    id: TurnItemId.make(input.id),
    threadId: input.threadId,
    runId: input.runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.ordinal,
    status: (input.streaming ? "running" : "completed") as OrchestrationV2TurnItem["status"],
    title: null,
    startedAt: timestamp,
    completedAt: input.streaming ? null : timestamp,
    updatedAt: timestamp,
  };

  if (input.kind === "user") {
    const messageId = MessageId.make(`msg-${input.id}`);
    return {
      messageId,
      item: {
        ...base,
        type: "user_message",
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        messageId,
        text: input.text,
        attachments: [],
      },
    };
  }

  if (input.kind === "tool_read" || input.kind === "tool_search") {
    return {
      messageId: null,
      item: {
        ...base,
        type: "command_execution",
        input:
          input.kind === "tool_read"
            ? "rg -n 'liveItemsAtom' apps/web/src/domains/conversation/timeline"
            : "vp test run test/domains/conversation/timeline",
        output: "Matched 4 lines across 3 files in 6ms",
      },
    };
  }

  const messageId = MessageId.make(`msg-${input.id}`);
  return {
    messageId,
    item: {
      ...base,
      type: "assistant_message",
      messageId,
      text: input.text,
      streaming: input.streaming ?? false,
    },
  };
}

export interface BenchmarkDataset {
  readonly environmentId: EnvironmentId;
  readonly primaryConversationId: ConversationId;
  readonly conversationIds: readonly ConversationId[];
  readonly domainState: ReturnType<typeof foldDomainProjectionStream>;
  readonly providers: readonly ServerProvider[];
  readonly timelineItemsByConversation: ReadonlyMap<ConversationId, readonly TimelineWindowItem[]>;
  readonly anchorsByConversation: ReadonlyMap<ConversationId, readonly TimelineAnchorL1[]>;
  readonly threadProjections: ReadonlyMap<ThreadId, OrchestrationV2ThreadProjection>;
  readonly shellSnapshot: OrchestrationV2ShellSnapshot;
  readonly activeStreamingTarget: {
    readonly conversationId: ConversationId;
    readonly bindingId: BindingId;
    readonly threadId: ThreadId;
    readonly turnItemId: TurnItemId;
  };
}

export function createBenchmarkDataset(): BenchmarkDataset {
  const createdAt = isoAtMinuteOffset(0);
  const botsPayload = BENCHMARK_BOTS.map((bot, idx) => ({
    botId: bot.botId,
    name: bot.name,
    avatar: bot.avatar,
    identityColor: bot.color,
    defaultModel: { instanceId: "pi", model: "anthropic/claude-sonnet-4-5", effort: "high" },
    lifecycle: "active" as const,
    isMain: bot.isMain,
    deletionBarrierAt: null,
    version: 1,
    createdAt,
    updatedAt: isoAtMinuteOffset(idx + 1),
  }));

  const grantsPayload = BENCHMARK_BOTS.map((bot) => ({
    botId: bot.botId,
    projectId: BENCHMARK_PROJECT_ID,
    status: "active" as const,
    revision: 1,
    createdAt,
    updatedAt: createdAt,
  }));

  const conversationsPayload: Array<Record<string, unknown>> = [];
  const bindingsPayload: Array<Record<string, unknown>> = [];
  const currentBindingsPayload: Array<Record<string, unknown>> = [];
  const timelineItemsByConversation = new Map<ConversationId, readonly TimelineWindowItem[]>();
  const anchorsByConversation = new Map<ConversationId, readonly TimelineAnchorL1[]>();
  const threadProjections = new Map<ThreadId, OrchestrationV2ThreadProjection>();
  const threadShells: OrchestrationV2ThreadShell[] = [];

  for (const [botIndex, bot] of BENCHMARK_BOTS.entries()) {
    const conversationId = mainConversationIdForBot(bot.botId);
    conversationsPayload.push({
      conversationId,
      kind: "main",
      botId: bot.botId,
      version: 1,
      createdAt,
      updatedAt: createdAt,
    });

    const isPrimary = botIndex === 0;
    const perSegmentCount = isPrimary ? ITEMS_PER_SEGMENT : 12;
    const convItems: TimelineWindowItem[] = [];
    const convAnchors: TimelineAnchorL1[] = [];
    let displayOrder = 1;

    for (let generation = 1; generation <= SEGMENTS_PER_CONVERSATION; generation += 1) {
      const bindingId = segmentBindingId(bot.botId, generation);
      const threadId = segmentThreadId(bot.botId, generation);
      const projectId = generation % 2 === 0 ? BENCHMARK_PROJECT_ID : null;
      const segIso = isoAtMinuteOffset(generation * 10);

      bindingsPayload.push({
        bindingId,
        conversationId,
        botId: bot.botId,
        kind: "bot_main",
        generation,
        projectId,
        threadId,
        status: "valid",
        invalidationReason: null,
        version: 1,
        createdAt: segIso,
        updatedAt: segIso,
      });

      const segTurnItems: OrchestrationV2TurnItem[] = [];
      for (let localIdx = 0; localIdx < perSegmentCount; localIdx += 1) {
        const runId = RunId.make(`run-${bot.botId}-${generation}-${Math.floor(localIdx / 3)}`);
        const slot = localIdx % 3;
        const kind =
          slot === 0
            ? "user"
            : slot === 1
              ? localIdx % 2 === 0
                ? "tool_read"
                : "tool_search"
              : "assistant";
        const itemId = `${bot.botId}-s${generation}-i${localIdx}`;
        const itemIso = isoAtMinuteOffset(generation * 10 + localIdx);
        const text =
          kind === "user"
            ? `请检查第 ${generation} 段第 ${localIdx} 项的订阅扇出与中文输入延迟（Check segment ${generation} item ${localIdx}）`
            : kind === "assistant"
              ? buildMixedReplyMarkdown(displayOrder, generation)
              : "";
        const built = makeTurnItem({
          id: itemId,
          threadId,
          runId,
          ordinal: localIdx + 1,
          iso: itemIso,
          kind,
          text,
        });
        segTurnItems.push(built.item);

        const windowItem: TimelineWindowItem = {
          conversationId,
          bindingId,
          bindingGeneration: generation,
          threadId,
          runId,
          projectId,
          turnItemId: built.item.id,
          messageId: built.messageId,
          displayOrder,
          textPreview: text.slice(0, 140),
          createdAt: itemIso,
          item: built.item,
        };
        convItems.push(windowItem);

        if (localIdx === 0 && generation > 1) {
          convAnchors.push({
            anchorId: AnchorId.make(`switch-${bot.botId}-${generation}`),
            conversationId,
            bindingId,
            threadId,
            turnItemId: built.item.id,
            displayOrder: NonNegativeInt.make(displayOrder),
            projectId,
            anchoredAt: itemIso,
            kind: "project_switch",
            title: `切换项目 · 段 ${generation}`,
            metadata: {
              previousProjectId: generation % 2 === 0 ? null : BENCHMARK_PROJECT_ID,
            },
            deletedAt: null,
            version: EntityVersion.make(1),
            createdAt: itemIso,
            updatedAt: itemIso,
          });
        }
        if (isPrimary && displayOrder % 150 === 0) {
          convAnchors.push({
            anchorId: AnchorId.make(`chapter-${bot.botId}-${displayOrder}`),
            conversationId,
            bindingId,
            threadId,
            turnItemId: built.item.id,
            displayOrder,
            projectId,
            anchoredAt: itemIso,
            kind: "user_mark",
            title: `阶段里程碑 #${displayOrder / 150}`,
            metadata: {},
            deletedAt: null,
            version: EntityVersion.make(1),
            createdAt: itemIso,
            updatedAt: itemIso,
          });
        }
        displayOrder += 1;
      }

      const baseProjection = makeThreadProjectionFixture();
      const updatedUtc = DateTime.makeUnsafe(segIso);
      const effectiveProjectId = projectId ?? BENCHMARK_SECONDARY_PROJECT_ID;
      const projection: OrchestrationV2ThreadProjection = {
        ...baseProjection,
        thread: {
          ...baseProjection.thread,
          id: threadId,
          projectId: effectiveProjectId,
          title: `${bot.name} Segment ${generation}`,
          providerInstanceId: BENCHMARK_PROVIDER_ID,
          modelSelection: {
            instanceId: BENCHMARK_PROVIDER_ID,
            model: "anthropic/claude-sonnet-4-5",
          },
          lineage: {
            rootThreadId: threadId,
            parentThreadId: null,
            relationshipToParent: null,
          },
          createdAt: updatedUtc,
          updatedAt: updatedUtc,
        },
        turnItems: segTurnItems,
        visibleTurnItems: segTurnItems.map((item, position) => ({
          position: NonNegativeInt.make(position),
          visibility: "local" as const,
          sourceThreadId: threadId,
          sourceItemId: item.id,
          item,
        })),
        updatedAt: updatedUtc,
      };
      threadProjections.set(threadId, projection);

      // Keep active bindings and recent segments in shell snapshot; older settled segments can be omitted or idle.
      if (generation >= SEGMENTS_PER_CONVERSATION - 3) {
        threadShells.push({
          id: threadId,
          projectId: effectiveProjectId,
          title: `${bot.name} Segment ${generation}`,
          providerInstanceId: BENCHMARK_PROVIDER_ID,
          modelSelection: {
            instanceId: BENCHMARK_PROVIDER_ID,
            model: "anthropic/claude-sonnet-4-5",
          },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "main",
          worktreePath: null,
          lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
          forkedFrom: null,
          queuePause: { version: NonNegativeInt.make(0), hold: null },
          activeProviderThreadId: null,
          createdBy: "user",
          creationSource: "web",
          latestRunId: null,
          activeRunId: null,
          status: "completed",
          pendingRuntimeRequest: null,
          latestVisibleMessage: null,
          latestUserMessageAt: updatedUtc,
          hasActionableProposedPlan: false,
          pendingBackgroundTasks: [],
          providerInstanceHistory: [BENCHMARK_PROVIDER_ID],
          itemCount: NonNegativeInt.make(segTurnItems.length),
          visibleItemCount: NonNegativeInt.make(segTurnItems.length),
          createdAt: updatedUtc,
          updatedAt: updatedUtc,
          archivedAt: null,
          settledOverride: null,
          settledAt: generation === SEGMENTS_PER_CONVERSATION ? null : updatedUtc,
          deletedAt: null,
        });
      }
    }

    const activeBindingId = segmentBindingId(bot.botId, SEGMENTS_PER_CONVERSATION);
    currentBindingsPayload.push({
      scope: { kind: "conversation", conversationId },
      bindingId: activeBindingId,
      version: SEGMENTS_PER_CONVERSATION,
      updatedAt: isoAtMinuteOffset(SEGMENTS_PER_CONVERSATION * 10 + perSegmentCount),
    });

    timelineItemsByConversation.set(conversationId, convItems);
    anchorsByConversation.set(conversationId, convAnchors);
  }

  const roomsPayload = BENCHMARK_ROOMS.map((room) => {
    conversationsPayload.push({
      conversationId: room.conversationId,
      kind: "room",
      roomId: room.roomId,
      version: 1,
      createdAt,
      updatedAt: createdAt,
    });
    return {
      roomId: room.roomId,
      conversationId: room.conversationId,
      name: room.name,
      coordinatorBotId: BENCHMARK_BOTS[0]!.botId,
      projectId: BENCHMARK_PROJECT_ID,
      nextSeq: 1,
      revision: 1,
      createdAt,
      updatedAt: createdAt,
    };
  });

  const roomMembersPayload = BENCHMARK_ROOMS.flatMap((room) =>
    BENCHMARK_BOTS.slice(0, 3).map((bot, idx) => ({
      roomId: room.roomId,
      botId: bot.botId,
      status: "active" as const,
      revision: idx + 1,
      joinedAt: createdAt,
      removedAt: null,
      updatedAt: createdAt,
    })),
  );

  const domainState = foldDomainProjectionStream([
    decodeStreamItem({
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor: decodeCursor({ streamId: "perf-stream", sequence: 42 }),
        bots: botsPayload,
        grants: grantsPayload,
        conversations: conversationsPayload,
        bindings: bindingsPayload,
        currentBindings: currentBindingsPayload,
        rooms: roomsPayload,
        roomMembers: roomMembersPayload,
      },
    }),
  ]);

  const primaryBot = BENCHMARK_BOTS[0]!;
  const primaryConversationId = mainConversationIdForBot(primaryBot.botId);
  const primaryItems = timelineItemsByConversation.get(primaryConversationId)!;
  const lastAssistant = primaryItems.findLast((entry) => entry.item.type === "assistant_message")!;

  const providers: readonly ServerProvider[] = [
    {
      instanceId: BENCHMARK_PROVIDER_ID,
      driverKind: "pi",
      displayName: "Pi Runtime",
      enabled: true,
      status: "ready",
      checkedAt: createdAt,
      models: Array.from({ length: 24 }, (_, idx) => ({
        slug: idx === 0 ? "anthropic/claude-sonnet-4-5" : `provider/model-${idx}`,
        name: idx === 0 ? "Claude Sonnet 4.5" : `Model ${idx}`,
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "effort",
              type: "select",
              label: "Reasoning effort",
              defaultValue: "high",
              options: [
                { id: "low", label: "Low" },
                { id: "medium", label: "Medium" },
                { id: "high", label: "High" },
              ],
            },
          ],
          supportsFastMode: false,
          supportsThinkingToggle: true,
          contextWindowTokens: 200_000,
        },
      })),
      slashCommands: [
        { name: "compact", description: "Compact current context" },
        { name: "review", description: "Review working tree changes" },
      ],
      skills: Array.from({ length: 12 }, (_, idx) => ({
        name: `skill-${idx}`,
        label: `Skill ${idx}`,
        description: `Workspace skill ${idx}`,
      })),
    } as unknown as ServerProvider,
  ];

  const shellSnapshot: OrchestrationV2ShellSnapshot = {
    schemaVersion: PositiveInt.make(1),
    snapshotSequence: NonNegativeInt.make(1),
    projects: [],
    threads: threadShells,
    archivedThreads: [],
  };

  return {
    environmentId: BENCHMARK_ENV_ID,
    primaryConversationId,
    conversationIds: BENCHMARK_BOTS.map((bot) => mainConversationIdForBot(bot.botId)),
    domainState,
    providers,
    timelineItemsByConversation,
    anchorsByConversation,
    threadProjections,
    shellSnapshot,
    activeStreamingTarget: {
      conversationId: primaryConversationId,
      bindingId: lastAssistant.bindingId,
      threadId: lastAssistant.threadId,
      turnItemId: lastAssistant.turnItemId,
    },
  };
}

export function createInMemoryTimelineQueries(input: {
  readonly conversationId: ConversationId;
  readonly items: readonly TimelineWindowItem[];
  readonly anchors: readonly TimelineAnchorL1[];
  readonly windowSize?: number;
  readonly getSnapshotVersion?: () => number;
  readonly getItems?: () => readonly TimelineWindowItem[];
}): TimelineQueries {
  const windowSize = input.windowSize ?? input.items.length;
  const readItems = () => input.getItems?.() ?? input.items;
  const readVersion = () => input.getSnapshotVersion?.() ?? 1;

  const sliceWindow = (
    startIndex: number,
    endIndex: number,
    targetOrder: number,
  ): TimelineWindowAroundResponse => {
    const all = readItems();
    const clampedStart = Math.max(0, startIndex);
    const clampedEnd = Math.min(all.length, endIndex);
    const slice = all.slice(clampedStart, clampedEnd);
    const minOrder = slice[0]?.displayOrder ?? 0;
    const maxOrder = slice.at(-1)?.displayOrder ?? 0;
    return {
      conversationId: input.conversationId,
      snapshotVersion: readVersion(),
      totalVisibleTurns: all.length,
      items: slice,
      anchor: null,
      targetDisplayOrder: targetOrder,
      anchorsInWindow: input.anchors.filter(
        (anchor) => anchor.displayOrder >= minOrder && anchor.displayOrder <= maxOrder,
      ),
      hasOlder: clampedStart > 0,
      hasNewer: clampedEnd < all.length,
      olderCursor: null,
      newerCursor: null,
    };
  };

  const buildRuler = (): TimelineRulerResponse => {
    const all = readItems();
    return {
      conversationId: input.conversationId,
      snapshotVersion: NonNegativeInt.make(readVersion()),
      totalVisibleTurns: NonNegativeInt.make(all.length),
      buckets: [],
      anchors: input.anchors,
    };
  };

  return {
    latest: async () => {
      const all = readItems();
      return sliceWindow(all.length - windowSize, all.length, all.at(-1)?.displayOrder ?? 0);
    },
    latestSnapshot: async () => {
      const all = readItems();
      return {
        ruler: buildRuler(),
        window: sliceWindow(all.length - windowSize, all.length, all.at(-1)?.displayOrder ?? 0),
      };
    },
    windowAround: async (request) => {
      const all = readItems();
      let targetIdx = all.length - 1;
      if ("anchorId" in request && request.anchorId) {
        const anchor = input.anchors.find((entry) => entry.anchorId === request.anchorId);
        if (anchor) {
          targetIdx = Math.max(
            0,
            all.findIndex((entry) => entry.displayOrder >= anchor.displayOrder),
          );
        }
      } else if ("turnItemId" in request && request.turnItemId) {
        const found = all.findIndex((entry) => entry.turnItemId === request.turnItemId);
        if (found >= 0) targetIdx = found;
      }
      const half = Math.max(20, Math.floor(windowSize / 2));
      const start = Math.max(0, targetIdx - half);
      const end = Math.min(all.length, targetIdx + half);
      return sliceWindow(start, end, all[targetIdx]?.displayOrder ?? 0);
    },
  };
}

import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  Bot,
  BotId,
  ConversationId,
  EntityVersion,
  ProjectId,
  RoomId,
  RunAttemptId,
  RunId,
  ThreadId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { ActiveFileWriter } from "~/domains/files/writer-status/FileWriterBanner";

export type ActiveWriterStopTarget =
  | {
      readonly kind: "work";
      readonly workItemId: WorkItemId;
      readonly version: EntityVersion;
    }
  | {
      readonly kind: "main";
      readonly botId: BotId;
      readonly runId: RunId;
      readonly runAttemptVersion: RunAttemptId;
    }
  | {
      readonly kind: "fork";
      readonly forkConversationId: ConversationId;
      readonly runId: RunId;
      readonly expectedVersion: RunAttemptId;
    }
  | {
      readonly kind: "room";
      readonly roomId: RoomId;
      readonly botId: BotId;
      readonly runId: RunId;
      readonly runAttemptVersion?: RunAttemptId;
    };

export interface ThreadRunActivityHint {
  readonly threadId: ThreadId;
  readonly activeRunId: RunId;
  readonly runAttemptVersion?: RunAttemptId;
}

export interface ResolvedProjectActiveWriter {
  readonly writerId: string;
  readonly writer: ActiveFileWriter;
  readonly threadId: ThreadId | null;
  readonly stopTarget: ActiveWriterStopTarget | null;
}

function toBotAvatarProps(bot: Bot | undefined): Pick<ActiveFileWriter, "portraitSrc"> {
  if (!bot?.avatar) return {};
  return { portraitSrc: bot.avatar };
}

export function resolveProjectActiveWriter(input: {
  readonly projectId: ProjectId | null;
  readonly domainState: DomainProjectionState;
  readonly activeThreadRuns?: ReadonlyMap<ThreadId, ThreadRunActivityHint>;
}): ResolvedProjectActiveWriter | null {
  if (input.projectId === null) return null;

  for (const item of Object.values(input.domainState.workItems)) {
    if (item.projectId !== input.projectId || item.status !== "running") continue;
    const responsibleBot = input.domainState.bots[item.responsibleBotId];
    const currentAttempt =
      item.currentAttemptId !== null
        ? input.domainState.workAttempts[item.currentAttemptId]
        : undefined;
    const workerName = item.title ?? responsibleBot?.name ?? "Worker";
    return {
      writerId: `work:${item.workItemId}:${item.version}`,
      writer: {
        kind: "worker",
        name: workerName,
        ...(responsibleBot ? { responsibleBotName: responsibleBot.name } : {}),
        ...(responsibleBot?.avatar ? { responsibleBotPortraitSrc: responsibleBot.avatar } : {}),
      },
      threadId: currentAttempt?.childThreadId ?? null,
      stopTarget: {
        kind: "work",
        workItemId: item.workItemId,
        version: item.version,
      },
    };
  }

  if (!input.activeThreadRuns || input.activeThreadRuns.size === 0) {
    return null;
  }

  for (const binding of Object.values(input.domainState.bindings)) {
    if (binding.status !== "valid" || binding.projectId !== input.projectId) continue;
    const activeRun = input.activeThreadRuns.get(binding.threadId);
    if (!activeRun) continue;
    const bot = input.domainState.bots[binding.botId];
    const writer: ActiveFileWriter = {
      kind: binding.kind === "ephemeral_worker" ? "worker" : "bot",
      name: bot?.name ?? "Assistant",
      ...toBotAvatarProps(bot),
    };

    if (binding.kind === "bot_main" && activeRun.runAttemptVersion !== undefined) {
      return {
        writerId: `main:${binding.botId}:${activeRun.activeRunId}`,
        writer,
        threadId: binding.threadId,
        stopTarget: {
          kind: "main",
          botId: binding.botId,
          runId: activeRun.activeRunId,
          runAttemptVersion: activeRun.runAttemptVersion,
        },
      };
    }

    if (
      binding.kind === "bot_fork" &&
      binding.conversationId !== null &&
      activeRun.runAttemptVersion !== undefined
    ) {
      const fork = input.domainState.forks[binding.conversationId];
      if (fork) {
        return {
          writerId: `fork:${fork.forkConversationId}:${activeRun.activeRunId}`,
          writer,
          threadId: binding.threadId,
          stopTarget: {
            kind: "fork",
            forkConversationId: fork.forkConversationId,
            runId: activeRun.activeRunId,
            expectedVersion: activeRun.runAttemptVersion,
          },
        };
      }
    }

    if (binding.kind === "room_member" && binding.conversationId !== null) {
      const conversation = input.domainState.conversations[binding.conversationId];
      if (conversation && conversation.kind === "room") {
        return {
          writerId: `room:${conversation.roomId}:${binding.botId}:${activeRun.activeRunId}`,
          writer,
          threadId: binding.threadId,
          stopTarget: {
            kind: "room",
            roomId: conversation.roomId,
            botId: binding.botId,
            runId: activeRun.activeRunId,
            ...(activeRun.runAttemptVersion === undefined
              ? {}
              : { runAttemptVersion: activeRun.runAttemptVersion }),
          },
        };
      }
    }

    return {
      writerId: `binding:${binding.bindingId}:${activeRun.activeRunId}`,
      writer,
      threadId: binding.threadId,
      stopTarget: null,
    };
  }

  return null;
}

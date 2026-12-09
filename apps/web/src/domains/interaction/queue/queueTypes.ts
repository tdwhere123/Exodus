import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import type { MainHeldQueueDisposition } from "@exodus/contracts/conversation";
import type { OrchestrationV2Command } from "@exodus/contracts/execution";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type {
  BotId,
  ConversationId,
  RoomId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";

export interface QueuedConversationItem {
  readonly runId: RunId;
  readonly revision: number;
  readonly text: string;
  readonly status: "queued" | "starting" | "running" | "cancelled" | "completed";
  readonly hasEditableText: boolean;
  readonly hasOutputSchema: boolean;
  readonly canSteer: boolean;
  readonly attachmentsCount: number;
}

export type ConversationQueueLoadState =
  | { readonly status: "unbound" }
  | { readonly status: "no_thread" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message?: string | undefined }
  | { readonly status: "ready" };

export interface ConversationQueueState {
  readonly scope:
    | { readonly kind: "main"; readonly botId: BotId }
    | { readonly kind: "fork"; readonly forkConversationId: ConversationId }
    | { readonly kind: "room_member"; readonly roomId: RoomId; readonly botId: BotId };
  readonly threadId?: ThreadId | null | undefined;
  readonly loadState?: ConversationQueueLoadState | undefined;
  readonly activeRun: {
    readonly runId: RunId;
    readonly attemptVersion: RunAttemptId;
    readonly canSteer: boolean;
  } | null;
  readonly queuedItems: ReadonlyArray<QueuedConversationItem>;
  readonly pausedQueue: {
    readonly isPaused: boolean;
    readonly pauseVersion: number;
    readonly heldCount: number;
  };
  readonly resourceWait: PhysicalResourceWaitSummary | null;
}

export interface QueueReorderTarget {
  readonly runId: RunId;
  readonly expectedRevision: number;
  readonly direction: "up" | "down";
}

export type OrchestrationQueueCommand = Extract<
  OrchestrationV2Command,
  {
    readonly type: "queued-run.edit" | "queued-run.cancel" | "queued-message.promote-to-steer";
  }
>;

export type QueueDispatchAction = CommandEnvelope | OrchestrationQueueCommand;

export interface QueuedSendDisposition {
  readonly kind: MainHeldQueueDisposition["action"];
  readonly expectedPauseVersion: number;
}

export type QueueReceiptOutcome =
  | { readonly kind: "success" }
  | { readonly kind: "conflict"; readonly reason: "version_conflict" | "target_invalidated" }
  | { readonly kind: "unknown" }
  | { readonly kind: "error" };

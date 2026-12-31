import type { ChatAttachment } from "@exodus/contracts/content";
import type {
  ModelSelection,
  ProviderRequestComposition,
  ExecutionTurnItem,
  ExecutionProviderThread,
  ExecutionProviderTurn,
  ProviderInteractionMode,
  ProviderSetupError,
  ProviderUserInputAnswers,
  RuntimeMode,
  TurnTokenUsage,
} from "@exodus/contracts/execution";
import type {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";

import type { AgentRuntimeAuthController } from "./auth/AgentRuntimeAuthController.ts";
import type {
  AgentRuntimeSetModelInput,
  AgentRuntimeSetModelResult,
  AgentRuntimeCatalogInput,
  AgentRuntimeCatalogSnapshot,
  AgentRuntimeCompleteTextInput,
  AgentRuntimeCompleteTextResult,
} from "./catalog/runtimeModelContracts.ts";
import type {
  AgentRuntimeCompactInput,
  AgentRuntimeCompactResult,
} from "./adapter/maintenanceCompaction.ts";
import type {
  AgentRuntimeReadTranscriptInput,
  AgentRuntimeReadTranscriptResult,
} from "./adapter/runtimeTranscript.ts";
import type { LocalPiRootIdentity } from "./adapter/ProviderHost.ts";
import type { ExecutionRunIdentity, McpProviderSessionConfig } from "./sessions/mcpSession.ts";
import type { McpCapability } from "./sessions/ProviderMcpCredentialPort.ts";

export class AgentRuntimeSessionError extends Schema.TaggedError<AgentRuntimeSessionError>()(
  "AgentRuntimeSessionError",
  {
    driver: Schema.String,
    operation: Schema.Literals([
      "openSession",
      "startTurn",
      "steer",
      "abort",
      "respondToInteraction",
      "compact",
      "forkSession",
      "readTranscript",
      "setModel",
      "listCatalog",
      "completeText",
    ]),
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Runtime ${this.driver} failed during ${this.operation}: ${this.detail}`;
  }
}

export class AgentRuntimeUnavailableError extends Schema.TaggedError<AgentRuntimeUnavailableError>()(
  "AgentRuntimeUnavailableError",
  {
    driver: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Runtime ${this.driver} unavailable: ${this.detail}`;
  }
}

export type AgentRuntimeError =
  | AgentRuntimeSessionError
  | AgentRuntimeUnavailableError
  | ProviderSetupError;

// 4 Host Ports (anti-corruption boundary between Host and Agent Runtime)

export interface ExecutionPermitContextAssembly {
  readonly assemblyId: string;
  readonly stablePrefix: string;
  readonly dynamicContext?: string | undefined;
  readonly currentRequest?: string | undefined;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
}

export interface ExecutionPermitBarrier {
  readonly runIdentity: ExecutionRunIdentity;
  readonly barrierEndpoint: string;
  readonly barrierToken: string;
  readonly armContext: (
    stablePrefix: string,
    assemblyId: string,
  ) => Effect.Effect<string | undefined>;
  readonly finishContext: (deliveryId: string) => Effect.Effect<void>;
  readonly registerSteerContext?: (
    deliveryId: string,
    assemblyId: string,
  ) => Effect.Effect<boolean>;
  readonly finishSteerContext?: (deliveryId: string, assemblyId: string) => Effect.Effect<void>;
}

/** Run-bound permit and pre-send context assembly gate enforced by the host. */
export class ExecutionPermitPort extends Context.Service<
  ExecutionPermitPort,
  {
    readonly fromSessionConfig: (
      config: McpProviderSessionConfig | undefined,
    ) => ExecutionPermitBarrier | undefined;
  }
>()("@exodus/provider-core/server/AgentRuntimeProtocol/ExecutionPermitPort") {}

/** Child process lifecycle and local runtime root registration port. */
export class ResourceTrackerPort extends Context.Service<
  ResourceTrackerPort,
  {
    readonly trackAgent: () => () => void;
    readonly trackLocalPiRoot: (root: LocalPiRootIdentity) => Effect.Effect<Effect.Effect<void>>;
  }
>()("@exodus/provider-core/server/AgentRuntimeProtocol/ResourceTrackerPort") {}

export interface ModelAuthDirectory {
  readonly semaphore: Semaphore.Semaphore;
  changingCount: number;
}

/** One scoped lock and credential-change gate per canonical agent directory. */
export class ModelAuthPort extends Context.Service<
  ModelAuthPort,
  {
    readonly acquireDirectory: (
      key: string,
    ) => Effect.Effect<ModelAuthDirectory, never, Scope.Scope>;
  }
>()("@exodus/provider-core/server/AgentRuntimeProtocol/ModelAuthPort") {}

/** Only the host session owner may issue or renew credentials. */
export class McpEndpointPort extends Context.Service<
  McpEndpointPort,
  {
    readonly readActive: (
      threadId: ThreadId,
    ) => Effect.Effect<McpProviderSessionConfig | undefined>;
  }
>()("@exodus/provider-core/server/AgentRuntimeProtocol/McpEndpointPort") {}

export type AgentRuntimeHostPorts =
  | ExecutionPermitPort
  | ResourceTrackerPort
  | ModelAuthPort
  | McpEndpointPort;

// Operations Input & Output Contracts

export interface AgentRuntimeToolCeiling {
  readonly allowedToolIds: ReadonlyArray<string>;
}

export interface AgentRuntimeOpenSessionInput {
  readonly sessionId: string;
  readonly threadId: ThreadId;
  readonly instanceId: ProviderInstanceId;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly resumeNativeSessionId?: string | undefined;
  readonly systemPromptAppend?: string | undefined;
  readonly toolCeiling?: AgentRuntimeToolCeiling | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly executionIdentity?: ExecutionRunIdentity | undefined;
  readonly maintenanceOperationId?: string | undefined;
  readonly allowedSkills?:
    | ReadonlyArray<{ readonly name: string; readonly path: string }>
    | undefined;
  readonly mcpConfig?: McpProviderSessionConfig | undefined;
  readonly expectedCapabilities?: ReadonlyMap<McpCapability, boolean> | undefined;
  readonly ephemeral?: boolean | undefined;
}

export interface AgentRuntimeStartTurnInput {
  readonly turnId: string;
  readonly prompt: string;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  readonly modelSelection?: ModelSelection | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly systemPromptAppend?: string | undefined;
  readonly inlineContextLength?: number | undefined;
  readonly commandOnly?: boolean | undefined;
  readonly contextAssembly?: ExecutionPermitContextAssembly | undefined;
  readonly serviceTier?: string | undefined;
}

export interface AgentRuntimeStartTurnResult {
  readonly turnId: string;
  readonly startedAt: DateTime.Utc;
  readonly disposition: "started" | "queued" | "handled";
  readonly modelSelection: ModelSelection;
}

export interface AgentRuntimeSteerInput {
  readonly turnId: string;
  readonly messageId: string;
  readonly prompt: string;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  readonly mode: "steer" | "followUp";
  readonly modelSelection?: ModelSelection | undefined;
  readonly contextAssembly?: ExecutionPermitContextAssembly | undefined;
}

type SteerReceipt = NonNullable<
  Extract<ExecutionTurnItem, { type: "user_message" }>["steerReceipt"]
>;

export interface AgentRuntimeSteerResult {
  readonly status: Exclude<SteerReceipt, "cleared" | "consumed">;
}

export type AgentRuntimeSteerClear<Id extends string = MessageId> =
  | { readonly status: "cleared"; readonly unreadMessageIds: ReadonlyArray<Id> }
  | { readonly status: "unknown" };

export interface AgentRuntimeAbortInput {
  readonly turnId?: string | undefined;
  readonly reason?: "interrupt" | "cancel" | "shutdown" | undefined;
  readonly commandId?: string | undefined;
}

export interface AgentRuntimeInteractionResponseInput {
  readonly requestId: string;
  readonly method: "select" | "confirm" | "input" | "editor" | "ask_user";
  readonly decision?: "accept" | "decline" | "cancel" | undefined;
  readonly answers?: ProviderUserInputAnswers | undefined;
  readonly text?: string | undefined;
  readonly confirmed?: boolean | undefined;
  readonly cancelled?: boolean | undefined;
}

export interface AgentRuntimeContextUsage {
  readonly lastRequest?: ProviderRequestComposition | undefined;
  readonly usedTokens: number;
  readonly maxTokens?: number | undefined;
  readonly autoCompactThreshold?: number | undefined;
  readonly promptCacheTtlMs?: number | undefined;
  readonly promptCacheExpiresAt?: string | undefined;
}

// A weak first successor cannot be skipped in favor of a later strong entry.
export function nativeForkSuccessor<
  T extends {
    readonly ordinal: number;
    readonly nativeTurnRef: unknown;
    readonly nativeThreadRef?: { readonly nativeId: string | null } | null | undefined;
  },
>(turns: readonly T[], targetOrdinal: number, source?: string | null) {
  let boundary: T | undefined;
  for (const turn of turns) {
    if (
      turn.ordinal > targetOrdinal &&
      turn.nativeTurnRef !== null &&
      (source == null || turn.nativeThreadRef?.nativeId === source) &&
      (!boundary || turn.ordinal < boundary.ordinal)
    )
      boundary = turn;
  }
  return boundary;
}

export interface AgentRuntimeForkSource {
  readonly sourceProviderThread: ExecutionProviderThread;
  readonly sourceProviderTurns?: ReadonlyArray<ExecutionProviderTurn>;
  readonly providerTurnId?: ProviderTurnId;
  readonly strictNativeFork?: boolean;
  readonly expectedForkCut?: { readonly sessionFile: string; readonly entryId: string };
}

export type AgentRuntimeForkInput = AgentRuntimeForkSource | { readonly entryId?: string };

export interface AgentRuntimeForkResult {
  readonly sessionId: string;
  readonly forkEntryId?: string | undefined;
  readonly text?: string | undefined;
  readonly cancelled: boolean;
  readonly retainedEntryIds?: ReadonlyArray<string> | undefined;
}

// Runtime observations consumed by the host (zero V2 orchestration types).

export type AgentRuntimeOutcome = "completed" | "interrupted" | "cancelled" | "failed";

export interface AgentRuntimeAskUserOption {
  readonly label: string;
  readonly description: string;
  readonly value: string;
}

export interface AgentRuntimeAskUserQuestion {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  readonly initialAnswer?: string | undefined;
  readonly options: ReadonlyArray<AgentRuntimeAskUserOption>;
}

export type AgentRuntimeEvent =
  | ({
      readonly type: "content.updated";
      readonly turnId: string;
      readonly timestamp: DateTime.Utc;
      readonly contentIndex: number;
      readonly kind: "text" | "reasoning";
      /** Full block, including text consumed before a child handoff. */
      readonly text: string;
    } & ({ readonly phase: "delta"; readonly delta: string } | { readonly phase: "completed" }))
  | {
      readonly type: "tool.started";
      readonly turnId: string;
      readonly timestamp: DateTime.Utc;
      readonly toolCallId: string;
      readonly toolName: string;
      readonly parentToolCallId?: string | undefined;
      readonly args: unknown;
    }
  | {
      readonly type: "tool.delta";
      readonly turnId: string;
      readonly timestamp: DateTime.Utc;
      readonly toolCallId: string;
      readonly toolName?: string | undefined;
      readonly parentToolCallId?: string | undefined;
      readonly delta: string;
      readonly totalBytes?: number | undefined;
    }
  | {
      readonly type: "tool.completed";
      readonly turnId: string;
      readonly timestamp: DateTime.Utc;
      readonly toolCallId: string;
      readonly toolName: string;
      readonly parentToolCallId?: string | undefined;
      readonly isError: boolean;
      readonly outputText?: string | undefined;
      readonly structuredOutput?: unknown;
      readonly details?: unknown;
    }
  | {
      readonly type: "interaction.requested";
      readonly requestId: string;
      readonly turnId?: string | undefined;
      readonly timestamp: DateTime.Utc;
      readonly kind: "select" | "confirm" | "input" | "editor" | "ask_user" | "status_notice";
      readonly title: string;
      readonly message?: string | undefined;
      readonly placeholder?: string | undefined;
      readonly prefill?: string | undefined;
      readonly options?: ReadonlyArray<string> | undefined;
      readonly approvalKind?: "command" | "file-change" | undefined;
      readonly approvalScopeKey?: string | undefined;
      readonly severity?: "info" | "warning" | "error" | undefined;
      readonly statusKey?: string | undefined;
      readonly statusText?: string | undefined;
      readonly expiresAtMs?: number | null | undefined;
      readonly requiresResponse: boolean;
      readonly askUserQuestions?: ReadonlyArray<AgentRuntimeAskUserQuestion> | undefined;
    }
  | {
      readonly type: "interaction.resolved";
      readonly requestId: string;
      readonly turnId?: string | undefined;
      readonly timestamp: DateTime.Utc;
      /** A response ACK confirms transport only; the Host owns its already-committed receipt. */
      readonly origin: "response" | "runtime";
      readonly status: "responded" | "cancelled" | "expired";
    }
  | ({
      readonly type: "compaction.updated";
      readonly turnId?: string | undefined;
      readonly timestamp: DateTime.Utc;
      readonly reason: "manual" | "threshold" | "overflow";
    } & (
      | { readonly phase: "started" }
      | {
          readonly phase: "completed";
          readonly aborted: boolean;
          readonly willRetry: boolean;
          readonly summary?: string | undefined;
          readonly tokensBefore?: number | undefined;
          readonly tokensAfter?: number | undefined;
          readonly firstKeptEntryId?: string | null | undefined;
          readonly errorMessage?: string | undefined;
        }
    ))
  | {
      readonly type: "steer.updated";
      readonly turnId?: string | undefined;
      readonly timestamp: DateTime.Utc;
      readonly status: SteerReceipt;
      readonly messageId?: string | undefined;
      readonly steering: ReadonlyArray<string>;
      readonly followUp: ReadonlyArray<string>;
    }
  | {
      readonly type: "turn.settled";
      readonly turnId: string;
      readonly timestamp: DateTime.Utc;
      readonly outcome: AgentRuntimeOutcome;
      readonly nativeSessionId?: string | undefined;
      readonly nativeEntryId?: string | undefined;
      readonly retainedEntryIds?: ReadonlyArray<string> | undefined;
      readonly assistantText?: string | undefined;
      /** Undefined when usage is unknown; unknown usage is never coerced to 0. */
      readonly tokenUsage?: TurnTokenUsage | undefined;
      readonly contextUsage?: AgentRuntimeContextUsage | undefined;
      readonly stopReason?: string | undefined;
      readonly errorMessage?: string | undefined;
      readonly activeModel?: string | undefined;
    };

export interface AgentRuntimeSession {
  readonly sessionId: string;
  readonly nativeSessionId: Effect.Effect<string | null>;
  readonly events: Stream.Stream<AgentRuntimeEvent, AgentRuntimeError>;
  readonly startTurn: (
    input: AgentRuntimeStartTurnInput,
  ) => Effect.Effect<AgentRuntimeStartTurnResult, AgentRuntimeError>;
  readonly steer: (
    input: AgentRuntimeSteerInput,
  ) => Effect.Effect<AgentRuntimeSteerResult, AgentRuntimeError>;
  readonly abort: (
    input?: AgentRuntimeAbortInput,
  ) => Effect.Effect<AgentRuntimeSteerClear | void, AgentRuntimeError>;
  readonly respondToInteraction: (
    input: AgentRuntimeInteractionResponseInput,
  ) => Effect.Effect<void, AgentRuntimeError>;
  readonly compact: (
    input?: AgentRuntimeCompactInput,
  ) => Effect.Effect<AgentRuntimeCompactResult, AgentRuntimeError>;
  readonly forkSession: (
    input: AgentRuntimeForkInput,
  ) => Effect.Effect<AgentRuntimeForkResult, AgentRuntimeError>;
  readonly readTranscript: (
    input?: AgentRuntimeReadTranscriptInput,
  ) => Effect.Effect<AgentRuntimeReadTranscriptResult, AgentRuntimeError>;
  readonly setModel: (
    input: AgentRuntimeSetModelInput,
  ) => Effect.Effect<AgentRuntimeSetModelResult, AgentRuntimeError>;
  readonly getModelContextWindow?: (modelSelection: ModelSelection) => number | undefined;
}

export interface AgentRuntimeDriver<R = never> {
  readonly driverKind: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly openSession: (
    input: AgentRuntimeOpenSessionInput,
  ) => Effect.Effect<AgentRuntimeSession, AgentRuntimeError, Scope.Scope | R>;
  readonly listCatalog: (
    input?: AgentRuntimeCatalogInput,
  ) => Effect.Effect<AgentRuntimeCatalogSnapshot, AgentRuntimeError, R>;
  readonly completeText: (
    input: AgentRuntimeCompleteTextInput,
  ) => Effect.Effect<AgentRuntimeCompleteTextResult, AgentRuntimeError, R>;
  readonly auth?: AgentRuntimeAuthController | undefined;
}

import type { ChatAttachment } from "@exodus/contracts/content";
import type {
  ModelSelection,
  ProviderAuthRespondInput,
  ProviderAuthState,
  ProviderInteractionMode,
  ProviderOptionDescriptor,
  ProviderSetupError,
  ProviderUserInputAnswers,
  RuntimeMode,
  TurnTokenUsage,
} from "@exodus/contracts/execution";
import type {
  ServerProvider,
  ServerProviderModel,
  ServerProviderSkill,
  ServerProviderSlashCommand,
  ServerProviderSubProvider,
  ServerProviderUpdateRequiredModel,
} from "@exodus/contracts/host";
import type {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";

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

export const executionPermitPortDefaultLayer = Layer.succeed(ExecutionPermitPort, {
  fromSessionConfig: (config) =>
    config?.execution === undefined
      ? undefined
      : {
          runIdentity: {
            runId: config.execution.runId,
            bindingId: config.execution.bindingId,
            bindingGeneration: config.execution.bindingGeneration,
          },
          barrierEndpoint: config.execution.barrierEndpoint,
          barrierToken: config.execution.barrierToken,
          armContext: config.execution.armContext ?? (() => Effect.undefined),
          finishContext: config.execution.finishContext ?? (() => Effect.void),
          ...(config.execution.registerSteerContext
            ? { registerSteerContext: config.execution.registerSteerContext }
            : {}),
          ...(config.execution.finishSteerContext
            ? { finishSteerContext: config.execution.finishSteerContext }
            : {}),
        },
});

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

export const modelAuthPortDefaultLayer = Layer.effect(
  ModelAuthPort,
  Effect.sync(() => {
    const directories = new Map<string, ModelAuthDirectory & { references: number }>();
    return {
      acquireDirectory: (key: string) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            let directory = directories.get(key);
            if (!directory) {
              directory = { semaphore: Semaphore.makeUnsafe(1), changingCount: 0, references: 0 };
              directories.set(key, directory);
            }
            directory.references += 1;
            return directory;
          }),
          (directory) =>
            Effect.sync(() => {
              directory.references -= 1;
              // A credential write may still be unwinding when its controller scope closes.
              if (directory.references === 0 && directory.changingCount === 0)
                directories.delete(key);
            }),
        ),
    };
  }),
);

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

export interface AgentRuntimeWorkspacePolicy {
  readonly rootCwd: string | null;
  readonly cwd: string | null;
  readonly writableRoots?: ReadonlyArray<string> | undefined;
}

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
  readonly workspacePolicy?: AgentRuntimeWorkspacePolicy | undefined;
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
  readonly steeringBehavior?: "steer" | "followUp" | undefined;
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
  readonly turnId?: string | undefined;
  readonly messageId?: string | undefined;
  readonly prompt: string;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  readonly mode: "steer" | "followUp";
  readonly modelSelection?: ModelSelection | undefined;
  readonly contextAssembly?: ExecutionPermitContextAssembly | undefined;
}

export interface AgentRuntimeSteerResult {
  readonly status: "handled" | "queued" | "cleared" | "unknown";
  readonly unconsumedMessageIds?: ReadonlyArray<string> | undefined;
}

export interface AgentRuntimeAbortInput {
  readonly turnId?: string | undefined;
  readonly reason?: "interrupt" | "cancel" | "shutdown" | undefined;
  readonly abortCompaction?: boolean | undefined;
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

export interface AgentRuntimeCompactMaintenanceInput {
  readonly sessionId: string;
  readonly settledRunId: RunId;
  readonly operationId: string;
  readonly startDeadlineMs: number;
}

export type AgentRuntimeCompactOutcome =
  | {
      readonly status: "completed";
      readonly sessionFile: string;
      readonly entryId: string;
      readonly firstKeptEntryId: string | null;
      readonly summaryText: string;
      readonly beforeTokenCount: number;
      readonly afterTokenCount: number | null;
      readonly coveredUserEntryIds: readonly string[];
      readonly completedAt: DateTime.Utc;
    }
  | { readonly status: "skipped" | "cancelled" | "failed" | "unknown"; readonly reason: string };

export interface AgentRuntimeCompactInput {
  readonly instructions?: string | undefined;
  readonly idleMaintenance?: AgentRuntimeCompactMaintenanceInput | undefined;
}

export interface AgentRuntimeCompactResult {
  readonly summary: string | null;
  readonly tokensBefore: number | null;
  readonly firstKeptEntryId: string | null;
  readonly empty: boolean;
  readonly outcome?: AgentRuntimeCompactOutcome | undefined;
}

export interface AgentRuntimeContextUsage {
  readonly usedTokens: number;
  readonly maxTokens?: number | undefined;
  readonly autoCompactThreshold?: number | undefined;
  readonly promptCacheTtlMs?: number | undefined;
  readonly promptCacheExpiresAt?: string | undefined;
}

export interface AgentRuntimeForkInput {
  readonly sourceSessionId?: string | undefined;
  readonly entryId?: string | undefined;
  readonly targetEntryId?: string | undefined;
  readonly targetCompletedAtMs?: number | undefined;
  readonly beforeTimestampMs?: number | undefined;
  readonly strictBoundary?: boolean | undefined;
}

export interface AgentRuntimeForkResult {
  readonly sessionId: string;
  readonly forkEntryId?: string | undefined;
  readonly text?: string | undefined;
  readonly cancelled: boolean;
  readonly retainedEntryIds?: ReadonlyArray<string> | undefined;
}

export interface AgentRuntimeTranscriptEntry {
  readonly id: string;
  readonly parentId: string | null;
  readonly type: string;
  readonly timestamp?: string | undefined;
  readonly role?: string | undefined;
  readonly summary?: string | undefined;
}

export interface AgentRuntimeReadTranscriptInput {
  readonly sinceEntryId?: string | undefined;
  readonly includeSkills?: boolean | undefined;
}

export interface AgentRuntimeReadTranscriptResult {
  readonly executionLocation?: { readonly host: string; readonly cwd: string };
  readonly sessionId: string | undefined;
  readonly leafId: string | null;
  readonly activeModel?: string | undefined;
  readonly thinkingLevel?: string | undefined;
  readonly skills?: ReadonlyArray<{ readonly name: string; readonly path: string }> | undefined;
  readonly entries: ReadonlyArray<AgentRuntimeTranscriptEntry>;
  readonly lastAssistantText?: string | null | undefined;
}

export interface AgentRuntimeSetModelInput {
  readonly modelSelection: ModelSelection;
  readonly persist?: boolean | undefined;
}

export interface AgentRuntimeSetModelResult {
  readonly modelSlug: string;
  readonly thinkingLevel?: string | undefined;
  readonly contextWindow?: number | undefined;
}

export interface AgentRuntimeCatalogInput {
  readonly cwd?: string | undefined;
}

export interface AgentRuntimeCatalogSnapshot {
  readonly provider: ServerProvider;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly slashCommands: ReadonlyArray<ServerProviderSlashCommand>;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
  readonly subProviders?: ReadonlyArray<ServerProviderSubProvider> | undefined;
  readonly updateRequiredModels?: ReadonlyArray<ServerProviderUpdateRequiredModel> | undefined;
}

export interface AgentRuntimeCompleteTextInput {
  readonly cwd: string;
  readonly prompt: string;
  readonly systemPrompt?: string | undefined;
  readonly modelSelection: ModelSelection;
  readonly jsonSchema?: Schema.Top | undefined;
}

export interface AgentRuntimeCompleteTextResult {
  readonly text: string;
  /** Undefined when usage is unknown; unknown usage is never coerced to 0. */
  readonly tokenUsage?: TurnTokenUsage | undefined;
}

// 9 Normalized Event Families (zero V2 orchestration types)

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
  | {
      readonly type: "turn.started";
      readonly turnId: string;
      readonly timestamp: DateTime.Utc;
      readonly nativeSessionId?: string | undefined;
      readonly activeModel?: string | undefined;
      readonly thinkingLevel?: string | undefined;
      readonly optionDescriptors?: ReadonlyArray<ProviderOptionDescriptor> | undefined;
    }
  | {
      readonly type: "content.delta";
      readonly turnId: string;
      readonly timestamp: DateTime.Utc;
      readonly contentIndex: number;
      readonly kind: "text" | "reasoning";
      readonly delta: string;
      /** Full block through this delta, including text consumed before a child handoff. */
      readonly text: string;
    }
  | {
      readonly type: "content.completed";
      readonly turnId: string;
      readonly timestamp: DateTime.Utc;
      readonly contentIndex: number;
      readonly kind: "text" | "reasoning";
      readonly text: string;
    }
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
  | {
      readonly type: "compaction.started";
      readonly turnId?: string | undefined;
      readonly timestamp: DateTime.Utc;
      readonly reason: "manual" | "threshold" | "overflow";
    }
  | {
      readonly type: "compaction.completed";
      readonly turnId?: string | undefined;
      readonly timestamp: DateTime.Utc;
      readonly reason: "manual" | "threshold" | "overflow";
      readonly aborted: boolean;
      readonly willRetry: boolean;
      readonly summary?: string | undefined;
      readonly tokensBefore?: number | undefined;
      readonly tokensAfter?: number | undefined;
      readonly firstKeptEntryId?: string | null | undefined;
      readonly errorMessage?: string | undefined;
    }
  | {
      readonly type: "retry.updated";
      readonly turnId?: string | undefined;
      readonly timestamp: DateTime.Utc;
      readonly status: "scheduled" | "attempt_started" | "succeeded" | "exhausted";
      readonly attempt: number;
      readonly maxAttempts?: number | undefined;
      readonly delayMs?: number | undefined;
      readonly errorMessage?: string | undefined;
    }
  | {
      readonly type: "steer.updated";
      readonly turnId?: string | undefined;
      readonly timestamp: DateTime.Utc;
      readonly status: "queued" | "consumed" | "cleared" | "uncertain";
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

export interface AgentRuntimeAuthController {
  readonly isChangingCredentials?: Effect.Effect<boolean>;
  readonly withAccess?: <A, E, R>(
    task: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | ProviderSetupError, R | Scope.Scope>;
  readonly invalidate?: Effect.Effect<void>;
  readonly refreshMethods?: Effect.Effect<void>;
  readonly start: (
    ownerSessionId: string,
    stopSessions?: Effect.Effect<void, ProviderSetupError>,
    methodId?: string,
    returnUrl?: string,
    callbackMode?: "server" | "client",
    onCredentialsChanged?: Effect.Effect<void>,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly respond?: (
    ownerSessionId: string,
    req: ProviderAuthRespondInput,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly complete: (
    ownerSessionId: string,
    req: { readonly flowId: string; readonly callbackUrl: string },
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly cancel: (
    ownerSessionId: string,
    flowId: string,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly removeMethod?: (
    methodId: string,
    stopSessions?: Effect.Effect<void, ProviderSetupError>,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly logout: (
    stopSessions: Effect.Effect<void, ProviderSetupError>,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly subscribe: (ownerSessionId: string) => Stream.Stream<ProviderAuthState>;
}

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
  ) => Effect.Effect<AgentRuntimeSteerResult | void, AgentRuntimeError>;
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

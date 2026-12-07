import {
  BindingId,
  CheckpointId,
  EntityVersion,
  CheckpointScopeId,
  MessageId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
} from "@exodus/contracts/protocol/identity";
import {
  ModelSelection,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
} from "@exodus/contracts/execution";
import * as Schema from "effect/Schema";
import { RichActionId, RichViewId } from "@exodus/contracts/content";

import {
  ExodusDispatchEffect,
  ExodusWorkerAnswerEffect,
} from "../../../protocol/command/DispatchEffect.ts";

export const OrchestrationEffectRequestV2 = Schema.Union([
  ExodusDispatchEffect,
  ExodusWorkerAnswerEffect,
  Schema.Struct({
    type: Schema.Literal("exodus.rich.continue"),
    actionId: RichActionId,
    viewId: RichViewId,
    sourceVersion: EntityVersion,
    bindingId: BindingId,
    bindingGeneration: Schema.Int,
    text: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("exodus.main-question.continue"),
    requestId: RuntimeRequestId,
    bindingId: BindingId,
    bindingGeneration: Schema.Int,
    text: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-runtime.continue"),
    sourceRunId: RunId,
    processLossCount: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    /** Set when the provider process exited under a live server; absent means a server restart. */
    cause: Schema.optional(Schema.Literal("provider_exit")),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-session.detach"),
    providerSessionId: ProviderSessionId,
    detail: Schema.optional(Schema.String),
    revokeMcpCredential: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-session.apply-model-selection"),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    modelSelection: ModelSelection,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-session.apply-thread-title"),
    title: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.start"),
    runId: RunId,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.interrupt"),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    subagent: Schema.optional(Schema.Struct({ id: NodeId, nativeTaskId: Schema.String })),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.steer"),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    messageId: MessageId,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.restart"),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    interruptedAttemptId: RunAttemptId,
    runId: RunId,
    sessionTransition: Schema.optional(
      Schema.Union([
        Schema.Struct({
          type: Schema.Literal("replace"),
          replacementProviderSessionId: ProviderSessionId,
        }),
        Schema.Struct({ type: Schema.Literal("detach") }),
      ]),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("runtime-request.respond"),
    providerSessionId: ProviderSessionId,
    requestId: RuntimeRequestId,
    decision: Schema.optional(ProviderApprovalDecision),
    feedback: Schema.optional(Schema.String),
    answers: Schema.optional(ProviderUserInputAnswers),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-thread.rollback"),
    restoreFiles: Schema.optional(Schema.Boolean),
    providerThreadId: ProviderThreadId,
    checkpointId: CheckpointId,
    scopeId: CheckpointScopeId,
  }),
  Schema.Struct({
    type: Schema.Literal("checkpoint.capture"),
    runId: RunId,
    scopeId: CheckpointScopeId,
  }),
  Schema.Struct({
    type: Schema.Literal("scheduled-tasks.cleanup"),
  }),
  Schema.Struct({
    type: Schema.Literal("terminal.cleanup"),
  }),
  Schema.Struct({
    type: Schema.Literal("preview.cleanup"),
  }),
  Schema.Struct({
    type: Schema.Literal("attachment.cleanup"),
    attachmentIds: Schema.Array(Schema.String),
    skipReferenced: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("thread-title.generate"),
    kind: Schema.Union([
      Schema.Struct({ type: Schema.Literal("initial"), messageId: MessageId }),
      Schema.Struct({ type: Schema.Literal("regenerate") }),
    ]),
  }),
  Schema.Struct({
    type: Schema.Literal("delegated-tasks.stop"),
    reason: Schema.optional(Schema.String),
  }),
]);
export type OrchestrationEffectRequestV2 = typeof OrchestrationEffectRequestV2.Type;

export type EffectRecoveryClass = "replay_safe" | "reconcile_before_retry" | "process_bound";

export const EFFECT_RECOVERY_CLASS = {
  "exodus.native.dispatch": "reconcile_before_retry",
  "exodus.worker.answer": "reconcile_before_retry",
  "exodus.rich.continue": "replay_safe",
  "exodus.main-question.continue": "replay_safe",
  "provider-runtime.continue": "replay_safe",
  "provider-session.detach": "replay_safe",
  "provider-session.apply-model-selection": "process_bound",
  "provider-session.apply-thread-title": "process_bound",
  "provider-turn.start": "process_bound",
  "provider-turn.interrupt": "process_bound",
  "provider-turn.steer": "process_bound",
  "provider-turn.restart": "process_bound",
  "runtime-request.respond": "process_bound",
  "provider-thread.rollback": "replay_safe",
  "checkpoint.capture": "replay_safe",
  "scheduled-tasks.cleanup": "replay_safe",
  "terminal.cleanup": "replay_safe",
  "preview.cleanup": "replay_safe",
  "attachment.cleanup": "replay_safe",
  "thread-title.generate": "replay_safe",
  "delegated-tasks.stop": "replay_safe",
} as const satisfies Record<OrchestrationEffectRequestV2["type"], EffectRecoveryClass>;

const effectTypesForRecoveryClass = <C extends EffectRecoveryClass>(recoveryClass: C) =>
  (
    Object.entries(EFFECT_RECOVERY_CLASS) as ReadonlyArray<
      readonly [OrchestrationEffectRequestV2["type"], EffectRecoveryClass]
    >
  )
    .filter(([, entryClass]) => entryClass === recoveryClass)
    .map(([effectType]) => effectType);

export const REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS =
  effectTypesForRecoveryClass("replay_safe");
export const RECONCILE_BEFORE_RETRY_EFFECT_TYPES =
  effectTypesForRecoveryClass("reconcile_before_retry");
export const PROCESS_BOUND_EFFECT_TYPES = effectTypesForRecoveryClass("process_bound");

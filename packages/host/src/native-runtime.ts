import { AsyncLocalStorage } from 'node:async_hooks'
import type { LlmConfigurableProvider, LlmProviderInfo } from '@deepseek-ai/dsh-llm'
import type { BotSkillsView, ModelEntry, NativeDeliveryResult } from '@exodus/protocol'

export const trustedNativeDispatch = new AsyncLocalStorage<{ readonly requestId: string }>()

export type NativePromptMode = 'queue' | 'steer'

export type NativeQueueItem = {
  readonly itemId: string
  readonly target: 'next-turn' | 'next-step'
  readonly text: string
  readonly version: number
}

export type NativeSearchHit = {
  readonly sessionId: string
  readonly messageId: string
  readonly excerpt: string
}

export type NativeRequestLookup =
  | { readonly kind: 'accepted', readonly receiptRef: string }
  | { readonly kind: 'absent', readonly evidence: string }
  | { readonly kind: 'unknown' }

export type NativeInboxRequest =
  | { readonly kind: 'queued', readonly itemId: string, readonly version: number, readonly receiptRef: string }
  | { readonly kind: 'claimed' | 'removed', readonly receiptRef: string }
  | { readonly kind: 'absent' | 'unknown' }

export type NativeCancelResult = 'cancellation_requested' | 'mismatch' | 'idle'

export type NativeSessionEvent = {
  readonly seq: number
  /** Present on native log reads. Synthetic projection inputs may omit it. */
  readonly time?: number
  readonly type: string
  readonly data: Record<string, unknown>
}

export type NativeAssistantStreamFrame =
  | {
    readonly type: 'start'
    readonly attemptId: string
    readonly revision: number
    readonly turn: number
    readonly step: number
  }
  | {
    readonly type: 'chunk'
    readonly attemptId: string
    readonly revision: number
    readonly index: number
    readonly time: number
    readonly chunk: Record<string, unknown>
  }
  | {
    readonly type: 'end'
    readonly attemptId: string
    readonly revision: number
    readonly index: number
    readonly outcome:
      | { readonly kind: 'committed', readonly eventType: 'assistant/message' | 'assistant/attempt', readonly seq: number }
      | { readonly kind: 'abandoned' }
  }

export type NativeWorkerCreated = {
  readonly sessionId: string
  readonly presetId: string
  readonly permissionMode: string
}

export type NativeForkCreated = {
  readonly sessionId: string
  readonly inheritedEventCount: number
}

export type NativeRuntime = {
  createSession(cwd: string | null, id?: string): Promise<string>
  createWorkerSession(input: {
    readonly sessionId: string
    readonly cwd: string | null
    readonly presetId: string
    readonly writableRoots: readonly string[]
  }): Promise<NativeWorkerCreated>
  createForkSession(input: {
    readonly sourceSessionId: string
    readonly childSessionId: string
    readonly cutSeq: number
    readonly cwd: string | null
    readonly writableRoots: readonly string[]
    readonly admit: (events: readonly { type: string, seq: number, data: unknown }[]) => void
  }): Promise<NativeForkCreated>
  readSessionEvents(sessionId: string): Promise<readonly NativeSessionEvent[]>
  listProviders(): readonly LlmProviderInfo[]
  listConfigurableProviders(): readonly LlmConfigurableProvider[]
  listSkills(cwd: string | null): Promise<BotSkillsView['available']>
  isSkillLoadable(cwd: string | null, name: string): Promise<boolean>
  listModelCatalog(): Promise<readonly ModelEntry[]>
  resolveModelContextWindow(providerId: string, modelId: string): Promise<number | null>
  onAssistantStream(listener: (sessionId: string, frame: NativeAssistantStreamFrame) => void): () => void
  answerUserQuestion(input: {
    readonly sessionId: string
    readonly callId: string
    readonly answers: Record<string, unknown>
  }): Promise<void>
  answerLiveApproval(input: {
    readonly sessionId: string
    readonly approvalId: string
    readonly decision: 'allow' | 'deny'
  }): Promise<'resolved' | 'not_live'>
  listLiveApprovalIds(sessionId?: string): readonly string[]
  prompt(input: {
    readonly sessionId: string
    readonly requestId: string
    readonly text: string
    readonly mode: NativePromptMode
  }): Promise<{ readonly accepted: true, readonly receiptRef: string }>
  resumePendingSession(sessionId: string): Promise<void>
  lookupRequest(sessionId: string, nativeRequestId: string): Promise<NativeRequestLookup>
  lookupInboxRequest(sessionId: string, nativeRequestId: string): Promise<NativeInboxRequest>
  cancelTurn(sessionId: string, turn: number): Promise<NativeCancelResult>
  listQueue(sessionId: string): NativeQueueItem[]
  editQueueItem(sessionId: string, itemId: string, expectedVersion: number, text: string): Promise<number>
  removeQueueItem(sessionId: string, itemId: string, expectedVersion: number): Promise<void>
  search(query: string, sessionIds?: readonly string[]): Promise<readonly NativeSearchHit[]>
  stopSession(sessionId: string): Promise<NativeDeliveryResult>
  deletePrivateAttachments(sessionId: string, deletingSessionIds?: readonly string[]): Promise<NativeDeliveryResult>
  deletePrivateSession(sessionId: string): Promise<NativeDeliveryResult>
  listRunningSessions(): readonly string[]
  agentStatus(sessionId: string): 'idle' | 'running' | 'missing'
  currentTurn(sessionId: string): number | null
}

export function runTrustedNative<T>(requestId: string, fn: () => Promise<T>): Promise<T> {
  return trustedNativeDispatch.run({ requestId }, fn)
}

export function trustedRequestId(): string | undefined {
  return trustedNativeDispatch.getStore()?.requestId
}

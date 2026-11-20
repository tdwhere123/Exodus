import { AsyncLocalStorage } from 'node:async_hooks'
import type { NativeDeliveryResult } from '@exodus/protocol'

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

export type NativeCancelResult = 'cancellation_requested' | 'mismatch' | 'idle'

export type NativeSessionEvent = {
  readonly seq: number
  readonly type: string
  readonly data: Record<string, unknown>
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

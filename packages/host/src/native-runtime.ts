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

export type NativeRuntime = {
  createSession(cwd: string | null, id?: string): Promise<string>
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

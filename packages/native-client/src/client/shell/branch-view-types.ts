import type { FrozenSendSnapshot, WorkItemStatus } from '@exodus/protocol'
import type { ChatMessageView } from './center-stream-model.ts'

export type StatusTone = 'running' | 'waiting' | 'failed' | 'completed' | 'unknown'

export interface WorkerStepView {
  readonly id: string
  readonly kind: 'tool' | 'progress' | 'result' | 'waiting' | 'error'
  readonly title: string
  readonly detail: string
  readonly meta?: string | undefined
}

export type ActiveBranchView =
  | { readonly kind: 'main'; readonly focusTurnId?: string | undefined }
  | {
      readonly kind: 'fork'
      readonly branchId: string
      readonly workItemId?: string | null | undefined
      readonly title: string
      readonly sessionLabel?: string | undefined
      readonly parentBindingId?: string | null | undefined
      readonly cutPointTitle: string
      readonly cutPointTurnId?: string | null | undefined
      readonly ownerBotId: string
      readonly frozenConfig?: FrozenSendSnapshot | null | undefined
      readonly messages: readonly ChatMessageView[]
    }
  | {
      readonly kind: 'worker'
      readonly workItemId: string
      readonly branchId: string
      readonly originBindingId?: string | null | undefined
      readonly title: string
      readonly callerBotId: string
      readonly status: WorkItemStatus
      readonly goal: string
      readonly acceptanceCriteria: string
      readonly delegationMessage: string
      readonly steps: readonly WorkerStepView[]
      readonly resultSummary?: string | undefined
      readonly retryMeta: string
    }

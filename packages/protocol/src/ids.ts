type Brand<T, Name extends string> = T & { readonly __brand: Name }

export type BotId = Brand<string, 'BotId'>
export type RequestId = Brand<string, 'RequestId'>
export type EventCursorSeq = Brand<number, 'EventCursorSeq'>
export type BindingId = Brand<string, 'BindingId'>
export type DeliveryId = Brand<string, 'DeliveryId'>
export type NativeRequestId = Brand<string, 'NativeRequestId'>
export type LifecycleOpId = Brand<string, 'LifecycleOpId'>
export type RoomId = Brand<string, 'RoomId'>
export type WorkItemId = Brand<string, 'WorkItemId'>
export type AttemptId = Brand<string, 'AttemptId'>
export type ActionId = Brand<string, 'ActionId'>
export type RoutineId = Brand<string, 'RoutineId'>
export type WorkResultAnchorId = Brand<string, 'WorkResultAnchorId'>
export type SessionBindingId = BindingId
export type RoomMessageId = Brand<string, 'RoomMessageId'>
export type RoomSummaryId = Brand<string, 'RoomSummaryId'>
export type ContextSnapshotId = Brand<string, 'ContextSnapshotId'>
export type DelegationChainId = Brand<string, 'DelegationChainId'>
export type ImportScanId = Brand<string, 'ImportScanId'>
export type ImportBatchId = Brand<string, 'ImportBatchId'>
export type ImportSessionKey = Brand<string, 'ImportSessionKey'>
export type MemoryRef = Brand<string, 'MemoryRef'>
export type SourceRef = Brand<string, 'SourceRef'>

function requireNonEmpty(value: string, label: string): string {
  if (value.length === 0) throw new Error(`${label} must be a non-empty string`)
  return value
}

export function botId(value: string): BotId {
  return requireNonEmpty(value, 'botId') as BotId
}

export function requestId(value: string): RequestId {
  return requireNonEmpty(value, 'requestId') as RequestId
}

export function bindingId(value: string): BindingId {
  return requireNonEmpty(value, 'bindingId') as BindingId
}

export function deliveryId(value: string): DeliveryId {
  return requireNonEmpty(value, 'deliveryId') as DeliveryId
}

export function nativeRequestId(value: string): NativeRequestId {
  return requireNonEmpty(value, 'nativeRequestId') as NativeRequestId
}

export function lifecycleOpId(value: string): LifecycleOpId {
  return requireNonEmpty(value, 'lifecycleOpId') as LifecycleOpId
}

export function roomId(value: string): RoomId {
  return requireNonEmpty(value, 'roomId') as RoomId
}

export function workItemId(value: string): WorkItemId {
  return requireNonEmpty(value, 'workItemId') as WorkItemId
}

export function attemptId(value: string): AttemptId {
  return requireNonEmpty(value, 'attemptId') as AttemptId
}

export function actionId(value: string): ActionId {
  return requireNonEmpty(value, 'actionId') as ActionId
}

export function routineId(value: string): RoutineId {
  return requireNonEmpty(value, 'routineId') as RoutineId
}

export function workResultAnchorId(value: string): WorkResultAnchorId {
  return requireNonEmpty(value, 'workResultAnchorId') as WorkResultAnchorId
}

export function roomMessageId(value: string): RoomMessageId {
  return requireNonEmpty(value, 'roomMessageId') as RoomMessageId
}

export function roomSummaryId(value: string): RoomSummaryId {
  return requireNonEmpty(value, 'roomSummaryId') as RoomSummaryId
}

export function contextSnapshotId(value: string): ContextSnapshotId {
  return requireNonEmpty(value, 'contextSnapshotId') as ContextSnapshotId
}

export function delegationChainId(value: string): DelegationChainId {
  return requireNonEmpty(value, 'delegationChainId') as DelegationChainId
}

export function eventCursorSeq(value: number): EventCursorSeq {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('event cursor seq must be a non-negative integer')
  return value as EventCursorSeq
}

export function importScanId(value: string): ImportScanId {
  return requireNonEmpty(value, 'importScanId') as ImportScanId
}

export function importBatchId(value: string): ImportBatchId {
  return requireNonEmpty(value, 'importBatchId') as ImportBatchId
}

export function importSessionKey(value: string): ImportSessionKey {
  return requireNonEmpty(value, 'importSessionKey') as ImportSessionKey
}

export function memoryRef(value: string): MemoryRef {
  return requireNonEmpty(value, 'memoryRef') as MemoryRef
}

export function sourceRef(value: string): SourceRef {
  return requireNonEmpty(value, 'sourceRef') as SourceRef
}

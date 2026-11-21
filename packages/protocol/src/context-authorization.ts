import type { BotId, ContextSnapshotId, NativeRequestId, RequestId, RoomId, RoomMessageId, RoomSummaryId, SessionBindingId } from './ids.ts'
import { parseRoomMessageAuthorKind, type RoomMessageAuthorKind } from './room.ts'
import { list, literal, nonEmptyString, nonNegInt, nullable, object, oneOf, posInt, shape, textString, typedParser } from './validation.ts'

export const ROOM_CONTEXT_RANGE_UNITS = ['char', 'byte', 'line'] as const
export type RoomContextRangeUnit = (typeof ROOM_CONTEXT_RANGE_UNITS)[number]

export const ROOM_CONTEXT_CANDIDATE_KINDS = ['room_message', 'bounded_summary'] as const
export type RoomContextCandidateKind = (typeof ROOM_CONTEXT_CANDIDATE_KINDS)[number]

export const CONTEXT_TRIM_OUTCOMES = ['full', 'partial', 'dropped', 'unmappable'] as const
export type ContextTrimOutcome = (typeof CONTEXT_TRIM_OUTCOMES)[number]

export const ROOM_CONSUMPTION_STATES = ['verified_consumed', 'unverifiable_pending_reconcile'] as const
export type RoomConsumptionState = (typeof ROOM_CONSUMPTION_STATES)[number]

export type RoomContextSourceRange = {
  readonly unit: RoomContextRangeUnit
  readonly start: number
  readonly end: number
  readonly totalLength: number | null
}

export type RoomContextCandidate = {
  readonly candidateKind: RoomContextCandidateKind
  readonly roomId: RoomId
  readonly roomMessageId: RoomMessageId | null
  readonly summaryId: RoomSummaryId | null
  readonly sourceRef: string
  readonly contentVersion: number
  readonly seq: number
  readonly authorKind: RoomMessageAuthorKind
  readonly authorId: string
  readonly fragmentRef: string
  readonly sourceRange: RoomContextSourceRange
  readonly text: string | null
  readonly summaryRef: string | null
  readonly coveredSourceMessageIds: readonly RoomMessageId[]
  readonly createdAt: number
}

export type RoomContextCandidateQuery = {
  readonly roomId: RoomId
  readonly botId: BotId
  readonly bindingId: SessionBindingId
  readonly requestId: RequestId
  readonly afterSeq: number | null
  readonly maxCandidates: number
  readonly maxBytes: number | null
}

export type RoomContextCandidatePort = { list(query: RoomContextCandidateQuery): Promise<readonly RoomContextCandidate[]> }

export type ContextHistoryDependency = { readonly sourceRef: string; readonly contentVersion: number; readonly fragmentRef: string | null }

export type ContextAuthorizationInput = {
  readonly principalBotId: BotId
  readonly roomId: RoomId | null
  readonly bindingId: SessionBindingId
  readonly dshSessionId: string
  readonly requestId: RequestId
  readonly turn: number
  readonly step: number
  readonly audienceBotIds: readonly BotId[]
  readonly candidates: readonly RoomContextCandidate[]
  readonly historyDependencies: readonly ContextHistoryDependency[]
}

export type AuthorizedContextFragment = {
  readonly sourceRef: string
  readonly contentVersion: number
  readonly fragmentRef: string
  readonly sourceRange: RoomContextSourceRange
  readonly grantVersion: number
  readonly grantRef: string
}

export type ContextAuthorizationDecision =
  | { readonly kind: 'authorized'; readonly authorityVersion: number; readonly orderedFragments: readonly AuthorizedContextFragment[] }
  | { readonly kind: 'denied'; readonly authorityVersion: number; readonly reason: string; readonly deniedSourceRefs: readonly string[] }
  | { readonly kind: 'requires_clean_session'; readonly authorityVersion: number; readonly reason: string; readonly invalidatedSourceRefs: readonly string[] }

export type ContextAuthorizationPort = {
  authorize(input: ContextAuthorizationInput): Promise<ContextAuthorizationDecision>
  /** The authority can change while DSH awaits other request middleware. */
  isCurrent?(authorityVersion: number): boolean
  recordDeliveryEvidence?(evidence: ContextDeliveryEvidence): void
}

export type ContextDeliveredFragment = {
  readonly sourceRef: string
  readonly roomMessageId: RoomMessageId | null
  readonly summaryId: RoomSummaryId | null
  readonly contentVersion: number
  readonly seq: number
  readonly orderIndex: number
  readonly grantVersion: number
  readonly grantRef: string
  readonly fragmentRef: string
  readonly deliveredRange: RoomContextSourceRange | null
  readonly trimOutcome: ContextTrimOutcome
  readonly deliveredText: string | null
  readonly contentRef: string | null
  readonly alayaDeliveryRef: string | null
}

export type ContextDeliveryEvidence = {
  readonly contextSnapshotId: ContextSnapshotId
  readonly roomId: RoomId
  readonly botId: BotId
  readonly bindingId: SessionBindingId
  readonly dshSessionId: string
  readonly requestId: RequestId
  readonly nativeRequestId: NativeRequestId
  readonly nativeTurn: number
  readonly nativeStep: number
  readonly fragments: readonly ContextDeliveredFragment[]
  readonly committedAt: number
}

export type RoomConsumptionRecord = {
  readonly contextSnapshotId: ContextSnapshotId
  readonly roomId: RoomId
  readonly botId: BotId
  readonly bindingId: SessionBindingId
  readonly requestId: RequestId
  readonly nativeTurn: number
  readonly nativeStep: number
  readonly sourceRef: string
  readonly roomMessageId: RoomMessageId | null
  readonly summaryId: RoomSummaryId | null
  readonly contentVersion: number
  readonly seq: number
  readonly fragmentRef: string
  readonly coveredRange: RoomContextSourceRange | null
  readonly state: RoomConsumptionState
  readonly recordedAt: number
}

export type RoomConsumptionProjection = { apply(evidence: ContextDeliveryEvidence): Promise<readonly RoomConsumptionRecord[]> }

export const parseRoomContextRangeUnit = oneOf(ROOM_CONTEXT_RANGE_UNITS, 'room context range unit')
export const parseRoomContextCandidateKind = oneOf(ROOM_CONTEXT_CANDIDATE_KINDS, 'room context candidate kind')
export const parseContextTrimOutcome = oneOf(CONTEXT_TRIM_OUTCOMES, 'context trim outcome')
export const parseRoomConsumptionState = oneOf(ROOM_CONSUMPTION_STATES, 'room consumption state')

export const parseRoomContextSourceRange = typedParser<RoomContextSourceRange>(shape({
  unit: parseRoomContextRangeUnit, start: nonNegInt, end: nonNegInt, totalLength: nullable(nonNegInt),
}), range => {
  if (range.end < range.start) throw new Error('sourceRange end must be >= start')
  if (range.totalLength !== null && range.totalLength < range.end) throw new Error('sourceRange totalLength must be >= end')
})

export const parseRoomContextCandidate = typedParser<RoomContextCandidate>(shape({
  candidateKind: parseRoomContextCandidateKind, roomId: nonEmptyString, roomMessageId: nullable(nonEmptyString),
  summaryId: nullable(nonEmptyString), sourceRef: nonEmptyString, contentVersion: nonNegInt, seq: nonNegInt,
  authorKind: parseRoomMessageAuthorKind, authorId: nonEmptyString, fragmentRef: nonEmptyString,
  sourceRange: parseRoomContextSourceRange, text: nullable(textString), summaryRef: nullable(nonEmptyString),
  coveredSourceMessageIds: list(nonEmptyString), createdAt: nonNegInt,
}), c => {
  if (c.candidateKind === 'room_message' && (c.roomMessageId === null || c.summaryId !== null)) {
    throw new Error('room_message candidate requires roomMessageId and null summaryId')
  }
  if (c.candidateKind === 'bounded_summary' && c.summaryId === null) throw new Error('bounded_summary candidate requires summaryId')
  if (c.text === null && c.summaryRef === null) throw new Error('candidate requires text or summaryRef')
})

export const parseRoomContextCandidateQuery = typedParser<RoomContextCandidateQuery>(shape({
  roomId: nonEmptyString, botId: nonEmptyString, bindingId: nonEmptyString, requestId: nonEmptyString,
  afterSeq: nullable(nonNegInt), maxCandidates: posInt, maxBytes: nullable(posInt),
}))

const historyDepShape = shape({ sourceRef: nonEmptyString, contentVersion: nonNegInt, fragmentRef: nullable(nonEmptyString) })
export const parseContextAuthorizationInput = typedParser<ContextAuthorizationInput>(shape({
  principalBotId: nonEmptyString, roomId: nullable(nonEmptyString), bindingId: nonEmptyString,
  dshSessionId: nonEmptyString, requestId: nonEmptyString, turn: nonNegInt, step: nonNegInt,
  audienceBotIds: list(nonEmptyString), candidates: list(parseRoomContextCandidate), historyDependencies: list(historyDepShape),
}))

const authorizedFragmentShape = shape({
  sourceRef: nonEmptyString, contentVersion: nonNegInt, fragmentRef: nonEmptyString,
  sourceRange: parseRoomContextSourceRange, grantVersion: nonNegInt, grantRef: nonEmptyString,
})
const authAuthorizedShape = shape({ kind: literal('authorized'), authorityVersion: nonNegInt, orderedFragments: list(authorizedFragmentShape) })
const authDeniedShape = shape({ kind: literal('denied'), authorityVersion: nonNegInt, reason: nonEmptyString, deniedSourceRefs: list(nonEmptyString) })
const authCleanShape = shape({ kind: literal('requires_clean_session'), authorityVersion: nonNegInt, reason: nonEmptyString, invalidatedSourceRefs: list(nonEmptyString) })

export function parseContextAuthorizationDecision(value: unknown): ContextAuthorizationDecision {
  const item = object(value)
  if (item.kind === 'authorized') { authAuthorizedShape(item); return item as ContextAuthorizationDecision }
  if (item.kind === 'denied') { authDeniedShape(item); return item as ContextAuthorizationDecision }
  if (item.kind === 'requires_clean_session') {
    authCleanShape(item)
    const decision = item as Extract<ContextAuthorizationDecision, { kind: 'requires_clean_session' }>
    if (decision.invalidatedSourceRefs.length === 0) throw new Error('requires_clean_session requires invalidatedSourceRefs')
    return decision
  }
  throw new Error('invalid context authorization decision kind')
}

const parseDeliveredFragment = typedParser<ContextDeliveredFragment>(shape({
  sourceRef: nonEmptyString, roomMessageId: nullable(nonEmptyString), summaryId: nullable(nonEmptyString),
  contentVersion: nonNegInt, seq: nonNegInt, orderIndex: nonNegInt, grantVersion: nonNegInt, grantRef: nonEmptyString,
  fragmentRef: nonEmptyString, deliveredRange: nullable(parseRoomContextSourceRange), trimOutcome: parseContextTrimOutcome,
  deliveredText: nullable(textString), contentRef: nullable(nonEmptyString), alayaDeliveryRef: nullable(nonEmptyString),
}), frag => {
  if ((frag.trimOutcome === 'full' || frag.trimOutcome === 'partial') && frag.deliveredRange === null) {
    throw new Error('delivered fragment requires deliveredRange when full or partial')
  }
  if ((frag.trimOutcome === 'full' || frag.trimOutcome === 'partial') && frag.deliveredText === null && frag.contentRef === null) {
    throw new Error('delivered fragment requires deliveredText or contentRef when full or partial')
  }
  if ((frag.trimOutcome === 'dropped' || frag.trimOutcome === 'unmappable') && frag.deliveredRange !== null) {
    throw new Error('dropped or unmappable fragment cannot claim deliveredRange')
  }
})

export const parseContextDeliveryEvidence = typedParser<ContextDeliveryEvidence>(shape({
  contextSnapshotId: nonEmptyString, roomId: nonEmptyString, botId: nonEmptyString, bindingId: nonEmptyString,
  dshSessionId: nonEmptyString, requestId: nonEmptyString, nativeRequestId: nonEmptyString,
  nativeTurn: nonNegInt, nativeStep: nonNegInt, fragments: list(parseDeliveredFragment), committedAt: nonNegInt,
}))

export const parseRoomConsumptionRecord = typedParser<RoomConsumptionRecord>(shape({
  contextSnapshotId: nonEmptyString, roomId: nonEmptyString, botId: nonEmptyString, bindingId: nonEmptyString,
  requestId: nonEmptyString, nativeTurn: nonNegInt, nativeStep: nonNegInt, sourceRef: nonEmptyString,
  roomMessageId: nullable(nonEmptyString), summaryId: nullable(nonEmptyString), contentVersion: nonNegInt,
  seq: nonNegInt, fragmentRef: nonEmptyString, coveredRange: nullable(parseRoomContextSourceRange),
  state: parseRoomConsumptionState, recordedAt: nonNegInt,
}), record => {
  if (record.state === 'verified_consumed' && record.coveredRange === null) throw new Error('verified_consumed requires coveredRange')
  if (record.state === 'unverifiable_pending_reconcile' && record.coveredRange !== null) {
    throw new Error('unverifiable_pending_reconcile cannot claim coveredRange')
  }
})

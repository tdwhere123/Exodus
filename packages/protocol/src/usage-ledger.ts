import type { BotId, RoomId, WorkItemId } from './ids.ts'
import { booleanCheck, list, nonEmptyString, nonNegInt, nullable, oneOf, shape, stringMap, typedParser } from './validation.ts'

const SESSION_KINDS = ['main', 'room', 'fork', 'worker'] as const
type LedgerSessionKind = (typeof SESSION_KINDS)[number]

export type UsageLedgerQuery = {
  readonly sinceMs: number | null
  readonly untilMs: number
  readonly tzOffsetMinutes: number
  readonly includeActivity: boolean
  readonly filters: {
    readonly providerId?: string
    readonly modelId?: string
    readonly botId?: BotId
    readonly roomId?: RoomId
    readonly workItemId?: WorkItemId
    readonly sessionKind?: LedgerSessionKind
  }
}

export type UsageTokenField = {
  readonly sum: number
  readonly reportedRequests: number
}

type UsageLedgerTotals = {
  readonly requestCount: number
  readonly input: UsageTokenField
  readonly output: UsageTokenField
  readonly cacheRead: UsageTokenField
  readonly cacheWrite: UsageTokenField
  readonly total: UsageTokenField
}

export type UsageLedgerRow = UsageLedgerTotals & {
  readonly providerId: string | null
  readonly modelId: string | null
  readonly botId: BotId | null
  readonly roomId: RoomId | null
  readonly workItemId: WorkItemId | null
  readonly sessionKind: LedgerSessionKind
}

export type UsageLedgerResult = {
  readonly rows: readonly UsageLedgerRow[]
  readonly totals: UsageLedgerTotals
  readonly activity: readonly { readonly day: string; readonly requestCount: number }[] | null
  readonly completeness: 'complete' | 'partial' | 'unavailable'
  readonly incompleteReasons: readonly string[]
  readonly unreadableSessionCount: number
  readonly lastKnownSuccessByProvider: Readonly<Record<string, number>>
}

const attributionIds = {
  providerId: nonEmptyString, modelId: nonEmptyString, botId: nonEmptyString,
  roomId: nonEmptyString, workItemId: nonEmptyString,
}
const sessionKind = oneOf(SESSION_KINDS, 'usage session kind')

export const parseUsageLedgerQuery = typedParser<UsageLedgerQuery>(shape({
  sinceMs: nullable(nonNegInt),
  untilMs: nonNegInt,
  tzOffsetMinutes: value => {
    if (typeof value !== 'number' || !Number.isInteger(value) || Math.abs(value) >= 24 * 60) {
      throw new Error('invalid time zone offset in minutes')
    }
  },
  includeActivity: booleanCheck,
  filters: shape({}, { ...attributionIds, sessionKind }),
}), value => {
  if (value.sinceMs !== null && value.sinceMs > value.untilMs) throw new Error('usage date range is reversed')
})

export const parseUsageTokenField = typedParser<UsageTokenField>(shape({
  sum: nonNegInt, reportedRequests: nonNegInt,
}), value => {
  if (value.reportedRequests === 0 && value.sum !== 0) throw new Error('usage sum requires a reporting request')
})

const tokenFields = ['input', 'output', 'cacheRead', 'cacheWrite', 'total'] as const
const counts = {
  requestCount: nonNegInt, input: parseUsageTokenField, output: parseUsageTokenField,
  cacheRead: parseUsageTokenField, cacheWrite: parseUsageTokenField, total: parseUsageTokenField,
}

function checkReportedRequests(value: UsageLedgerTotals): void {
  for (const field of tokenFields) {
    if (value[field].reportedRequests > value.requestCount) throw new Error('reported requests exceed request count')
  }
}

export const parseUsageLedgerRow = typedParser<UsageLedgerRow>(shape({
  ...counts, sessionKind,
  providerId: nullable(nonEmptyString), modelId: nullable(nonEmptyString), botId: nullable(nonEmptyString),
  roomId: nullable(nonEmptyString), workItemId: nullable(nonEmptyString),
}), checkReportedRequests)

function checkCalendarDay(value: unknown): void {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('expected YYYY-MM-DD')
  const date = new Date(`${value}T00:00:00Z`)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Error('invalid calendar day')
}

export const parseUsageLedgerResult = typedParser<UsageLedgerResult>(shape({
  rows: list(parseUsageLedgerRow),
  totals: typedParser<UsageLedgerTotals>(shape(counts), checkReportedRequests),
  activity: nullable(list(shape({ day: checkCalendarDay, requestCount: nonNegInt }))),
  completeness: oneOf(['complete', 'partial', 'unavailable'], 'usage ledger completeness'),
  incompleteReasons: list(nonEmptyString),
  unreadableSessionCount: nonNegInt,
  lastKnownSuccessByProvider: stringMap(nonNegInt),
}))

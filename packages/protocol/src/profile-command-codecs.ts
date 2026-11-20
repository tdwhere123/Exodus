import { parseLifecycleImpact, parseLifecycleOp, parseLifecycleOpKind } from './lifecycle.ts'
import { parseBotSkillsView, parseProviderDirectoryEntry } from './provider-directory.ts'
import { parseUsageLedgerQuery, parseUsageLedgerResult } from './usage-ledger.ts'
import { list, nonEmptyString, nullable, shape } from './validation.ts'

const botRequest = { botId: nonEmptyString }

export const profileRequestSchemas = {
  usageLedger: parseUsageLedgerQuery,
  providerDirectory: shape({}),
  botSkills: shape(botRequest),
  lifecycleImpact: shape(botRequest),
  lifecycleOp: shape({ ...botRequest, kind: parseLifecycleOpKind }),
}

export const profileResultParsers = {
  usageLedger: parseUsageLedgerResult,
  providerDirectory: list(parseProviderDirectoryEntry),
  botSkills: parseBotSkillsView,
  lifecycleImpact: parseLifecycleImpact,
  lifecycleOp: nullable(parseLifecycleOp),
}

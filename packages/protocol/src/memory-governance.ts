import { literal, nonEmptyString, oneOf, shape, typedParser, variant } from './validation.ts'

export const GOVERNANCE_ACTIONS = ['correct', 'remember', 'retire', 'manage_grants'] as const
export type GovernanceAction = (typeof GOVERNANCE_ACTIONS)[number]
export const parseGovernanceAction = oneOf(GOVERNANCE_ACTIONS, 'governance action')

export type GovernanceCapability =
  | { readonly state: 'available' }
  | { readonly state: 'not_wired' }
  | { readonly state: 'denied' }

export type GovernanceState =
  | { readonly state: 'idle' }
  | { readonly state: 'accepted' }
  | { readonly state: 'completed' }
  | { readonly state: 'failed', readonly reason: string }
  | { readonly state: 'unknown_pending_reconcile' }

export type GovernanceStatusView = {
  readonly capabilities: {
    readonly correct: GovernanceCapability
    readonly remember: GovernanceCapability
    readonly retire: GovernanceCapability
    readonly manage_grants: GovernanceCapability
  }
  readonly current: GovernanceState
}

const capabilityCheck = variant('state', {
  available: shape({ state: literal('available') }),
  not_wired: shape({ state: literal('not_wired') }),
  denied: shape({ state: literal('denied') }),
}, 'governance capability')

export const parseGovernanceCapability = typedParser<GovernanceCapability>(capabilityCheck)

export const parseGovernanceState = typedParser<GovernanceState>(variant('state', {
  idle: shape({ state: literal('idle') }),
  accepted: shape({ state: literal('accepted') }),
  completed: shape({ state: literal('completed') }),
  failed: shape({ state: literal('failed'), reason: nonEmptyString }),
  unknown_pending_reconcile: shape({ state: literal('unknown_pending_reconcile') }),
}, 'governance state'))

export const parseGovernanceStatusView = typedParser<GovernanceStatusView>(shape({
  capabilities: shape({
    correct: parseGovernanceCapability,
    remember: parseGovernanceCapability,
    retire: parseGovernanceCapability,
    manage_grants: parseGovernanceCapability,
  }),
  current: parseGovernanceState,
}))

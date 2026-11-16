export const SESSION_BINDING_KINDS = [
  'bot_main',
  'room_member',
  'bot_fork',
  'ephemeral_worker',
] as const

export type SessionBindingKind = (typeof SESSION_BINDING_KINDS)[number]

export const SESSION_BINDING_STATUSES = ['active', 'superseded', 'closed'] as const

export type SessionBindingStatus = (typeof SESSION_BINDING_STATUSES)[number]

export type SessionBinding = {
  readonly bindingId: string
  readonly kind: SessionBindingKind
  readonly botId: string | null
  readonly callerBotId: string | null
  readonly roomId: string | null
  readonly workItemId: string | null
  readonly dshSessionId: string
  readonly parentBindingId: string | null
  readonly cutPointRef: string | null
  /** Null when ordinary chat has no workspace directory. */
  readonly cwd: string | null
  readonly workspaceTarget: string | null
  readonly status: SessionBindingStatus
  readonly leaseVersion: number
  readonly version: number
}

const KINDS = new Set<string>(SESSION_BINDING_KINDS)
const STATUSES = new Set<string>(SESSION_BINDING_STATUSES)

export function parseSessionBindingKind(value: unknown): SessionBindingKind {
  if (typeof value !== 'string' || !KINDS.has(value)) throw new Error('unknown session binding kind')
  return value as SessionBindingKind
}

export function parseSessionBindingStatus(value: unknown): SessionBindingStatus {
  if (typeof value !== 'string' || !STATUSES.has(value)) throw new Error('unknown session binding status')
  return value as SessionBindingStatus
}

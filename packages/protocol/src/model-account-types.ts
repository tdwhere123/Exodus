import { booleanCheck, nonEmptyString, nullable, shape, textString, typedParser } from './validation.ts'

export type DeepSeekAccountStateView = {
  readonly available: boolean
  readonly signedIn: boolean
  readonly signingIn: boolean
  readonly attemptId: string | null
  readonly signInUrl: string | null
  readonly userName: string | null
  readonly contact: string | null
  readonly avatarUrl: string | null
  readonly balanceText: string | null
  readonly error: string | null
}

export type StartAccountSignInRequest = {
  readonly callbackOrigin: string
}

export type CancelAccountSignInRequest = {
  readonly attemptId: string
}

export const parseDeepSeekAccountStateView = typedParser<DeepSeekAccountStateView>(shape({
  available: booleanCheck,
  signedIn: booleanCheck,
  signingIn: booleanCheck,
  attemptId: nullable(nonEmptyString),
  signInUrl: nullable(nonEmptyString),
  userName: nullable(textString),
  contact: nullable(textString),
  avatarUrl: nullable(nonEmptyString),
  balanceText: nullable(textString),
  error: nullable(textString),
}))

export const parseStartAccountSignInRequest = typedParser<StartAccountSignInRequest>(
  shape({ callbackOrigin: nonEmptyString }),
)

export const parseCancelAccountSignInRequest = typedParser<CancelAccountSignInRequest>(
  shape({ attemptId: nonEmptyString }),
)

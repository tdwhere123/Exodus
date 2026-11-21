import { Context } from '@deepseek-ai/cordis'
import { AuthorizationService } from '@deepseek-ai/dsh-authorization'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import {
  DeepSeekAccount,
  type AccountClientMetadata,
  type AccountDetails,
  type AccountView,
  type AccountWallet,
  type Config as DeepSeekAccountConfig,
  type SignInAttemptId,
} from '@deepseek-ai/dsh-deepseek-account'
import type {
  CancelAccountSignInRequest,
  DeepSeekAccountStateView,
  StartAccountSignInRequest,
} from '@exodus/protocol'

export type DeepSeekAccountBridgeConfig = DeepSeekAccountConfig

export const DEEPSEEK_ACCOUNT_CREDENTIAL_KEY = credentialKey('deepseek-account-platform', 'default')

const DEFAULT_CLIENT_METADATA: AccountClientMetadata = {
  version: '0.1.0',
  locale: 'zh-CN',
  timezoneOffsetSeconds: 0,
}

const SIGN_IN_INIT_WAIT_MS = 10_000

function formatWalletBalance(balance: AccountDetails['balance'] | null): string | null {
  if (balance === null || balance.status !== 'ready') return null
  const formatWallet = (wallet: AccountWallet) => `${wallet.balance} ${wallet.currency}`
  const primary = balance.value.map(formatWallet)
  const bonus = balance.bonusWallets.filter(wallet => Number(wallet.balance) > 0).map(formatWallet)
  if (primary.length === 0 && bonus.length === 0) return null
  if (bonus.length === 0) return primary.join(' · ')
  return `${primary.join(' · ')} (+${bonus.join(' · ')})`
}

function isSigningInPhase(phase: string | undefined): boolean {
  return phase === 'initializing' || phase === 'waiting-browser' || phase === 'exchanging' || phase === 'committing'
}

function attemptErrorText(view: AccountView): string | null {
  const attempt = view.attempt
  if (attempt === null) return null
  if (attempt.errorCode !== undefined) return attempt.errorCode
  if (attempt.phase === 'expired') return 'expired'
  if (attempt.phase === 'failed') return 'protocol'
  return null
}

/**
 * Bridges DSH `@deepseek-ai/dsh-authorization` + `@deepseek-ai/dsh-deepseek-account`
 * into Exodus `exodus-models` RPC and `ConfigurableLlmAdapter` token resolution.
 */
export class DeepSeekAccountBridge {
  private readonly authFiber: { dispose(): Promise<void> } | undefined
  private readonly accountFiber: { dispose(): Promise<void> } | undefined
  private readonly stopRecordWatch: () => void
  private readonly resolvedInferenceOrigin: string
  readonly ready: Promise<void>

  constructor(
    private readonly ctx: Context,
    config: DeepSeekAccountConfig | undefined,
    onCredentialChanged: () => void,
  ) {
    const resolved = DeepSeekAccount.Config(config ?? {})
    this.resolvedInferenceOrigin = new URL(resolved.inferenceOrigin).origin
    if (ctx.get('authorization') === undefined) {
      this.authFiber = ctx.plugin(AuthorizationService)
    }
    if (ctx.get('deepseekAccount') === undefined) {
      this.accountFiber = ctx.plugin(DeepSeekAccount, config ?? {})
    }
    this.stopRecordWatch = ctx.on('credentials/record-updated', key => {
      if (key === DEEPSEEK_ACCOUNT_CREDENTIAL_KEY) onCredentialChanged()
    })
    this.ready = Promise.all([
      this.authFiber ? Promise.resolve(this.authFiber) : Promise.resolve(),
      this.accountFiber ? Promise.resolve(this.accountFiber) : Promise.resolve(),
    ]).then(() => undefined)
  }

  async dispose(): Promise<void> {
    this.stopRecordWatch()
    await this.accountFiber?.dispose().catch(() => undefined)
    await this.authFiber?.dispose().catch(() => undefined)
  }

  defaultBaseUrl(): string {
    return `${this.resolvedInferenceOrigin}/v1`
  }

  private get account(): DeepSeekAccount | undefined {
    return this.ctx.get('deepseekAccount')
  }

  async hasGrant(): Promise<boolean> {
    const creds = this.ctx.get('credentials')
    if (creds === undefined) return false
    const record = await creds.readRecord(DEEPSEEK_ACCOUNT_CREDENTIAL_KEY)
    if (record?.kind !== 'grant') return false
    const token = (record.payload as { token?: unknown }).token
    return typeof token === 'string' && token.length > 0
  }

  async resolveInferenceToken(baseURL: string): Promise<string | null> {
    await this.ready
    const account = this.account
    if (account === undefined) return null
    try {
      const token = await account.resolveToken(baseURL)
      return token ?? null
    } catch {
      return null
    }
  }

  async rejectInferenceToken(token: string): Promise<void> {
    await this.ready
    await this.account?.rejectToken(token).catch(() => undefined)
  }

  async getState(): Promise<DeepSeekAccountStateView> {
    await this.ready
    const account = this.account
    if (account === undefined) {
      return {
        available: false,
        signedIn: false,
        signingIn: false,
        attemptId: null,
        signInUrl: null,
        userName: null,
        contact: null,
        avatarUrl: null,
        balanceText: null,
        error: 'DeepSeek account service is unavailable',
      }
    }
    const view = await account.getState()
    const signedIn = view.status === 'credential-stored'
    let profile: AccountDetails['profile'] | null = null
    let balance: AccountDetails['balance'] | null = null
    if (signedIn) {
      const [profileRes, balanceRes] = await Promise.allSettled([
        account.getProfile(DEFAULT_CLIENT_METADATA),
        account.getBalance(DEFAULT_CLIENT_METADATA),
      ])
      if (profileRes.status === 'fulfilled') profile = profileRes.value
      if (balanceRes.status === 'fulfilled') balance = balanceRes.value
    }
    return {
      available: true,
      signedIn,
      signingIn: isSigningInPhase(view.attempt?.phase),
      attemptId: view.attempt?.id ?? null,
      signInUrl: view.attempt?.authorizeUrl ?? null,
      userName: profile?.status === 'ready' ? profile.value.name : null,
      contact: profile?.status === 'ready' ? profile.value.contact : null,
      avatarUrl: profile?.status === 'ready' ? (profile.value.avatarUrl ?? null) : null,
      balanceText: formatWalletBalance(balance),
      error: attemptErrorText(view),
    }
  }

  async startSignIn(request: StartAccountSignInRequest): Promise<DeepSeekAccountStateView> {
    await this.ready
    const account = this.account
    if (account === undefined) return this.getState()
    const initial = await account.startSignIn(DEFAULT_CLIENT_METADATA, request.callbackOrigin, 'web')
    if (initial.attempt?.phase === 'initializing') {
      const deadline = AbortSignal.timeout(SIGN_IN_INIT_WAIT_MS)
      try {
        for await (const update of account.watchState(deadline)) {
          if (update.state.attempt?.id !== initial.attempt.id || update.state.attempt.phase !== 'initializing') {
            break
          }
        }
      } catch {
        // Return the latest safe snapshot on timeout; UI can continue polling.
      }
    }
    return this.getState()
  }

  async cancelSignIn(request: CancelAccountSignInRequest): Promise<DeepSeekAccountStateView> {
    await this.ready
    const account = this.account
    if (account === undefined) return this.getState()
    await account.cancelSignIn(request.attemptId as SignInAttemptId)
    return this.getState()
  }

  async signOut(): Promise<DeepSeekAccountStateView> {
    await this.ready
    const account = this.account
    if (account === undefined) return this.getState()
    await account.signOut(DEFAULT_CLIENT_METADATA)
    return this.getState()
  }
}

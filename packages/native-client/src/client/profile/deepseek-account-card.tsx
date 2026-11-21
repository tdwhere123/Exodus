import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, ExternalLink, LogIn, LogOut, Sparkles, X } from 'lucide-react'
import type { DeepSeekAccountStateView, ModelConnectionsSurfacePort } from '@exodus/protocol'

export interface DeepSeekAccountCardProps {
  readonly port: ModelConnectionsSurfacePort
  readonly compact?: boolean | undefined
  readonly onAuthChanged?: (() => Promise<void> | void) | undefined
}

export function DeepSeekAccountCard({
  port,
  compact = false,
  onAuthChanged,
}: DeepSeekAccountCardProps) {
  const [account, setAccount] = useState<DeepSeekAccountStateView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const canUseAccount = typeof port.getAccountState === 'function'
    && typeof port.startAccountSignIn === 'function'

  const fetchAccount = useCallback(async (): Promise<DeepSeekAccountStateView | null> => {
    if (!port.getAccountState) return null
    const res = await port.getAccountState({})
    if (res.status === 'ok') {
      setAccount(res.value)
      return res.value
    }
    return null
  }, [port])

  useEffect(() => {
    if (!canUseAccount) return
    let active = true
    void fetchAccount().then(next => {
      if (!active || !next) return
      setAccount(next)
    })
    return () => { active = false }
  }, [canUseAccount, fetchAccount])

  useEffect(() => {
    if (!account?.signingIn || !port.getAccountState) return
    let cancelled = false
    const timer = window.setInterval(() => {
      void fetchAccount().then(next => {
        if (cancelled || !next) return
        if (next.signedIn) {
          void onAuthChanged?.()
        }
      })
    }, 1500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [account?.signingIn, port, fetchAccount, onAuthChanged])

  if (!canUseAccount || !account || !account.available) return null

  const handleStartSignIn = async () => {
    if (!port.startAccountSignIn || busy) return
    setBusy(true)
    setError(null)
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1'
      const res = await port.startAccountSignIn({ callbackOrigin: origin })
      if (res.status !== 'ok') {
        setError(res.status === 'denied' ? res.reason : '官方账号登录服务暂不可用')
        return
      }
      setAccount(res.value)
      if (res.value.signInUrl && typeof window !== 'undefined') {
        window.open(res.value.signInUrl, '_blank', 'noopener,noreferrer')
      }
      if (res.value.signedIn) {
        await onAuthChanged?.()
      }
    } finally {
      setBusy(false)
    }
  }

  const handleCancelSignIn = async () => {
    if (!port.cancelAccountSignIn || !account.attemptId || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await port.cancelAccountSignIn({ attemptId: account.attemptId })
      if (res.status === 'ok') {
        setAccount(res.value)
      } else {
        setError(res.status === 'denied' ? res.reason : '取消登录失败')
      }
    } finally {
      setBusy(false)
    }
  }

  const handleSignOut = async () => {
    if (!port.signOutAccount || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await port.signOutAccount({})
      if (res.status !== 'ok') {
        setError(res.status === 'denied' ? res.reason : '退出登录失败')
        return
      }
      setAccount(res.value)
      await onAuthChanged?.()
    } finally {
      setBusy(false)
    }
  }

  const identityLabel = account.userName?.trim() || account.contact?.trim() || 'DeepSeek 官方账号'

  return (
    <div
      className={compact ? 'ex-oauth-card ex-oauth-card--compact' : 'ex-oauth-card'}
      data-deepseek-account-card="true"
      data-account-status={account.signedIn ? 'signed_in' : account.signingIn ? 'signing_in' : 'signed_out'}
    >
      <div className="ex-oauth-card__head">
        <div className="ex-oauth-card__lead">
          <span className="ex-oauth-card__glyph" aria-hidden="true">
            <Sparkles size={15} strokeWidth={1.5} />
          </span>
          <div className="ex-oauth-card__copy">
            <div className="ex-oauth-card__title-row">
              <span className="ex-oauth-card__title">
                {account.signedIn ? identityLabel : 'DeepSeek 官方账号'}
              </span>
              {account.signedIn && (
                <span className="ex-oauth-card__badge" data-account-ready="true">
                  <CheckCircle2 size={12} strokeWidth={1.5} aria-hidden="true" />
                  <span>已通过官方账号授权</span>
                </span>
              )}
            </div>
            <p className="ex-oauth-card__sub">
              {account.signedIn
                ? [account.contact, account.balanceText ? `余额 ${account.balanceText}` : null].filter(Boolean).join(' · ')
                  || '已连接官方会话凭据，可直接调用 DeepSeek 模型。'
                : account.signingIn
                  ? '请在浏览器中完成 DeepSeek 官方授权，本页面将自动同步登录状态。'
                  : '一键授权 DeepSeek 官方账号，免手动复制 API Key 即可立即开始对话。'}
            </p>
          </div>
        </div>

        <div className="ex-oauth-card__actions">
          {account.signedIn ? (
            <button
              type="button"
              className="ex-btn ex-btn--ghost ex-conn-compact-btn"
              data-action="deepseek-sign-out"
              disabled={busy}
              onClick={() => { void handleSignOut() }}
            >
              <LogOut size={13.5} strokeWidth={1.5} aria-hidden="true" />
              <span>{busy ? '退出中…' : '退出账号'}</span>
            </button>
          ) : account.signingIn ? (
            <button
              type="button"
              className="ex-btn ex-btn--secondary ex-conn-compact-btn"
              data-action="deepseek-cancel-sign-in"
              disabled={busy}
              onClick={() => { void handleCancelSignIn() }}
            >
              <X size={13.5} strokeWidth={1.5} aria-hidden="true" />
              <span>取消登录</span>
            </button>
          ) : (
            <button
              type="button"
              className="ex-btn ex-btn--primary ex-conn-compact-btn"
              data-action="deepseek-sign-in"
              disabled={busy}
              onClick={() => { void handleStartSignIn() }}
            >
              <LogIn size={13.5} strokeWidth={1.5} aria-hidden="true" />
              <span>{busy ? '正在发起…' : 'DeepSeek 官方账号一键登录'}</span>
            </button>
          )}
        </div>
      </div>

      {account.signingIn && account.signInUrl && (
        <div className="ex-oauth-card__pending" role="status">
          <span>若浏览器未自动打开，请手动点击：</span>
          <a
            className="ex-oauth-card__link"
            href={account.signInUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-deepseek-signin-link="true"
          >
            <span>打开 DeepSeek 登录页</span>
            <ExternalLink size={12} strokeWidth={1.5} aria-hidden="true" />
          </a>
        </div>
      )}

      {(error || account.error) && (
        <p className="ex-profile-editor__error" role="alert">
          {error ?? account.error}
        </p>
      )}
    </div>
  )
}

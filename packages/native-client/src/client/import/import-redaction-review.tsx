import { AlertTriangle, Check, Shield } from 'lucide-react'
import type {
  BotRecord,
  RedactedText,
  RedactionReview,
  SensitiveCategory,
} from '@exodus/protocol'
import { BotOrb } from '../orb/bot-orb.tsx'

const CATEGORY_LABELS: Record<SensitiveCategory, string> = {
  api_key: 'API Key',
  token: '令牌',
  password: '密码',
  env_credential: '环境变量凭据',
  terminal_secret: '终端秘密',
  other: '疑似敏感片段',
}

export function RedactedTextInline({ spans }: { readonly spans: RedactedText }) {
  return (
    <span data-redacted-text="true">
      {spans.map((span, idx) => {
        if (span.kind === 'text') return <span key={idx}>{span.text}</span>
        if (span.kind === 'redacted') {
          return (
            <span key={idx} className="ex-redacted-span" data-redacted-category={span.category}>
              [已遮盖：{CATEGORY_LABELS[span.category]}]
            </span>
          )
        }
        return (
          <span key={idx} className="ex-gap-span" data-gap-reason={span.reason}>
            [{span.reason === 'excluded' ? '片段已排除' : '摘要截断'}]
          </span>
        )
      })}
    </span>
  )
}

export function ImportRedactionReview({
  review,
  authorizedBot,
  selectedCount,
  loading,
}: {
  readonly review: RedactionReview | null
  readonly authorizedBot: BotRecord | null
  readonly selectedCount: number
  readonly loading: boolean
}) {
  return (
    <div data-redaction-review="true" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="ex-import-summary">
        <span className="ex-ui-label">受权接收 Bot（提交后即冻结本次授权）</span>
        {authorizedBot ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <BotOrb
              botId={authorizedBot.botId}
              name={authorizedBot.name}
              avatarSpec={authorizedBot.avatarSpec}
              lifecycle={authorizedBot.lifecycleState}
              readiness={authorizedBot.readinessState}
              size={24}
            />
            <span className="ex-ui-label">{authorizedBot.name}</span>
            <span className="ex-mono ex-meta-text">{authorizedBot.botId}</span>
          </span>
        ) : (
          <span className="ex-meta-text" style={{ color: 'var(--ex-status-failed-text)' }}>
            未指定可用 Bot
          </span>
        )}
      </div>

      {loading ? (
        <p className="ex-meta-text">正在执行敏感片段审查…</p>
      ) : review === null ? (
        <p className="ex-meta-text">暂无审查摘要。</p>
      ) : (
        <div
          className={`ex-status-banner ${
            review.detectorState === 'failed'
              ? 'ex-status-banner--failed'
              : review.detectorState === 'partial'
                ? 'ex-status-banner--waiting'
                : 'ex-status-banner--running'
          }`}
          data-detector-state={review.detectorState}
        >
          {review.detectorState === 'failed' ? (
            <AlertTriangle size={16} strokeWidth={1.5} aria-hidden="true" />
          ) : review.detectorState === 'partial' ? (
            <Shield size={16} strokeWidth={1.5} aria-hidden="true" />
          ) : (
            <Check size={16} strokeWidth={1.5} aria-hidden="true" />
          )}
          <div style={{ flex: 1 }}>
            <div className="ex-ui-label">
              {review.detectorState === 'completed'
                ? '本机脱敏扫描完成'
                : review.detectorState === 'partial'
                  ? '部分会话需人工复核'
                  : '敏感检测未完成'}
            </div>
            <p className="ex-meta-text ex-tabular" style={{ margin: '4px 0 0' }}>
              已选会话 {selectedCount} 条 · 受影响会话 {review.affectedSessionCount ?? '—'} 条 · 标记疑似片段{' '}
              {review.flaggedSpanCount ?? '—'} 处
            </p>
            {review.reason && (
              <p className="ex-meta-text" style={{ margin: '4px 0 0' }}>{review.reason}</p>
            )}
            <p className="ex-meta-text" style={{ margin: '4px 0 0' }}>
              说明：已排除或遮盖的内容不参与记忆形成；自动检测可能存在漏报，提交前请核对范围。
            </p>
          </div>
        </div>
      )}
    </div>
  )
}

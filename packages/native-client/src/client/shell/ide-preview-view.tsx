import { useEffect, useState } from 'react'
import { Check, Copy, Eye, X } from 'lucide-react'
import type { DataSource } from '@exodus/protocol'
import { getPreviewDocument } from './ide-preview-fixtures.ts'
import { PreviewMarkdown } from './preview-markdown.tsx'
import type { PreviewResource, PreviewTabs } from './preview-resource-key.ts'
import type { RightPreviewRequest } from './right-preview-channel.ts'

/*
 * Right Preview pane (Cursor-light tab bar + ChatGPT-Canvas reading surface).
 * The open item's title appears exactly once, in its tab; provenance and copy
 * live on the same bar. No second context bar, header, or footer repeats it.
 */

export interface IdePreviewViewProps {
  readonly dataSource: DataSource
  readonly previewTabs: PreviewTabs
  readonly externalPreviews: ReadonlyMap<string, RightPreviewRequest>
  readonly onSelectKey: (key: string) => void
  readonly onCloseKey: (key: string) => void
}

const EXTERNAL_SOURCE_LABELS: Readonly<Record<RightPreviewRequest['kind'], string>> = {
  rich_ui: '会话卡片',
  markdown: '文档',
  code: '代码快照',
}

function tabName(resource: PreviewResource, external: RightPreviewRequest | undefined): string {
  return external?.title ?? resource.resourceId.split('/').pop() ?? resource.resourceId
}

/** Drop a leading heading that only restates the tab title. */
function stripLeadingTitle(content: string, title: string): string {
  const lines = content.split(/\r\n?|\n/)
  const firstIdx = lines.findIndex(line => line.trim().length > 0)
  const first = firstIdx >= 0 ? lines[firstIdx]!.trim() : ''
  const heading = /^#{1,4}\s+(.*)$/.exec(first)
  if (heading && (heading[1] ?? '').includes(title)) return lines.slice(firstIdx + 1).join('\n')
  return content
}

function PreviewEmpty({ title, description }: { readonly title: string; readonly description: string }) {
  return (
    <div className="ex-ide-pane" data-ide-unwired="true">
      <div className="ex-ide-empty">
        <div className="ex-ide-empty__icon" aria-hidden="true"><Eye size={18} strokeWidth={1.5} /></div>
        <p className="ex-ui-label ex-ide-empty__title">{title}</p>
        <p className="ex-meta-text ex-ide-empty__desc">{description}</p>
      </div>
    </div>
  )
}

export function IdePreviewView({ dataSource, previewTabs, externalPreviews, onSelectKey, onCloseKey }: IdePreviewViewProps) {
  const isMock = dataSource === 'mock_unwired'
  const [copied, setCopied] = useState(false)
  const activeKey = previewTabs.activeKey
  useEffect(() => { setCopied(false) }, [activeKey])

  const visibleTabs = [...previewTabs.resources].filter(([key]) => isMock || externalPreviews.has(key))
  const activeResource = activeKey ? previewTabs.resources.get(activeKey) : undefined
  const external = activeKey ? externalPreviews.get(activeKey) : undefined
  const doc = !external && isMock && activeResource ? getPreviewDocument(activeResource.resourceId) : null
  const hasContent = Boolean(external || doc)

  const isProse = external ? external.kind !== 'code' : doc?.language === 'markdown'
  const rawText = external ? external.content : (doc?.lines.join('\n') ?? '')
  const sourceLabel = external ? EXTERNAL_SOURCE_LABELS[external.kind] : (doc ? `${doc.language.toUpperCase()} · 只读` : '')
  const badge = [
    activeResource?.origin === 'branch' ? '历史分支' : null,
    sourceLabel || null,
    isMock ? '模拟' : null,
  ].filter(Boolean).join(' · ')

  const handleCopy = () => {
    void navigator.clipboard?.writeText(rawText).catch(() => undefined)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <div
      className="ex-ide-view ex-ide-view--preview"
      data-ide-pane="preview"
      data-preview-path={external?.key ?? doc?.path ?? ''}
      data-preview-kind={external?.kind ?? (doc ? (isProse ? 'markdown' : 'code') : 'none')}
    >
      <div className="ex-preview-bar" data-ide-context-bar="preview">
        <div className="ex-preview-bar__tabs" role="tablist" aria-label="已打开的预览项">
          {visibleTabs.map(([key, resource]) => {
            const ext = externalPreviews.get(key)
            const name = tabName(resource, ext)
            const isCurrent = key === activeKey
            const source = ext
              ? (ext.subtitle ? `${ext.title} · ${ext.subtitle}` : ext.title)
              : `${resource.workspace}/${resource.resourceId} · ${resource.version}`
            return (
              <span key={key} data-preview-tab={key} className="ex-preview-tab" data-active={isCurrent ? 'true' : 'false'}>
                <button
                  type="button" role="tab" aria-selected={isCurrent} className="ex-preview-tab__btn"
                  data-preview-key={key} data-resource-origin={resource.origin} title={source}
                  onClick={() => onSelectKey(key)}
                >
                  {name}
                </button>
                <button type="button" className="ex-preview-tab__close" aria-label={`关闭 ${name}`} onClick={() => onCloseKey(key)}>
                  <X size={11} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </span>
            )
          })}
        </div>
        {hasContent && (
          <div className="ex-preview-bar__right">
            {badge && <span className="ex-preview-badge" title={doc?.meta ?? external?.subtitle}>{badge}</span>}
            <button
              type="button" className="ex-preview-copy" title={copied ? '已复制' : '复制内容'}
              aria-label={copied ? '已复制预览内容' : '复制预览内容'} data-action="copy-preview" onClick={handleCopy}
            >
              {copied ? <Check size={13} strokeWidth={1.5} aria-hidden="true" /> : <Copy size={13} strokeWidth={1.5} aria-hidden="true" />}
            </button>
          </div>
        )}
      </div>

      {!hasContent ? (
        isMock || externalPreviews.size > 0 ? (
          <PreviewEmpty title="尚未选中预览内容" description="在「文件」树、「更改」列表、对话卡片或伴侣栏「输出内容」中打开任意项，即可在此以轻盈画布阅读。" />
        ) : (
          <PreviewEmpty title="当前未接入实时工作区文件投影" description="点击消息中的卡片或伴侣栏输出后，将在此安全渲染只读内容；不会伪造实时文件。" />
        )
      ) : (
        <div className="ex-preview-canvas" role="region" aria-label={`${external?.title ?? doc?.filename ?? ''} 只读内容`}>
          {external?.subtitle && <p className="ex-preview-caption ex-tabular">{external.subtitle}</p>}
          {isProse ? (
            <PreviewMarkdown content={external ? stripLeadingTitle(rawText, external.title) : rawText} />
          ) : (
            <div className="ex-preview-code">
              {rawText.split('\n').map((line, idx) => (
                <div key={idx} className="ex-preview-code__line">
                  <span className="ex-preview-code__ln ex-tabular" aria-hidden="true">{idx + 1}</span>
                  <span className="ex-preview-code__text">{line || ' '}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

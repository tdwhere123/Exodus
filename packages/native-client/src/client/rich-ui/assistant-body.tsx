import { useMemo } from 'react'
import { AlertCircle } from 'lucide-react'
import type { BotId, RichUiItemView, RichUiScopeRef, RichUiView } from '@exodus/protocol'
import { parseRichUiAnchors, type AnchorItemRef } from './rich-ui-anchors.ts'
import { RichUiItemRenderer } from './rich-ui-registry.tsx'
import { useRichUiViews } from './use-rich-ui-views.ts'

type ResolvedItemEntry = {
  readonly view: RichUiView
  readonly item: RichUiItemView
  readonly siblingItems: ReadonlyMap<string, RichUiItemView>
}

export function AssistantBody({
  scope,
  messageId,
  text,
  final,
}: {
  readonly scope: RichUiScopeRef | null
  readonly messageId: string
  readonly text: string
  readonly final: boolean
  readonly authorBotId?: BotId | undefined
}) {
  const { views } = useRichUiViews(scope, messageId)

  const { anchorRefs, itemLookup, tabOwnedIds } = useMemo(() => {
    const refs: AnchorItemRef[] = []
    const lookup = new Map<string, ResolvedItemEntry>()
    const ownedByTabs = new Set<string>()

    for (const view of views) {
      const siblings = new Map(view.items.map(item => [item.key, item]))
      for (const item of view.items) {
        refs.push({
          key: item.key,
          viewId: view.viewId,
          itemId: item.itemId,
          createdAt: view.createdAt,
          ord: item.ord,
        })
        lookup.set(`${view.viewId}:${item.itemId}`, { view, item, siblingItems: siblings })
        if (item.type === 'tabs' && Array.isArray(item.params.panels)) {
          for (const panel of item.params.panels as readonly { itemKeys?: readonly string[] }[]) {
            for (const refKey of panel.itemKeys ?? []) {
              const child = siblings.get(refKey)
              if (child && child.type !== 'tabs') ownedByTabs.add(`${view.viewId}:${child.itemId}`)
            }
          }
        }
      }
    }
    return { anchorRefs: refs, itemLookup: lookup, tabOwnedIds: ownedByTabs }
  }, [views])

  const parsed = useMemo(() => {
    if (anchorRefs.length === 0) return null
    return parseRichUiAnchors({ role: 'assistant', text, final, items: anchorRefs })
  }, [anchorRefs, final, text])

  if (!parsed) {
    return <ProseParagraphs text={text} />
  }

  const unreferenced = parsed.unreferenced.filter(ref => !tabOwnedIds.has(`${ref.viewId}:${ref.itemId}`))

  return (
    <div className="ex-rui-body">
      {parsed.segments.map((seg, idx) => {
        if (seg.kind === 'markdown') {
          return seg.text.trim().length > 0 ? <ProseParagraphs key={`md-${idx}`} text={seg.text} /> : null
        }
        if (seg.kind === 'duplicate_anchor') {
          return (
            <div
              key={`dup-${seg.key}-${idx}`}
              className="ex-rui-dup-chip"
              role="status"
              data-rich-ui-error="duplicate_anchor"
              data-rich-ui-key={seg.key}
            >
              <AlertCircle size={13} strokeWidth={1.5} aria-hidden="true" />
              <span>重复锚点 {`{{ui:${seg.key}}}`}（已保留首次出现的组件）</span>
            </div>
          )
        }
        const entry = itemLookup.get(`${seg.ref.viewId}:${seg.ref.itemId}`)
        if (!entry) return null
        return (
          <RichUiItemRenderer
            key={`${seg.ref.viewId}:${seg.ref.itemId}`}
            view={entry.view}
            item={entry.item}
            siblingItems={entry.siblingItems}
          />
        )
      })}

      {unreferenced.length > 0 && (
        <section className="ex-rui-others" aria-label="其他结果" data-rich-ui-others="true">
          <div className="ex-rui-others__title">其他结果</div>
          <div className="ex-rui-others__grid">
            {unreferenced.map(ref => {
              const entry = itemLookup.get(`${ref.viewId}:${ref.itemId}`)
              if (!entry) return null
              return (
                <RichUiItemRenderer
                  key={`${ref.viewId}:${ref.itemId}`}
                  view={entry.view}
                  item={entry.item}
                  siblingItems={entry.siblingItems}
                />
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
}

export function ProseParagraphs({ text }: { readonly text: string }) {
  const blocks = text.split(/\n{2,}/)
  if (blocks.length <= 1) return <p className="ex-msg-p">{text}</p>
  return (
    <>
      {blocks.map((block, index) => (
        <p key={index} className="ex-msg-p">{block}</p>
      ))}
    </>
  )
}

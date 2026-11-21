import { ArrowUpRight, FileText, Layers, MessageSquare, ShieldAlert, X } from 'lucide-react'
import type {
  BotRecord,
  ExodusMessageSourceView,
  GraphNodeView,
  MemoryDetailView,
  MemoryRef,
  MemoryScope,
  MemorySurfacePort,
  RoomRecord,
  SourceRef,
  SurfaceResult,
} from '@exodus/protocol'
import { UnwiredNotice } from '../data/provenance-ribbon.tsx'
import { formatMemoryTime } from '../shell/memory-popover-query.ts'
import { MemoryCorrectionForm } from './memory-correction-form.tsx'
import { memoryGraphNotice } from './memory-graph-query.ts'

function describeScope(
  scope: MemoryScope,
  bots: readonly BotRecord[],
  rooms: readonly RoomRecord[],
): string {
  if (scope.kind === 'bot') {
    const bot = bots.find(b => b.botId === scope.botId)
    return `Bot 专属 · ${bot?.name ?? scope.botId}`
  }
  if (scope.kind === 'room_shared') {
    const room = rooms.find(r => r.roomId === scope.roomId)
    return `Room 共享 · ${room?.name ?? scope.roomId}`
  }
  return '用户管理只读视角'
}

function describeLayer(layer: GraphNodeView['layer'] | undefined): string {
  if (layer === 'source') return '来源层'
  if (layer === 'cognition') return '认知层'
  return '未标明层级'
}

export function MemoryDetailDrawer({
  detailRef,
  node,
  result,
  loading,
  bots,
  rooms,
  memoryPort,
  onClose,
  onRefreshDetail,
  onJumpToMessage,
  onOpenExternalSource,
}: {
  readonly detailRef: MemoryRef | null
  readonly node: GraphNodeView | null
  readonly result: SurfaceResult<MemoryDetailView> | null
  readonly loading: boolean
  readonly bots: readonly BotRecord[]
  readonly rooms: readonly RoomRecord[]
  readonly memoryPort: MemorySurfacePort
  readonly onClose: () => void
  readonly onRefreshDetail: (ref: MemoryRef) => void
  readonly onJumpToMessage: (location: ExodusMessageSourceView['location'], messageId: string) => void
  readonly onOpenExternalSource: (ref: SourceRef) => void
}) {
  if (!detailRef) return null

  return (
    <aside
      className="ex-memory-drawer"
      aria-label="记忆详情抽屉"
      data-memory-detail-drawer="true"
      data-detail-ref={detailRef}
    >
      <div className="ex-memory-drawer__eyebrow">
        <div className="ex-memory-drawer__provenance">
          {result?.status === 'ok' && (
            <>
              <span className="ex-memory-group-tag">{describeScope(result.value.scope, bots, rooms)}</span>
              <span className="ex-memory-group-tag">
                <Layers size={11} strokeWidth={1.5} aria-hidden="true" />
                <span>{describeLayer(node?.layer)}</span>
              </span>
              <span className="ex-meta-text ex-tabular">更新于 {formatMemoryTime(result.value.updatedAt)}</span>
            </>
          )}
          <code className="ex-memory-drawer__ref ex-mono">{detailRef}</code>
        </div>

        <button
          type="button"
          className="ex-memory-drawer__close"
          aria-label="关闭记忆详情"
          onClick={onClose}
        >
          <X size={15} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>

      {result?.status === 'ok' && (
        <div className="ex-memory-stages" aria-label="记忆状态四段口径" data-memory-stages="true">
          <div className="ex-memory-stage" data-stage-state={result.value.sources.length > 0 ? 'recorded' : 'unverified'}>
            <span className="ex-memory-stage__dot" aria-hidden="true" />
            <span className="ex-memory-stage__label">来源已录入</span>
            <span className="ex-memory-stage__value ex-tabular">
              {result.value.sources.length > 0 ? `${result.value.sources.length} 处` : '暂无'}
            </span>
          </div>
          <div className="ex-memory-stage" data-stage-state="possible">
            <span className="ex-memory-stage__dot" aria-hidden="true" />
            <span className="ex-memory-stage__label">可能可召回</span>
            <span className="ex-memory-stage__value">范围索引内</span>
          </div>
          <div className="ex-memory-stage" data-stage-state="per-request">
            <span className="ex-memory-stage__dot" aria-hidden="true" />
            <span className="ex-memory-stage__label">请求实际注入</span>
            <span className="ex-memory-stage__value">会话核实</span>
          </div>
          <div className="ex-memory-stage" data-stage-state="unasserted">
            <span className="ex-memory-stage__dot" aria-hidden="true" />
            <span className="ex-memory-stage__label">模型确实采用</span>
            <span className="ex-memory-stage__value">不可静态断言</span>
          </div>
        </div>
      )}

      <h4 className="ex-memory-drawer__title">{node?.label ?? '记忆详情'}</h4>

      {loading && !result ? (
        <p className="ex-meta-text" role="status">正在读取记忆详情与授权来源…</p>
      ) : !result ? (
        <p className="ex-meta-text" role="status">等待加载详情…</p>
      ) : result.status === 'denied' ? (
        <div className="ex-status-banner ex-status-banner--failed" role="alert">
          <ShieldAlert size={15} strokeWidth={1.5} aria-hidden="true" />
          <div className="ex-status-banner__body">
            <strong>无权查看此记忆</strong>
            <p className="ex-meta-text ex-status-banner__desc">该条目的读取权限已被撤销或超出当前范围。</p>
          </div>
        </div>
      ) : result.status === 'unavailable' ? (
        <UnwiredNotice
          reason={result.reason}
          title={memoryGraphNotice(result)}
          detail="无法读取该记忆条目的完整内容与来源。"
        />
      ) : (
        <div className="ex-memory-drawer__body">
          <p className="ex-memory-drawer__text" data-memory-detail-body="true">{result.value.body}</p>

          <section className="ex-memory-sources" aria-label="关联来源">
            <div className="ex-memory-sources__head">
              <span className="ex-memory-section-eyebrow">来源层证据</span>
              <span className="ex-meta-text ex-tabular">{result.value.sources.length} 处</span>
            </div>
            {result.value.sources.length === 0 ? (
              <p className="ex-meta-text">当前条目尚未关联可展示的授权来源。</p>
            ) : (
              <ul className="ex-memory-sources__list">
                {result.value.sources.map(src => (
                  <li key={src.sourceRef} className="ex-memory-source-row">
                    {src.kind === 'exodus_message' ? (
                      <button
                        type="button"
                        className="ex-memory-source-item"
                        data-action="jump-to-source-message"
                        data-source-ref={src.sourceRef}
                        onClick={() => onJumpToMessage(src.location, src.messageId)}
                      >
                        <div className="ex-memory-source-item__top">
                          <span className="ex-memory-source-row__kind">
                            <MessageSquare size={13} strokeWidth={1.5} aria-hidden="true" />
                            <span>Exodus 对话消息</span>
                          </span>
                          <span className="ex-memory-source-item__cta">
                            <span>跳回原消息</span>
                            <ArrowUpRight size={13} strokeWidth={1.5} aria-hidden="true" />
                          </span>
                        </div>
                        <p className="ex-meta-text ex-memory-source-row__excerpt">{src.excerpt}</p>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="ex-memory-source-item"
                        data-action="open-external-source"
                        data-source-ref={src.sourceRef}
                        onClick={() => onOpenExternalSource(src.sourceRef)}
                      >
                        <div className="ex-memory-source-item__top">
                          <span className="ex-memory-source-row__kind">
                            <FileText size={13} strokeWidth={1.5} aria-hidden="true" />
                            <span>外部来源 · {src.origin}</span>
                          </span>
                          <span className="ex-memory-source-item__cta">
                            <span>{src.available ? '只读查看来源' : '查看摘录（原文件不可用）'}</span>
                            <ArrowUpRight size={13} strokeWidth={1.5} aria-hidden="true" />
                          </span>
                        </div>
                        <p className="ex-meta-text ex-memory-source-row__excerpt">{src.excerpt}</p>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <MemoryCorrectionForm
            memoryRef={result.value.memoryRef}
            currentBody={result.value.body}
            governance={result.value.governance}
            memoryPort={memoryPort}
            onDetailRefreshed={() => onRefreshDetail(result.value.memoryRef)}
          />
        </div>
      )}
    </aside>
  )
}

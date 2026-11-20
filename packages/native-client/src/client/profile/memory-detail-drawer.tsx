import { ArrowUpRight, BookOpen, FileText, Layers, MessageSquare, ShieldAlert, X } from 'lucide-react'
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
  if (layer === 'source') return '来源层（SourceRecord / EvidenceCapsule）'
  if (layer === 'cognition') return '认知层（MemoryEntry / SynthesisCapsule）'
  return '层级未标明'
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
      <div className="ex-memory-drawer__head">
        <div className="ex-memory-drawer__title-group">
          <BookOpen size={15} strokeWidth={1.5} aria-hidden="true" />
          <div className="ex-memory-drawer__titles">
            <h4 className="ex-memory-drawer__title">{node?.label ?? '记忆详情'}</h4>
            <code className="ex-memory-drawer__ref ex-mono">{detailRef}</code>
          </div>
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
          <div className="ex-memory-drawer__meta-row">
            <span className="ex-memory-group-tag">{describeScope(result.value.scope, bots, rooms)}</span>
            <span className="ex-memory-group-tag">
              <Layers size={11} strokeWidth={1.5} aria-hidden="true" />
              <span>{describeLayer(node?.layer)}</span>
            </span>
            <span className="ex-meta-text ex-tabular">更新：{formatMemoryTime(result.value.updatedAt)}</span>
          </div>

          <p className="ex-memory-drawer__text" data-memory-detail-body="true">{result.value.body}</p>

          <div className="ex-memory-stages" aria-label="记忆状态四段口径" data-memory-stages="true">
            <div className="ex-memory-stage" data-stage-state={result.value.sources.length > 0 ? 'recorded' : 'unverified'}>
              <span className="ex-memory-stage__label">来源已录入</span>
              <span className="ex-memory-stage__value">
                {result.value.sources.length > 0 ? `${result.value.sources.length} 处来源` : '暂无来源'}
              </span>
            </div>
            <div className="ex-memory-stage" data-stage-state="possible">
              <span className="ex-memory-stage__label">可能可召回</span>
              <span className="ex-memory-stage__value">位于当前范围索引</span>
            </div>
            <div className="ex-memory-stage" data-stage-state="per-request">
              <span className="ex-memory-stage__label">请求实际注入</span>
              <span className="ex-memory-stage__value">需在会话 Context 核实</span>
            </div>
            <div className="ex-memory-stage" data-stage-state="unasserted">
              <span className="ex-memory-stage__label">模型确实采用</span>
              <span className="ex-memory-stage__value">不可静态断言</span>
            </div>
          </div>

          <section className="ex-memory-sources" aria-label="关联来源">
            <div className="ex-memory-sources__head">
              <span className="ex-ui-label">来源层证据</span>
              <span className="ex-meta-text ex-tabular">{result.value.sources.length} 处</span>
            </div>
            {result.value.sources.length === 0 ? (
              <p className="ex-meta-text">当前条目尚未关联可展示的授权来源。</p>
            ) : (
              <ul className="ex-memory-sources__list">
                {result.value.sources.map(src => (
                  <li key={src.sourceRef} className="ex-memory-source-row">
                    <div className="ex-memory-source-row__top">
                      <span className="ex-memory-source-row__kind">
                        {src.kind === 'exodus_message' ? (
                          <MessageSquare size={13} strokeWidth={1.5} aria-hidden="true" />
                        ) : (
                          <FileText size={13} strokeWidth={1.5} aria-hidden="true" />
                        )}
                        <span>{src.kind === 'exodus_message' ? 'Exodus 对话消息' : `外部来源 · ${src.origin}`}</span>
                      </span>
                      {src.kind === 'exodus_message' ? (
                        <button
                          type="button"
                          className="ex-memory-source-row__btn"
                          data-action="jump-to-source-message"
                          data-source-ref={src.sourceRef}
                          onClick={() => onJumpToMessage(src.location, src.messageId)}
                        >
                          <span>跳回原消息</span>
                          <ArrowUpRight size={13} strokeWidth={1.5} aria-hidden="true" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="ex-memory-source-row__btn"
                          data-action="open-external-source"
                          data-source-ref={src.sourceRef}
                          onClick={() => onOpenExternalSource(src.sourceRef)}
                        >
                          <span>{src.available ? '只读查看来源' : '查看摘录（原文件不可用）'}</span>
                          <ArrowUpRight size={13} strokeWidth={1.5} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    <p className="ex-meta-text ex-memory-source-row__excerpt">{src.excerpt}</p>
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

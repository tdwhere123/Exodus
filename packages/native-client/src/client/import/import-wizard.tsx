import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, Check, Clock, FileCode, Folder, Terminal, X } from 'lucide-react'
import {
  botId,
  requestId,
  type BotRecord,
  type ImportBatchItemView,
  type ImportBatchView,
  type ImportScanView,
  type ImportSessionCandidate,
  type ImportSurfacePort,
  type ImportToolEntry,
  type ImportToolKind,
  type RedactionReview,
} from '@exodus/protocol'
import { ProvenanceRibbon, UnwiredNotice } from '../data/provenance-ribbon.tsx'
import { ImportBatchDetail } from './import-batch-detail.tsx'
import { ImportRedactionReview } from './import-redaction-review.tsx'
import {
  createInitialSelectionState,
  toImportSelection,
  type ImportSelectionState,
} from './import-selection.ts'
import { ImportSessionTree } from './import-session-tree.tsx'

type WizardStep = 'sources' | 'scan' | 'select' | 'review' | 'confirm'

const STEP_ITEMS: readonly { readonly id: WizardStep; readonly index: string; readonly label: string }[] = [
  { id: 'sources', index: '1', label: '来源' },
  { id: 'scan', index: '2', label: '扫描' },
  { id: 'select', index: '3', label: '选择' },
  { id: 'review', index: '4', label: '审查' },
  { id: 'confirm', index: '5', label: '确认' },
]

function authorizationLabel(auth: ImportToolEntry['authorization']): string {
  switch (auth) {
    case 'granted':
      return '已授权'
    case 'not_requested':
      return '待授权'
    case 'denied':
      return '已拒绝'
    case 'revoked':
      return '已撤销'
  }
}

export function ImportWizardModal({
  open,
  importPort,
  primaryBot,
  restoreFocusTo,
  onClose,
  onBatchSubmitted,
}: {
  readonly open: boolean
  readonly importPort: ImportSurfacePort
  readonly primaryBot: BotRecord | null
  readonly restoreFocusTo: HTMLElement | null
  readonly onClose: () => void
  readonly onBatchSubmitted?: (batchId: string) => void
}) {
  const [step, setStep] = useState<WizardStep>('sources')
  const [tools, setTools] = useState<readonly ImportToolEntry[]>([])
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null)
  const [selectedTool, setSelectedTool] = useState<ImportToolKind>('codex_cli')
  const [customPath, setCustomPath] = useState('')
  const [scan, setScan] = useState<ImportScanView | null>(null)
  const [candidates, setCandidates] = useState<readonly ImportSessionCandidate[]>([])
  const [selection, setSelection] = useState<ImportSelectionState>(() => createInitialSelectionState([]))
  const [review, setReview] = useState<RedactionReview | null>(null)
  const [reviewLoading, setReviewLoading] = useState(false)
  const [batch, setBatch] = useState<ImportBatchView | null>(null)
  const [batchItems, setBatchItems] = useState<readonly ImportBatchItemView[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadTools = useCallback(async () => {
    setUnavailableReason(null)
    setError(null)
    const res = await importPort.listTools()
    if (res.status === 'ok') {
      setTools(res.value)
      if (res.value[0]) setSelectedTool(res.value[0].tool)
    } else if (res.status === 'unavailable') {
      setUnavailableReason(res.reason)
      setTools([])
    } else {
      setError(res.reason)
    }
  }, [importPort])

  useEffect(() => {
    if (!open) return
    void loadTools()
  }, [open, loadTools])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        restoreFocusTo?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose, restoreFocusTo])

  if (!open) return null

  const closeWizard = () => {
    onClose()
    restoreFocusTo?.focus()
  }

  const startScan = async (tool: ImportToolKind, rootPath?: string | null) => {
    setSelectedTool(tool)
    setBusy(true)
    setError(null)
    setStep('scan')
    try {
      const receipt = await importPort.startScan({
        requestId: requestId(`scan-${Date.now()}`),
        tool,
        rootPath: rootPath || null,
      })
      if (receipt.status !== 'accepted') {
        setError(receipt.status === 'rejected' ? receipt.reason : '扫描回执等待核实')
        return
      }
      const scanRes = await importPort.getScan(receipt.ref)
      if (scanRes.status !== 'ok') {
        setUnavailableReason(scanRes.status === 'unavailable' ? scanRes.reason : scanRes.reason)
        return
      }
      setScan(scanRes.value)
      if (scanRes.value.state === 'completed') {
        const pageRes = await importPort.listCandidates(scanRes.value.scanId, null)
        if (pageRes.status === 'ok') {
          setCandidates(pageRes.value.items)
          setSelection(createInitialSelectionState(pageRes.value.items))
          setStep('select')
        }
      }
    } finally {
      setBusy(false)
    }
  }

  const goToReview = async () => {
    if (!scan) return
    setStep('review')
    setReviewLoading(true)
    setError(null)
    try {
      const res = await importPort.getRedactionReview(scan.scanId, toImportSelection(selection, candidates))
      if (res.status === 'ok') setReview(res.value)
      else setError(res.reason)
    } finally {
      setReviewLoading(false)
    }
  }

  const handleConfirmImport = async () => {
    if (!scan || !primaryBot) return
    setBusy(true)
    setError(null)
    try {
      const receipt = await importPort.submitBatch({
        requestId: requestId(`import-${Date.now()}`),
        scanId: scan.scanId,
        authorizedBotId: botId(primaryBot.botId),
        selection: toImportSelection(selection, candidates),
      })
      if (receipt.status !== 'accepted') {
        setError(receipt.status === 'rejected' ? receipt.reason : '提交回执等待核实')
        return
      }
      const [batchRes, itemsRes] = await Promise.all([
        importPort.getBatch(receipt.ref),
        importPort.listBatchItems(receipt.ref, null),
      ])
      if (batchRes.status === 'ok') setBatch(batchRes.value)
      if (itemsRes.status === 'ok') setBatchItems(itemsRes.value.items)
      setStep('confirm')
      onBatchSubmitted?.(receipt.ref)
    } finally {
      setBusy(false)
    }
  }

  const selectedCount = selection.selectedKeys.size
  const activeStepIdx = STEP_ITEMS.findIndex(item => item.id === step)

  return (
    <div
      className="ex-modal-backdrop"
      role="presentation"
      onClick={e => { if (e.target === e.currentTarget) closeWizard() }}
    >
      <div
        className="ex-modal ex-modal--wide ex-import-modal ex-morph"
        role="dialog"
        aria-modal="true"
        aria-label="历史会话导入向导"
        data-import-wizard="true"
      >
        <div className="ex-modal__head">
          <div className="ex-import-head-title">
            <h2 className="ex-section-title">导入历史会话</h2>
            <ProvenanceRibbon dataSource={importPort.dataSource} label="ImportSurfacePort" />
          </div>
          <button type="button" className="ex-rail__icon-btn" aria-label="离开向导" onClick={closeWizard}>
            <X size={16} strokeWidth={1.5} />
          </button>
        </div>

        <nav className="ex-import-steps" aria-label="导入步骤">
          {STEP_ITEMS.map((item, idx) => {
            const isActive = step === item.id
            const isCompleted = idx < activeStepIdx
            return (
              <div
                key={item.id}
                className="ex-import-step"
                data-active={isActive ? 'true' : 'false'}
                data-completed={isCompleted ? 'true' : 'false'}
              >
                <span className="ex-import-step__num ex-tabular" aria-hidden="true">
                  {isCompleted ? <Check size={12} strokeWidth={1.5} /> : item.index}
                </span>
                <span className="ex-import-step__label">{item.label}</span>
                {idx < STEP_ITEMS.length - 1 && (
                  <span className="ex-import-step__connector" aria-hidden="true" />
                )}
              </div>
            )
          })}
        </nav>

        <div className="ex-import-body">
          {unavailableReason ? (
            <UnwiredNotice
              reason={unavailableReason}
              title="Alaya 历史导入服务尚未接线"
              detail="当前未连接 Alaya 导入通道，无法在本机执行只读扫描或提交导入；关闭弹窗不会影响其他对话。"
            />
          ) : step === 'sources' ? (
            <div className="ex-import-sources">
              <p className="ex-meta-text ex-import-lead">
                仅只读扫描您明确授权的外部对话工具目录，不会修改、移动或清理原有记录。
              </p>
              <div className="ex-import-source-list">
                {tools.map(entry => {
                  const ToolIcon = entry.tool === 'codex_cli' ? Terminal : FileCode
                  return (
                    <div key={entry.tool} className="ex-import-source-row">
                      <span className="ex-import-source-row__icon" aria-hidden="true">
                        <ToolIcon size={18} strokeWidth={1.5} />
                      </span>
                      <div className="ex-import-source-row__info">
                        <div className="ex-import-source-row__title">
                          <span className="ex-ui-label">
                            {entry.tool === 'codex_cli' ? 'Codex CLI' : 'Claude Code'}
                          </span>
                          <span
                            className={`ex-import-pill ${
                              entry.authorization === 'granted' ? 'ex-import-pill--new' : 'ex-import-pill--neutral'
                            }`}
                          >
                            {authorizationLabel(entry.authorization)}
                          </span>
                        </div>
                        <div className="ex-mono ex-meta-text ex-import-source-row__path">
                          {entry.rootPath ?? '等待授权目录'}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="ex-btn ex-btn--primary"
                        disabled={busy}
                        data-action={`scan-${entry.tool}`}
                        onClick={() => void startScan(entry.tool, entry.rootPath)}
                      >
                        扫描本机
                      </button>
                    </div>
                  )
                })}
              </div>
              <div className="ex-import-manual-row">
                <Folder size={16} strokeWidth={1.5} aria-hidden="true" />
                <input
                  type="text"
                  className="ex-input ex-mono"
                  value={customPath}
                  onChange={e => setCustomPath(e.target.value)}
                  placeholder="或指定自定义目录 / 导出 JSONL 路径"
                  aria-label="自定义目录或导出文件路径"
                />
                <button
                  type="button"
                  className="ex-btn ex-btn--secondary"
                  disabled={!customPath.trim() || busy}
                  onClick={() => void startScan(selectedTool, customPath.trim())}
                >
                  手动扫描
                </button>
              </div>
            </div>
          ) : step === 'scan' ? (
            <div className="ex-import-scan-card" data-scan-state={scan?.state ?? 'scanning'}>
              {busy ? (
                <Clock size={18} strokeWidth={1.5} aria-hidden="true" />
              ) : scan?.state === 'failed' || scan?.state === 'permission_needed' ? (
                <AlertCircle size={18} strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <Check size={18} strokeWidth={1.5} aria-hidden="true" />
              )}
              <p className="ex-ui-text ex-import-scan-card__text">
                {busy
                  ? '正在只读解析会话索引…'
                  : scan?.state === 'permission_needed'
                    ? '目录权限尚未授予，请授权后再试。'
                    : scan?.state === 'no_records'
                      ? '未发现可导入的增量记录。'
                      : scan?.state === 'failed'
                        ? `扫描失败：${scan.reason ?? '未知原因'}`
                        : '扫描已就绪'}
              </p>
            </div>
          ) : step === 'select' ? (
            <ImportSessionTree
              candidates={candidates}
              selection={selection}
              onChangeSelection={setSelection}
            />
          ) : step === 'review' ? (
            <div className="ex-import-review-stage">
              <p className="ex-meta-text ex-import-lead">
                提交后将冻结本次选择范围与受权接收 Bot，并在后台交由 Alaya 异步形成记忆。
              </p>
              <ImportRedactionReview
                review={review}
                authorizedBot={primaryBot}
                selectedCount={selectedCount}
                loading={reviewLoading}
              />
            </div>
          ) : batch ? (
            <ImportBatchDetail batch={batch} items={batchItems} />
          ) : null}

          {error && (
            <p className="ex-meta-text ex-import-error" role="alert">
              {error}
            </p>
          )}
        </div>

        <div className="ex-modal__foot">
          {step === 'select' && (
            <>
              <button type="button" className="ex-btn ex-btn--ghost" onClick={() => setStep('sources')}>
                返回来源
              </button>
              <button
                type="button"
                className="ex-btn ex-btn--primary"
                disabled={selectedCount === 0}
                data-action="import-next-review"
                onClick={() => void goToReview()}
              >
                下一步：敏感审查（已选 {selectedCount}）
              </button>
            </>
          )}
          {step === 'review' && (
            <>
              <button type="button" className="ex-btn ex-btn--ghost" onClick={() => setStep('select')}>
                返回选择
              </button>
              <button
                type="button"
                className={busy ? 'ex-btn ex-btn--primary ex-btn-pending-glow' : 'ex-btn ex-btn--primary'}
                disabled={busy || !primaryBot || selectedCount === 0}
                data-action="import-submit-batch"
                onClick={() => void handleConfirmImport()}
              >
                {busy ? '正在提交…' : '开始导入'}
              </button>
            </>
          )}
          {(step === 'sources' || step === 'scan' || step === 'confirm') && (
            <button type="button" className="ex-btn ex-btn--secondary" onClick={closeWizard}>
              {step === 'confirm' ? '后台继续，关闭窗口' : '关闭'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

import { useLayoutEffect, useMemo, useState } from 'react'
import {
  botId,
  type AvatarSpec,
  type BotLifecycleState,
  type BotRecord,
  type ModelReadiness,
} from '@exodus/protocol'
import { ProvenanceRibbon } from '../data/provenance-ribbon.tsx'
import { SurfacesProvider } from '../data/surfaces.tsx'
import { ImportBatchDetail } from '../import/import-batch-detail.tsx'
import { ImportWizardModal } from '../import/import-wizard.tsx'
import { AvatarPicker } from '../onboarding/avatar-picker.tsx'
import { CreationResultCard } from '../onboarding/creation-result-card.tsx'
import { FirstBotFlow } from '../onboarding/first-bot-flow.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import type { OrbActivityState, OrbAttentionState } from '../orb/orb-appearance.ts'
import { CURATED_ORB_HUES } from '../orb/orb-palette.ts'
import { RoomOrbCluster } from '../orb/room-orb-cluster.tsx'
import { WorkerOrb } from '../orb/worker-orb.tsx'
import { AppShell } from '../shell/app-shell.tsx'
import { enrichMockMessagesWithProcess } from '../shell/branch-preview-fixtures.ts'
import {
  MOCK_BATCH_CARDS,
  MOCK_BATCH_ITEMS,
  MOCK_BOT_ACTIVITY,
  MOCK_BOTS,
  MOCK_IMPORT_BATCHES,
  MOCK_MESSAGES_BY_BOT,
  SAMPLE_PHOTO_DATA_URL,
} from './fixtures/scenarios.ts'
import { createMockHostController } from './mock-host-port.ts'
import { createMockImportSurface } from './mock-import-surface.ts'
import { createMockMemorySurface } from './mock-memory-surface.ts'
import { createMockModelConnectionsSurface } from './mock-model-connections-surface.ts'
import { createMockWorkspaceSurface } from './mock-workspace-surface.ts'

const ORB_SIZES = [16, 20, 24, 28, 40, 64] as const

const ORB_STATES: readonly {
  readonly label: string
  readonly lifecycle: BotLifecycleState
  readonly readiness: ModelReadiness
  readonly activity: OrbActivityState
  readonly attention: OrbAttentionState
}[] = [
  { label: '空闲', lifecycle: 'active', readiness: 'ready', activity: 'idle', attention: 'none' },
  { label: '回复中', lifecycle: 'active', readiness: 'ready', activity: 'running', attention: 'none' },
  { label: '等待处理', lifecycle: 'active', readiness: 'ready', activity: 'idle', attention: 'waiting_user' },
  { label: '失败', lifecycle: 'active', readiness: 'ready', activity: 'failed', attention: 'none' },
  { label: '模型未就绪', lifecycle: 'active', readiness: 'model_unavailable', activity: 'idle', attention: 'none' },
  { label: '已归档', lifecycle: 'archived', readiness: 'ready', activity: 'idle', attention: 'none' },
  { label: '已删除墓碑', lifecycle: 'deleted_tombstone', readiness: 'model_unavailable', activity: 'idle', attention: 'none' },
]

export function StateGallery() {
  const [viewMode, setViewMode] = useState<'workspace' | 'gallery'>('workspace')
  const [bumpVersion, setBumpVersion] = useState(0)
  const [pickerAvatar, setPickerAvatar] = useState<AvatarSpec>({ kind: 'hue', hueIndex: 0 })
  const pickerName = 'Giverny'
  const [galleryImportOpen, setGalleryImportOpen] = useState(false)
  const [batchBots, setBatchBots] = useState<readonly BotRecord[]>(() => MOCK_BATCH_CARDS[0]?.bots ?? [])
  const [batchFailures, setBatchFailures] = useState(() => MOCK_BATCH_CARDS[0]?.failures ?? [])

  const hostController = useMemo(() => createMockHostController(), [])
  const importPort = useMemo(() => createMockImportSurface(), [])
  const memoryPort = useMemo(() => createMockMemorySurface(), [])
  const workspacePort = useMemo(() => createMockWorkspaceSurface(), [])
  const modelConnectionsPort = useMemo(() => createMockModelConnectionsSurface(), [])

  const enrichedMessagesByBot = useMemo(
    () => enrichMockMessagesWithProcess(MOCK_MESSAGES_BY_BOT),
    [],
  )

  const surfaces = useMemo(
    () => ({
      mode: 'mock' as const,
      hostPort: hostController.port,
      importPort,
      memoryPort,
      workspacePort,
      modelConnectionsPort,
    }),
    [hostController, importPort, memoryPort, workspacePort, modelConnectionsPort],
  )

  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [viewMode])

  return (
    <SurfacesProvider surfaces={surfaces}>
      <div
        className={viewMode === 'workspace' ? 'ex-gallery-root ex-gallery-root--workspace' : 'ex-gallery-root'}
      >
        <header className="ex-gallery-bar">
          <div className="ex-gallery-bar__group">
            <span className="ex-ui-label">Exodus 预览画廊</span>
            <ProvenanceRibbon dataSource="mock_unwired" />
          </div>
          <div className="ex-gallery-bar__group">
            <div className="ex-segmented ex-gallery-bar__switch" role="tablist" aria-label="预览模式切换">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'workspace'}
                className="ex-segmented__item"
                data-preview-tab="workspace"
                onClick={() => setViewMode('workspace')}
              >
                三栏工作区
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'gallery'}
                className="ex-segmented__item"
                data-preview-tab="gallery"
                onClick={() => setViewMode('gallery')}
              >
                视觉状态陈列
              </button>
            </div>
            {viewMode === 'workspace' && (
              <button
                type="button"
                className="ex-btn ex-btn--secondary ex-gallery-bar__action"
                data-action="simulate-reorder"
                onClick={() => {
                  hostController.bumpBotToTop('bot-coral', `最新回复 #${bumpVersion + 1}`)
                  setBumpVersion(v => v + 1)
                }}
              >
                模拟后台新消息重排
              </button>
            )}
          </div>
        </header>

        {viewMode === 'workspace' ? (
          <div className="ex-gallery-workspace-stage">
            <AppShell
              contained
              suppressHeaderProvenance
              refreshEpoch={bumpVersion}
              initialExtra={{
                messagesByBot: enrichedMessagesByBot,
                botActivity: MOCK_BOT_ACTIVITY,
                batchCards: MOCK_BATCH_CARDS,
                mockImageDataUrl: SAMPLE_PHOTO_DATA_URL,
              }}
            />
          </div>
        ) : (
          <div className="ex-gallery" data-state-gallery="true">
            <section className="ex-gallery__section">
              <div className="ex-gallery__section-head">
                <div>
                  <span className="ex-gallery__eyebrow">01 / IDENTITY ORB SPECIMEN</span>
                  <h2 className="ex-page-title">身份光球矩阵（10 色相 × 7 状态 × 6 尺寸）</h2>
                </div>
                <ProvenanceRibbon dataSource="mock_unwired" />
              </div>

              <div className="ex-gallery__plate">
                <div className="ex-gallery__plate-label ex-meta-text">10 组精选色相（避开品牌绿）</div>
                <div className="ex-gallery__row">
                  {CURATED_ORB_HUES.map((hue, idx) => (
                    <div key={hue.key} className="ex-gallery__specimen">
                      <BotOrb
                        botId={`hue-${idx}`}
                        name={hue.label}
                        avatarSpec={{ kind: 'hue', hueIndex: idx }}
                        size={40}
                      />
                      <span className="ex-ui-text">{hue.label}</span>
                      <span className="ex-mono ex-meta-text">{hue.primary}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="ex-gallery__plate">
                <div className="ex-gallery__plate-label ex-meta-text">7 种语义天气状态与特殊节点</div>
                <div className="ex-gallery__row">
                  {ORB_STATES.map((st, idx) => (
                    <div key={st.label} className="ex-gallery__specimen">
                      <BotOrb
                        botId={`state-${idx}`}
                        name={st.label}
                        avatarSpec={{ kind: 'hue', hueIndex: idx % 10 }}
                        lifecycle={st.lifecycle}
                        readiness={st.readiness}
                        activity={st.activity}
                        attention={st.attention}
                        size={40}
                      />
                      <span className="ex-meta-text">{st.label}</span>
                    </div>
                  ))}
                  <div className="ex-gallery__specimen">
                    <BotOrb
                      botId="photo-sample"
                      name="照片头像"
                      avatarSpec={{ kind: 'photo', resourceRef: SAMPLE_PHOTO_DATA_URL, crop: { x: 0, y: 0, scale: 1.05 } }}
                      activity="running"
                      size={40}
                    />
                    <span className="ex-meta-text">照片裁切</span>
                  </div>
                  <div className="ex-gallery__specimen">
                    <WorkerOrb callerAvatarSpec={{ kind: 'hue', hueIndex: 3 }} running size={28} />
                    <span className="ex-meta-text">Worker 虚线球</span>
                  </div>
                  <div className="ex-gallery__specimen">
                    <RoomOrbCluster
                      coordinator={MOCK_BOTS[0] ?? null}
                      members={MOCK_BOTS.slice(0, 5)}
                      size={28}
                      roomName="Garden Study"
                    />
                    <span className="ex-meta-text">Room 成员簇</span>
                  </div>
                </div>
              </div>

              <div className="ex-gallery__plate">
                <div className="ex-gallery__plate-label ex-meta-text">10 色相 × 7 状态完整对照矩阵（28px）</div>
                <div className="ex-gallery__matrix-scroll">
                  <div className="ex-gallery__matrix">
                    <div className="ex-gallery__matrix-corner" />
                    {CURATED_ORB_HUES.map(hue => (
                      <div key={hue.key} className="ex-gallery__matrix-col ex-meta-text">
                        {hue.label}
                      </div>
                    ))}
                    {ORB_STATES.map((st, rowIdx) => (
                      <div key={st.label} className="ex-gallery__matrix-row">
                        <div className="ex-gallery__matrix-label ex-meta-text">{st.label}</div>
                        {CURATED_ORB_HUES.map((hue, colIdx) => (
                          <div key={`${st.label}-${hue.key}`} className="ex-gallery__matrix-cell">
                            <BotOrb
                              botId={`matrix-${rowIdx}-${colIdx}`}
                              name={`${hue.label}-${st.label}`}
                              avatarSpec={{ kind: 'hue', hueIndex: colIdx }}
                              lifecycle={st.lifecycle}
                              readiness={st.readiness}
                              activity={st.activity}
                              attention={st.attention}
                              size={28}
                            />
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="ex-gallery__plate">
                <div className="ex-gallery__plate-label ex-meta-text">
                  6 档尺寸标尺（≤24px 纯净天色与柔云；≥28px 呈现微缩天象）
                </div>
                <div className="ex-gallery__row ex-gallery__row--baseline">
                  {ORB_SIZES.map(sz => (
                    <div key={sz} className="ex-gallery__specimen">
                      <BotOrb
                        botId={`size-${sz}`}
                        name={`${sz}px`}
                        avatarSpec={{ kind: 'hue', hueIndex: 0 }}
                        size={sz}
                      />
                      <span className="ex-mono ex-meta-text">{sz}px</span>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            <hr className="ex-ink-divider" />

            <section className="ex-gallery__section">
              <div>
                <span className="ex-gallery__eyebrow">02 / TYPOGRAPHY & WENKAI</span>
                <h2 className="ex-section-title">排版系统、霞鹜文楷与等宽数字</h2>
              </div>
              <div className="ex-gallery__type-grid">
                <div className="ex-gallery__plate">
                  <p className="ex-wenkai-greeting">山中何所有，岭上多白云。</p>
                  <blockquote className="ex-wenkai-quote">
                    「知者不惑，仁者不忧，勇者不惧。」—— 引用块采用 LXGW WenKai，保持安静的纸感留白。
                  </blockquote>
                </div>
                <div className="ex-gallery__plate ex-gallery__type-meta">
                  <div className="ex-gallery__type-pair">
                    <span className="ex-meta-text">主标识 / 模型</span>
                    <span className="ex-mono">botId: bot-moss · deepseek-chat</span>
                  </div>
                  <div className="ex-gallery__type-pair">
                    <span className="ex-meta-text">等宽统计数字</span>
                    <span className="ex-stat-number">12,840</span>
                  </div>
                </div>
              </div>
            </section>

            <hr className="ex-ink-divider" />

            <section className="ex-gallery__section">
              <div>
                <span className="ex-gallery__eyebrow">03 / ONBOARDING & AVATAR CRAFT</span>
                <h2 className="ex-section-title">头像编辑器、首次创建与批量创建结果卡</h2>
              </div>
              <AvatarPicker
                value={pickerAvatar}
                botName={pickerName}
                previewBotId="gallery-picker"
                showMoodPreview
                onChange={setPickerAvatar}
              />
              <FirstBotFlow
                hostPort={hostController.port}
                catalog={[]}
                createdBot={null}
                onCreated={() => {}}
                onStartChat={() => {}}
                onOpenModelSetup={() => setViewMode('workspace')}
                onOpenImport={() => setGalleryImportOpen(true)}
              />
              <CreationResultCard
                requestId="gallery-batch"
                bots={batchBots}
                failures={batchFailures}
                onOpenBot={() => setViewMode('workspace')}
                onRetryFailed={async () => {
                  const res = await hostController.port.request('batchCreate', {
                    requestId: 'gallery-batch',
                    items: batchFailures.map((f: { itemId: string; name?: string }) => ({ itemId: f.itemId, name: f.name ?? f.itemId })),
                    retry: true,
                  })
                  setBatchBots(res.bots)
                  setBatchFailures(res.failures)
                }}
              />
            </section>

            <hr className="ex-ink-divider" />

            <section className="ex-gallery__section">
              <div className="ex-gallery__section-head">
                <div>
                  <span className="ex-gallery__eyebrow">04 / EXTERNAL IMPORT & PROVENANCE</span>
                  <h2 className="ex-section-title">历史导入向导与批次状态（合法 0 记忆 / 状态不可得）</h2>
                </div>
                <button
                  type="button"
                  className="ex-btn ex-btn--primary"
                  onClick={() => setGalleryImportOpen(true)}
                >
                  打开导入向导
                </button>
              </div>
              <div className="ex-gallery__batch-grid">
                {MOCK_IMPORT_BATCHES.map(b => (
                  <div key={b.batchId} className="ex-gallery__plate">
                    <ImportBatchDetail
                      batch={b}
                      items={b.batchId === MOCK_IMPORT_BATCHES[0]?.batchId ? MOCK_BATCH_ITEMS : []}
                    />
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        <ImportWizardModal
          open={galleryImportOpen}
          importPort={importPort}
          primaryBot={MOCK_BOTS[0] ?? {
            botId: botId('bot-moss'),
            name: 'Moss',
            avatarSpec: { kind: 'hue', hueIndex: 3 },
            defaultProviderId: null,
            defaultModelId: null,
            defaultEffort: null,
            skillFilterPolicy: null,
            readinessState: 'model_unavailable',
            lifecycleState: 'active',
            version: 0,
            createdAt: 0,
            updatedAt: 0,
          }}
          restoreFocusTo={null}
          onClose={() => setGalleryImportOpen(false)}
        />
      </div>
    </SurfacesProvider>
  )
}

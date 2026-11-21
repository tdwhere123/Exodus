import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  parseSaveMemoryEngineConfigRequest,
  sourceRef,
  type MemoryEngineState,
  type MemoryEngineStatusView,
  type SaveMemoryEngineConfigRequest,
} from '@exodus/protocol'
import {
  readStoredAlayaEngineConfig,
  writeStoredAlayaEngineConfig,
  type StoredAlayaEngineConfig,
} from './alaya-engine-schema.ts'
import {
  botAlayaWorkspaceId,
  type AlayaAclKernel,
  type AlayaProcessBridge,
} from './alaya-ports.ts'
import {
  AlayaBridgeError,
  AlayaSubprocessBridge,
} from './alaya-process-client.ts'
import { probeAlayaBinary, readAlayaPackageVersions } from './alaya-process-runtime.ts'
import { detectAlayaBinaryPath, validateAlayaDataDir } from './alaya-runtime-paths.ts'
import type { ImportCaptureOutcome, ImportCapturePayload, ImportCaptureSink } from './import-batch-processor.ts'
import { renderRedactedExcerpt } from './import-redactor.ts'
import type { HostStore } from './store.ts'

const MAX_MESSAGES_PER_CAPTURE_ROUND = 64
const MAX_MESSAGE_CONTENT_BYTES = 16_384

export type AlayaEngineControllerOptions = {
  readonly defaultDataDir?: string
  readonly bridge?: AlayaSubprocessBridge
}

export function clampUtf8Bytes(text: string, maxBytes = MAX_MESSAGE_CONTENT_BYTES): { readonly content: string, readonly truncated: boolean } {
  const buf = Buffer.from(text, 'utf8')
  if (buf.byteLength <= maxBytes) return { content: text, truncated: false }
  let end = maxBytes
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1
  return { content: buf.subarray(0, end).toString('utf8'), truncated: true }
}

export class AlayaEngineController {
  readonly bridge: AlayaSubprocessBridge
  private readonly defaultDataDir: string
  private readonly hostDatabase: string | undefined
  private config: StoredAlayaEngineConfig
  private state: MemoryEngineState
  private detectedBinaryPath: string | null
  private daemonVersion: string | null = null
  private protocolVersion: string | null = null
  private message: string | null = null
  private operation: Promise<unknown> = Promise.resolve()
  private closed = false

  constructor(
    private readonly store: HostStore,
    options: AlayaEngineControllerOptions = {},
  ) {
    const rows = store.db.prepare('PRAGMA database_list').all() as { name: string, file: string }[]
    this.hostDatabase = rows.find(row => row.name === 'main')?.file || undefined
    this.defaultDataDir = validateAlayaDataDir(options.defaultDataDir ?? (this.hostDatabase
      ? join(dirname(this.hostDatabase), 'alaya') : join(tmpdir(), `exodus-alaya-${randomUUID()}`)), this.hostDatabase)
    this.config = readStoredAlayaEngineConfig(store)
    this.detectedBinaryPath = detectAlayaBinaryPath(this.config.binaryPath)
    const activeBinary = this.detectedBinaryPath
    if (activeBinary !== null) {
      const versions = readAlayaPackageVersions(activeBinary)
      this.daemonVersion = versions.daemonVersion
      this.protocolVersion = versions.protocolVersion
    }
    this.state = this.config.enabled ? 'degraded' : 'not_configured'
    this.bridge = options.bridge ?? new AlayaSubprocessBridge({
      enabled: false,
      binaryPath: activeBinary,
      dataDir: this.defaultDataDir,
    })
  }

  isEnabled(): boolean {
    return this.config.enabled
  }

  getState(): MemoryEngineState {
    return this.state
  }

  getDataDir(): string {
    return this.config.dataDir ?? this.defaultDataDir
  }

  private validatedDataDir(): string {
    const current = this.getDataDir()
    if (validateAlayaDataDir(current, this.hostDatabase) !== current) throw new Error('Alaya data directory changed after configuration')
    return current
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Alaya engine is closed'))
    const next = this.operation.then(work, work)
    this.operation = next
    return next
  }

  initialize(): Promise<void> {
    return this.serialize(async () => {
      if (this.config.enabled) await this.refreshProbe(this.detectedBinaryPath, true)
    })
  }

  getEngineStatus(): Promise<MemoryEngineStatusView> {
    return this.serialize(async () => this.buildStatusView())
  }

  detectEngine(): Promise<MemoryEngineStatusView> {
    return this.serialize(() => this.detect())
  }

  private async detect(): Promise<MemoryEngineStatusView> {
    this.detectedBinaryPath = detectAlayaBinaryPath(this.config.binaryPath)
    await this.refreshProbe(this.detectedBinaryPath, this.config.enabled)
    return this.buildStatusView()
  }

  saveEngineConfig(rawRequest: SaveMemoryEngineConfigRequest): Promise<MemoryEngineStatusView> {
    return this.serialize(() => this.save(rawRequest))
  }

  private async save(rawRequest: SaveMemoryEngineConfigRequest): Promise<MemoryEngineStatusView> {
    const request = parseSaveMemoryEngineConfigRequest(rawRequest)
    const nextDataDir = validateAlayaDataDir(request.dataDir ?? this.getDataDir(), this.hostDatabase)
    const detected = detectAlayaBinaryPath(request.binaryPath)
    if (request.binaryPath != null && detected === null) throw new Error('Alaya 路径必须指向宿主认可的已安装入口')
    if (this.config.dataDir !== null && this.config.dataDir !== nextDataDir && this.hasCapturedData()) {
      throw new Error('Alaya 数据目录已有捕获记录，不能通过设置切换目录')
    }
    this.detectedBinaryPath = detected
    const resolvedBinary = detected
    const now = Date.now()

    await this.bridge.reconfigure({ enabled: false, binaryPath: resolvedBinary, dataDir: nextDataDir })
    this.config = this.store.transact(() => {
      const saved = writeStoredAlayaEngineConfig(this.store, {
        enabled: request.enabled,
        binaryPath: request.enabled || request.binaryPath != null ? resolvedBinary : null,
        dataDir: nextDataDir,
        updatedAt: now,
      })
      this.store.appendEvent('memory/engine-updated', {
        enabled: saved.enabled,
        binaryPath: saved.binaryPath,
        dataDir: saved.dataDir,
        updatedAt: saved.updatedAt,
      })
      return saved
    })

    if (!this.config.enabled) {
      this.state = 'not_configured'
      this.message = null
      return this.buildStatusView()
    }

    await this.refreshProbe(this.config.binaryPath ?? resolvedBinary, true)
    return this.buildStatusView()
  }

  private hasCapturedData(): boolean {
    return this.store.db.prepare(`SELECT 1 FROM alaya_sources UNION ALL SELECT 1 FROM alaya_private_purges
      UNION ALL SELECT 1 FROM alaya_capture_intents LIMIT 1`).get() !== undefined
  }

  private async refreshProbe(binaryPath: string | null, activateBridge: boolean): Promise<void> {
    let dataDir: string
    try { dataDir = this.validatedDataDir() }
    catch {
      this.state = activateBridge ? 'degraded' : 'not_configured'
      this.message = 'Alaya data directory is invalid'
      await this.bridge.reconfigure({ enabled: false, binaryPath: null, dataDir: this.defaultDataDir })
      return
    }
    if (binaryPath === null) {
      this.daemonVersion = null
      this.protocolVersion = null
      this.message = activateBridge ? 'Alaya binary not found' : null
      if (activateBridge) {
        this.state = 'degraded'
        await this.bridge.reconfigure({ enabled: false, binaryPath: null, dataDir })
      }
      return
    }
    const probe = await probeAlayaBinary(binaryPath, dataDir)
    this.daemonVersion = probe.daemonVersion
    this.protocolVersion = probe.protocolVersion
    if (!activateBridge) {
      this.state = 'not_configured'
      this.message = probe.ok ? null : probe.reason
      return
    }
    if (probe.ok) {
      await this.bridge.reconfigure({ enabled: true, binaryPath: probe.binaryPath, dataDir })
      this.state = 'connected'
      this.message = null
    } else {
      this.state = 'degraded'
      this.message = probe.reason
      await this.bridge.reconfigure({ enabled: false, binaryPath: probe.binaryPath, dataDir })
    }
  }

  private buildStatusView(): MemoryEngineStatusView {
    return {
      enabled: this.config.enabled,
      state: this.state,
      binaryPath: this.config.binaryPath,
      detectedBinaryPath: this.detectedBinaryPath,
      dataDir: this.getDataDir(),
      daemonVersion: this.daemonVersion,
      protocolVersion: this.protocolVersion,
      message: this.message,
      updatedAt: this.config.updatedAt,
    }
  }

  purgeBotPrivateWorkspace(botId: string): Promise<{ readonly purged: boolean, readonly detail: string }> {
    return this.serialize(() => this.bridge.purgeBotPrivateWorkspace(botId, this.validatedDataDir()))
  }

  async dispose(): Promise<void> {
    this.closed = true
    await this.operation.catch(() => undefined)
    await this.bridge.dispose()
  }
}

export function createAlayaImportCaptureSink(
  bridge: AlayaProcessBridge,
  acl?: AlayaAclKernel,
  isAuthorized?: (payload: ImportCapturePayload) => boolean,
): ImportCaptureSink {
  return {
    async capture(payload: ImportCapturePayload): Promise<ImportCaptureOutcome> {
      if (!bridge.isEnabled()) {
        return { kind: 'status_unavailable', reason: 'alaya_not_configured' }
      }
      if (payload.occurrences.length === 0) {
        return { kind: 'completed', formedMemoryCount: 0 }
      }
      const workspaceId = botAlayaWorkspaceId(payload.authorizedBotId)
      try {
        for (let offset = 0; offset < payload.occurrences.length; offset += MAX_MESSAGES_PER_CAPTURE_ROUND) {
          if (isAuthorized?.(payload) === false) return { kind: 'failed', reason: 'import_authorization_changed' }
          const chunk = payload.occurrences.slice(offset, offset + MAX_MESSAGES_PER_CAPTURE_ROUND)
          const messages = chunk.map(occ => {
            const rendered = renderRedactedExcerpt(occ.spans)
            const clamped = clampUtf8Bytes(rendered, MAX_MESSAGE_CONTENT_BYTES)
            return {
              messageId: occ.messageId,
              position: occ.lineNumber,
              role: occ.role,
              content: clamped.content,
              completeness: (clamped.truncated ? 'excerpt' : 'complete') as 'complete' | 'excerpt',
              fidelity: 'normalized' as const,
            }
          })
          const captured = await bridge.captureRound({
            workspaceId,
            container: { scope: 'exodus_import', id: payload.sessionKey },
            messages,
            closesTail: true,
          })
          if (captured.messageSources.length !== messages.length) {
            return { kind: 'unknown_pending_reconcile', reason: 'alaya_capture_receipt_incomplete' }
          }
          if (acl !== undefined) {
            for (const src of captured.messageSources) {
              const occ = chunk.find(item => item.messageId === src.messageId)
              const rendered = occ ? renderRedactedExcerpt(occ.spans) : ''
              acl.admitSource({
                sourceRef: sourceRef(`${payload.sourceRef}#${src.occurrenceId}`),
                sourceVersion: 1,
                contentDigest: src.contentDigest || createHash('sha256').update(rendered).digest('hex'),
                channel: 'import',
                containerId: payload.sessionKey,
                messageId: src.messageId,
                author: { kind: 'user' },
                audienceScope: 'user_imported',
                ownerBotId: payload.authorizedBotId,
                roomId: null,
                observerBotIds: [payload.authorizedBotId],
                alayaWorkspaceId: workspaceId,
                alayaSourceId: src.sourceId,
                alayaRootId: src.rootId,
                occurrenceId: src.occurrenceId,
                excerptText: rendered.slice(0, 280),
              })
            }
          }
        }
        return { kind: 'submitted', reason: 'alaya_source_admitted' }
      } catch (error) {
        if (error instanceof AlayaBridgeError) {
          if (error.kind === 'not_configured') {
            return { kind: 'status_unavailable', reason: 'alaya_not_configured' }
          }
          if (error.kind === 'transport_error') {
            return { kind: 'unknown_pending_reconcile', reason: error.message }
          }
          return { kind: 'failed', reason: error.message }
        }
        return {
          kind: 'failed',
          reason: error instanceof Error && error.message.trim() ? error.message : 'alaya_capture_error',
        }
      }
    },
  }
}

import { createHash } from 'node:crypto'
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
  ensureAlayaEngineTable,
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
  detectAlayaBinaryPath,
  probeAlayaBinary,
  readAlayaPackageVersions,
  type AlayaProbeResult,
} from './alaya-process-client.ts'
import type { ImportCaptureOutcome, ImportCapturePayload, ImportCaptureSink } from './import-batch-processor.ts'
import { renderRedactedExcerpt } from './import-redactor.ts'
import type { HostStore } from './store.ts'

const MAX_MESSAGES_PER_CAPTURE_ROUND = 64
const MAX_MESSAGE_CONTENT_BYTES = 16_384

export type AlayaEngineControllerOptions = {
  readonly defaultDataDir?: string
  readonly bridge?: AlayaSubprocessBridge
}

function defaultAlayaDataDir(store: HostStore, explicit?: string): string {
  if (explicit && explicit.trim().length > 0) return explicit.trim()
  try {
    const rows = store.db.prepare('PRAGMA database_list').all() as { name?: string, file?: string }[]
    const main = rows.find(row => row.name === 'main')
    if (main?.file && main.file.trim().length > 0) {
      return join(dirname(main.file), 'alaya')
    }
  } catch { /* fallback to tmpdir */ }
  return join(tmpdir(), 'exodus-alaya')
}

function clampUtf8Bytes(text: string, maxBytes: number): { readonly content: string, readonly truncated: boolean } {
  const buf = Buffer.from(text, 'utf8')
  if (buf.byteLength <= maxBytes) return { content: text, truncated: false }
  let end = maxBytes
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1
  return { content: buf.subarray(0, end).toString('utf8'), truncated: true }
}

export class AlayaEngineController {
  readonly bridge: AlayaSubprocessBridge
  private readonly defaultDataDir: string
  private config: StoredAlayaEngineConfig
  private state: MemoryEngineState
  private detectedBinaryPath: string | null
  private daemonVersion: string | null = null
  private protocolVersion: string | null = null
  private message: string | null = null
  private lastProbe: AlayaProbeResult | null = null

  constructor(
    private readonly store: HostStore,
    options: AlayaEngineControllerOptions = {},
  ) {
    ensureAlayaEngineTable(store)
    this.defaultDataDir = defaultAlayaDataDir(store, options.defaultDataDir)
    this.config = readStoredAlayaEngineConfig(store)
    this.detectedBinaryPath = detectAlayaBinaryPath(this.config.binaryPath)
    const activeBinary = this.config.binaryPath ?? this.detectedBinaryPath
    if (activeBinary !== null) {
      const versions = readAlayaPackageVersions(activeBinary)
      this.daemonVersion = versions.daemonVersion
      this.protocolVersion = versions.protocolVersion
    }
    this.state = this.config.enabled ? 'degraded' : 'not_configured'
    this.bridge = options.bridge ?? new AlayaSubprocessBridge({
      enabled: false,
      binaryPath: activeBinary,
      dataDir: this.config.dataDir ?? this.defaultDataDir,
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

  async initialize(): Promise<void> {
    if (!this.config.enabled) return
    await this.refreshProbe(this.config.binaryPath ?? this.detectedBinaryPath, true)
  }

  async getEngineStatus(): Promise<MemoryEngineStatusView> {
    if (this.config.enabled && this.lastProbe === null) {
      await this.refreshProbe(this.config.binaryPath ?? this.detectedBinaryPath, true)
    } else if (this.detectedBinaryPath === null) {
      this.detectedBinaryPath = detectAlayaBinaryPath(this.config.binaryPath)
    }
    return this.buildStatusView()
  }

  async detectEngine(): Promise<MemoryEngineStatusView> {
    this.detectedBinaryPath = detectAlayaBinaryPath(this.config.binaryPath)
    const targetBinary = this.config.binaryPath ?? this.detectedBinaryPath
    if (targetBinary !== null) {
      await this.refreshProbe(targetBinary, this.config.enabled)
    } else if (this.config.enabled) {
      this.state = 'degraded'
      this.message = 'Alaya binary not found'
      await this.bridge.reconfigure({ enabled: false, binaryPath: null, dataDir: this.getDataDir() })
    } else {
      this.message = null
    }
    return this.buildStatusView()
  }

  async saveEngineConfig(rawRequest: SaveMemoryEngineConfigRequest): Promise<MemoryEngineStatusView> {
    const request = parseSaveMemoryEngineConfigRequest(rawRequest)
    const nextDataDir = request.dataDir ?? this.config.dataDir ?? this.defaultDataDir
    const detected = detectAlayaBinaryPath(request.binaryPath)
    this.detectedBinaryPath = detected
    const resolvedBinary = request.binaryPath ?? detected
    const now = Date.now()

    this.config = this.store.transact(() => {
      const saved = writeStoredAlayaEngineConfig(this.store, {
        enabled: request.enabled,
        binaryPath: request.binaryPath ?? (request.enabled ? resolvedBinary : null),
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
      this.lastProbe = null
      await this.bridge.reconfigure({ enabled: false, binaryPath: resolvedBinary, dataDir: nextDataDir })
      return this.buildStatusView()
    }

    await this.refreshProbe(this.config.binaryPath ?? resolvedBinary, true)
    return this.buildStatusView()
  }

  private async refreshProbe(binaryPath: string | null, activateBridge: boolean): Promise<void> {
    const dataDir = this.getDataDir()
    if (binaryPath === null) {
      this.lastProbe = null
      this.daemonVersion = null
      this.protocolVersion = null
      if (activateBridge) {
        this.state = 'degraded'
        this.message = 'Alaya binary not found'
        await this.bridge.reconfigure({ enabled: false, binaryPath: null, dataDir })
      }
      return
    }
    const probe = await probeAlayaBinary(binaryPath, dataDir)
    this.lastProbe = probe
    this.daemonVersion = probe.daemonVersion
    this.protocolVersion = probe.protocolVersion
    if (!activateBridge) {
      this.state = 'not_configured'
      this.message = probe.ok ? null : probe.reason
      return
    }
    if (probe.ok) {
      this.state = 'connected'
      this.message = null
      await this.bridge.reconfigure({ enabled: true, binaryPath: probe.binaryPath, dataDir })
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

  dispose(): Promise<void> {
    return this.bridge.dispose()
  }
}

export function createAlayaImportCaptureSink(
  bridge: AlayaProcessBridge,
  acl?: AlayaAclKernel,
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
          const chunk = payload.occurrences.slice(offset, offset + MAX_MESSAGES_PER_CAPTURE_ROUND)
          const isFinal = offset + chunk.length >= payload.occurrences.length
          const messages = chunk.map((occ, idx) => {
            const rendered = renderRedactedExcerpt(occ.spans)
            const clamped = clampUtf8Bytes(rendered, MAX_MESSAGE_CONTENT_BYTES)
            return {
              messageId: occ.messageId,
              position: offset + idx,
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
            closesTail: isFinal,
          })
          if (acl !== undefined) {
            for (const src of captured.messageSources) {
              const occ = chunk.find(item => item.messageId === src.occurrenceId)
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

import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { botId, roomId, sourceRef } from '@exodus/protocol'
import { createAlayaAclKernel } from './alaya-acl-kernel.ts'
import { mountAlayaDshTools } from './alaya-dsh-tools.ts'
import { AlayaEngineController, clampUtf8Bytes, createAlayaImportCaptureSink } from './alaya-engine-controller.ts'
import { botAlayaWorkspaceId, roomAlayaWorkspaceId, type AlayaSourceAdmissionRecord } from './alaya-ports.ts'
import { AlayaBridgeError } from './alaya-process-runtime.ts'
import { activeAlayaRoom, activeAlayaRoomMember, botLifecycle, canonicalRoomSourceRef } from './alaya-source-access.ts'
import { bindingBySession } from './bindings.ts'
import { readLedgerByKey, readToolGrant } from './import-source-access.ts'
import { mountMemoryRemote } from './memory-remote.ts'
import { extractMessage, nativeEvents } from './native-events.ts'
import { containPath } from './path.ts'
import type { HostStore } from './store.ts'

type CapturedMessage = Omit<AlayaSourceAdmissionRecord, 'contentDigest' | 'excerptText' | 'alayaSourceId' | 'alayaRootId' | 'occurrenceId'> & {
  readonly text: string
  readonly position: number
  readonly interrupted?: boolean
}

type CaptureIntent = {
  channel: 'main' | 'fork' | 'room'
  container_id: string
  message_id: string
  source_version: number
}

export function mountHostMemoryRuntime(ctx: Context, store: HostStore) {
  const engine = new AlayaEngineController(store)
  const acl = createAlayaAclKernel(store, { purgePrivate: id => engine.purgeBotPrivateWorkspace(id) })
  const engineReady = engine.initialize()
  const remote = mountMemoryRemote(ctx, { store, controller: engine, acl, ready: engineReady })
  const untools = mountAlayaDshTools(ctx, { store, controller: engine, acl })
  const captureSink = createAlayaImportCaptureSink(engine.bridge, acl, payload => {
    const grant = readToolGrant(store, payload.tool)
    if (grant?.authorization !== 'granted' || grant.root_path === null
      || botLifecycle(store, payload.authorizedBotId) !== 'active'
      || readLedgerByKey(store, payload.sessionKey)?.withdrawnAt != null) return false
    try { return containPath(grant.root_path, payload.sourcePath) === payload.sourcePath }
    catch { return false }
  })
  const captures = new Map<string, Promise<void>>()
  const enabled = () => engine.isEnabled() && engine.bridge.isEnabled()

  function schedule(container: string, read: () => CapturedMessage | undefined, flush = false): void {
    if (!enabled()) return
    const capture = (captures.get(container) ?? Promise.resolve()).then(async () => {
      if (flush) await ctx.sessionPersistence.flush()
      const message = read()
      if (message === undefined || !enabled()) return
      const { text, position, interrupted, ...admission } = message
      const { content, truncated } = clampUtf8Bytes(text)
      const key = [admission.channel, admission.containerId, admission.messageId, admission.sourceVersion] as const
      store.db.prepare('INSERT OR IGNORE INTO alaya_capture_intents VALUES (?, ?, ?, ?, ?)').run(...key, admission.ownerBotId)
      const isRoom = admission.channel === 'room'
      const output = await engine.bridge.captureRound({
        workspaceId: admission.alayaWorkspaceId,
        // A Room shell gets its seq before streaming completes, so settled
        // messages may arrive out of order at Alaya's append-only container.
        container: { scope: `exodus_${admission.channel}`, id: isRoom ? admission.messageId : admission.containerId },
        messages: [{
          messageId: admission.messageId, position: isRoom ? 0 : position, content,
          role: admission.author.kind === 'user' ? 'user' : 'assistant',
          completeness: truncated || interrupted === true ? 'excerpt' : 'complete', fidelity: 'normalized',
        }],
        closesTail: true,
      })
      const receipt = output.messageSources.find(source => source.messageId === admission.messageId)
      if (receipt === undefined) throw new Error('Alaya capture receipt has no retained source')
      // Re-read lifecycle and the committed source after the subprocess call.
      const current = read()
      if (current === undefined) return
      acl.admitSource({
        ...admission, observerBotIds: current.observerBotIds, contentDigest: receipt.contentDigest, excerptText: content.slice(0, 280),
        alayaSourceId: receipt.sourceId, alayaRootId: receipt.rootId, occurrenceId: receipt.occurrenceId,
      })
      store.db.prepare(`DELETE FROM alaya_capture_intents
        WHERE channel = ? AND container_id = ? AND message_id = ? AND source_version = ?`).run(...key)
    }).catch(error => ctx.logger.warn('Alaya capture did not settle for %s (%s)', container,
      error instanceof AlayaBridgeError ? error.errorCode ?? error.kind : 'capture_unconfirmed')).finally(() => {
      if (captures.get(container) === capture) captures.delete(container)
    })
    captures.set(container, capture)
  }

  const unnative = ctx.on('session/event', (session, event) => {
    if (!enabled() || event.seq < session.inheritedEventCount) return
    if (readNativeMessage(store, session.id, event) === undefined) return
    schedule(session.id, () => readNativeMessage(store, session.id, event), true)
  })

  const unroom = store.onEvent(event => {
    if (event.type !== 'room/message_updated' || (event.payload.finalityState !== 'committed_complete'
      && event.payload.finalityState !== 'committed_interrupted')) return
    const { roomId: room, roomMessageId, contentVersion } = event.payload
    if (typeof room !== 'string' || typeof roomMessageId !== 'string' || typeof contentVersion !== 'number') return
    schedule(room, () => readCommittedRoomMessage(store, room, roomMessageId, contentVersion))
  })

  return {
    engine, acl, captureSink,
    ready: Promise.all([Promise.resolve(remote), engineReady]),
    async recoverCaptures() {
      if (!enabled()) return
      const intents = store.db.prepare(`SELECT channel, container_id, message_id, source_version FROM alaya_capture_intents
        ORDER BY container_id, source_version`).all() as CaptureIntent[]
      for (const intent of intents) {
        if (intent.channel === 'room') {
          schedule(intent.container_id, () => readCommittedRoomMessage(store, intent.container_id, intent.message_id, intent.source_version))
        } else {
          try {
            const event = (await nativeEvents(ctx, intent.container_id)).find(value => value.seq === intent.source_version)
            if (event !== undefined) schedule(intent.container_id, () => readNativeMessage(store, intent.container_id, event))
          } catch { ctx.logger.warn('Alaya capture source could not be recovered for %s', intent.container_id) }
        }
      }
    },
    async dispose() {
      unnative()
      unroom()
      untools()
      await remote.dispose()
      await Promise.all(captures.values())
      await engine.dispose()
    },
  }
}

function readNativeMessage(store: HostStore, sessionId: string, event: SessionEvent): CapturedMessage | undefined {
  const message = extractMessage(event)
  if (message === undefined || !message.text.trim()) return
  const binding = bindingBySession(store, sessionId)
  if (binding?.kind !== 'bot_main' && binding?.kind !== 'bot_fork') return
  if (binding.botId === null || botLifecycle(store, binding.botId) !== 'active') return
  const bot = botId(binding.botId)
  return {
    sourceRef: sourceRef(`session:${sessionId}:msg:${message.messageId}`), sourceVersion: event.seq,
    channel: binding.kind === 'bot_main' ? 'main' : 'fork', containerId: sessionId, messageId: message.messageId,
    author: message.role === 'user' ? { kind: 'user' } : { kind: 'bot', botId: bot },
    audienceScope: 'agent_private', ownerBotId: bot, roomId: null, observerBotIds: [bot],
    alayaWorkspaceId: botAlayaWorkspaceId(bot), text: message.text, position: event.seq,
  }
}

function readCommittedRoomMessage(store: HostStore, room: string, message: string, version: number): CapturedMessage | undefined {
  const row = store.db.prepare(`SELECT seq, body, author_kind, author_id, finality_state FROM room_messages
    WHERE room_message_id = ? AND room_id = ? AND content_version = ?
    AND finality_state IN ('committed_complete', 'committed_interrupted')`).get(message, room, version) as
    { seq: number, body: string, author_kind: string, author_id: string, finality_state: string } | undefined
  if (row === undefined || !row.body.trim() || !activeAlayaRoom(store, room)) return
  if (row.author_kind !== 'user' && (row.author_kind !== 'bot' || !activeAlayaRoomMember(store, room, row.author_id))) return
  const recipients = store.db.prepare('SELECT recipient_bot_id FROM room_deliveries WHERE room_message_id = ?')
    .all(message) as { recipient_bot_id: string }[]
  return {
    sourceRef: sourceRef(canonicalRoomSourceRef(room, message)), sourceVersion: version,
    channel: 'room', containerId: room, messageId: message,
    author: row.author_kind === 'user' ? { kind: 'user' } : { kind: 'bot', botId: botId(row.author_id) },
    audienceScope: 'room_shared', ownerBotId: null, roomId: roomId(room),
    observerBotIds: recipients.map(recipient => botId(recipient.recipient_bot_id)),
    alayaWorkspaceId: roomAlayaWorkspaceId(room), text: row.body, position: row.seq,
    interrupted: row.finality_state === 'committed_interrupted',
  }
}

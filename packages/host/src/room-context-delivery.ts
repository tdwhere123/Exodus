import { randomUUID } from 'node:crypto'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { bindingId, botId, contextSnapshotId, nativeRequestId, requestId, roomId, type ContextAuthorizationPort } from '@exodus/protocol'
import type { SessionBinding } from '@exodus/protocol'
import { denied } from './errors.ts'
import type { PreparedRoomContext } from './room-context-sync.ts'
import type { HostStore } from './store.ts'

export type RoomRequestContext = PreparedRoomContext & {
  readonly binding: SessionBinding
  readonly requestId: string
  readonly turn: number
  readonly step: number
  readonly roomVersion: number
  readonly port: ContextAuthorizationPort | undefined
}

/** Pinned DSH supplies the assembled RequestMessage list at the LLM waterfall. */
export function captureRoomProviderDelivery(
  store: HostStore, pending: RoomRequestContext, options: GenerateOptions, next: () => AsyncIterable<StreamChunk>,
): AsyncIterable<StreamChunk> {
  const { binding, port } = pending
  const record = port?.recordDeliveryEvidence
  if (port === undefined || record === undefined || options.sessionId !== binding.dshSessionId) return next()
  if (port.isCurrent?.(pending.authorityVersion) === false) throw denied('Room grants changed before Provider dispatch')
  const matching = hasAssembledRoomFragment(options, pending.renderedText)
  const outbox = store.db.prepare('SELECT native_request_id FROM outbox WHERE dsh_session_id = ? AND request_id = ?')
    .get(binding.dshSessionId, pending.requestId) as { native_request_id: string } | undefined
  return outbox === undefined ? next() : observe(outbox.native_request_id, record)

  async function* observe(nativeReqId: string, persist: NonNullable<ContextAuthorizationPort['recordDeliveryEvidence']>) {
    const authority = port!
    let version = pending.authorityVersion
    if (authority.isCurrent?.(version) === false) throw denied('Room grants changed before Provider dispatch')
    options.signal?.throwIfAborted()
    for await (const chunk of next()) {
      if (chunk.type === 'finish' && chunk.reason.kind !== 'error' && chunk.reason.kind !== 'aborted') {
        persist({
          contextSnapshotId: contextSnapshotId(randomUUID()), roomId: roomId(binding.roomId!), botId: botId(binding.botId!),
          bindingId: bindingId(binding.bindingId), dshSessionId: binding.dshSessionId,
          requestId: requestId(pending.requestId), nativeRequestId: nativeRequestId(nativeReqId),
          nativeTurn: pending.turn, nativeStep: pending.step, committedAt: Date.now(),
          fragments: matching ? pending.fragments : pending.fragments.map(fragment => ({
            ...fragment, trimOutcome: 'unmappable', deliveredRange: null, deliveredText: null,
          })),
        })
      }
      // Evidence describes a request already sent. Its response still needs live authority before publication.
      while (authority.isCurrent?.(version) === false) {
        const decision = await authority.authorize({
          principalBotId: botId(binding.botId!), roomId: roomId(binding.roomId!),
          bindingId: bindingId(binding.bindingId), dshSessionId: binding.dshSessionId,
          requestId: requestId(pending.requestId), turn: pending.turn, step: pending.step,
          audienceBotIds: [], candidates: [], historyDependencies: pending.dependencies,
        })
        options.signal?.throwIfAborted()
        if (decision.kind !== 'authorized') throw denied(decision.reason, { kind: decision.kind })
        version = decision.authorityVersion
      }
      yield chunk
    }
  }
}

function hasAssembledRoomFragment(options: GenerateOptions, expected: string): boolean {
  if (expected.length === 0) return true
  const message = options.messages.findLast(item => (item.source as { kind: string } | undefined)?.kind === 'runtime-context')
  if (message === undefined) return false
  // The pinned loop stamps this source via its TypeScript module augmentation.
  const source = message.source as { form?: string; sections?: readonly { name: string; text: string }[] } | undefined
  if (source?.form !== 'snapshot') return false
  const section = source.sections?.find(item => item.name === 'exodus:request-context')
  return section?.text.endsWith(expected) === true
    && message.content.some(block => block.type === 'text' && block.text.includes(expected))
}

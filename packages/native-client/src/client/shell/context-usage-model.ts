import type {
  BindingContextUsage, BotId, ContextDeliveryView, ConversationViewRef, ExodusHostPort, RoomId, RoomRecipientUsageValue,
} from '@exodus/protocol'

export type ContextUsageTarget =
  | { readonly kind: 'binding', readonly bindingId: string, readonly botId: BotId, readonly viewKind: 'main' | 'fork' }
  | { readonly kind: 'room', readonly roomId: RoomId, readonly mentionedBotIds: readonly string[] }
  | { readonly kind: 'none' }

export type ContextUsageRecipient = {
  readonly botId: BotId
  readonly view: ConversationViewRef
  readonly actual: RoomRecipientUsageValue
  readonly estimate: BindingContextUsage['nextEstimate']
  readonly contextWindow: number | null
}

const NO_ESTIMATE = { kind: 'unknown', reason: 'estimate_not_exposed' } as const
const NO_RECIPIENTS: readonly ContextUsageRecipient[] = []

export function contextUsageRatio(actual: RoomRecipientUsageValue, window: number | null): number | null {
  return actual.kind === 'known' && window !== null && window > 0
    ? actual.pressureTokens / window : null
}

export function contextUsageLabel(ratio: number | null): string {
  return `上下文用量 · ${contextUsagePercent(ratio)}`
}

export function contextUsagePercent(ratio: number | null): string {
  if (ratio === null) return '暂无记录'
  return `${ratio < 0.01 ? '<1' : Math.round(ratio * 100)}%`
}

export function contextDeliveryStatus(delivery: ContextDeliveryView): string {
  switch (delivery.status) {
    case 'no_request_yet': return '尚无已提交请求'
    case 'evidence_unavailable': return '证据不可核实'
    case 'delivered': return delivery.entries.length === 0 ? '此次请求无记忆注入记录' : '已交付片段'
  }
}

type DeliveryCoverage = Extract<ContextDeliveryView, { status: 'delivered' }>['entries'][number]['coverage']
export function contextCoverageLabel(coverage: DeliveryCoverage): string | null {
  return coverage.kind === 'partial' ? `部分片段 ${coverage.deliveredFragments}/${coverage.totalFragments ?? '未知'}` : null
}

export function contextRingSummary(target: ContextUsageTarget, recipients: readonly ContextUsageRecipient[]) {
  const count = target.kind === 'room' ? new Set(target.mentionedBotIds).size : 0
  const first = recipients[0]
  const ratio = count < 2 && recipients.length === 1 && first ? contextUsageRatio(first.actual, first.contextWindow) : null
  return { count, ratio, label: count > 1 ? `${count} 位收件人 · 分别查看` : contextUsageLabel(ratio) }
}

export function contextUsageTargetKey(target: ContextUsageTarget): string {
  if (target.kind === 'binding') return JSON.stringify([target.kind, target.bindingId, target.botId, target.viewKind])
  if (target.kind === 'room') return JSON.stringify([target.kind, target.roomId, ...new Set(target.mentionedBotIds)])
  return target.kind
}

export async function readContextUsage(port: ExodusHostPort, target: ContextUsageTarget): Promise<readonly ContextUsageRecipient[]> {
  if (target.kind === 'binding') {
    const result = await port.request('bindingContextUsage', { bindingId: target.bindingId })
    if (result.bindingId !== target.bindingId || result.botId !== target.botId || result.sessionKind !== target.viewKind) {
      throw new Error('binding usage target mismatch')
    }
    return [{
      botId: result.botId,
      view: { kind: result.sessionKind, botId: result.botId },
      actual: result.lastActual,
      estimate: result.nextEstimate,
      contextWindow: result.contextWindow,
    }]
  }
  if (target.kind === 'room') {
    const mentionedBotIds = [...new Set(target.mentionedBotIds)]
    const result = await port.request('roomContextUsage', { roomId: target.roomId, mentionedBotIds })
    const actualIds = new Set<string>(result.recipients.map(recipient => recipient.botId))
    if (result.roomId !== target.roomId || actualIds.size !== result.recipients.length || (mentionedBotIds.length === 0
      ? actualIds.size > 1 : actualIds.size !== mentionedBotIds.length || mentionedBotIds.some(id => !actualIds.has(id)))) {
      throw new Error('room usage target mismatch')
    }
    return result.recipients.map(({ botId, usage, contextWindow }) => ({
      botId,
      view: { kind: 'room_member', roomId: target.roomId, botId },
      actual: usage,
      estimate: NO_ESTIMATE,
      contextWindow,
    }))
  }
  return NO_RECIPIENTS
}

import { expect, it, vi } from 'vitest'
import {
  botId, hostPort, roomId, type BindingContextUsage,
} from '@exodus/protocol'
import { contextCoverageLabel, contextDeliveryStatus, contextRingSummary, readContextUsage } from '../src/client/shell/context-usage-model.ts'

const moss = botId('bot-moss'), linus = botId('bot-linus')
const garden = roomId('room-garden')
const known = {
  kind: 'known', pressureTokens: 18_420, inputTokens: 15_300, outputTokens: 620,
  totalTokens: null, cacheReadTokens: 3120, cacheWriteTokens: null,
} as const

it('draws a single target ratio only when actual usage and capacity are known', async () => {
  const target = { kind: 'binding', bindingId: 'bind-moss', botId: moss, viewKind: 'main' } as const
  let result: BindingContextUsage = {
    ...target, sessionKind: 'main', lastActual: known, contextWindow: 64_000,
    nextEstimate: { kind: 'unknown', reason: 'estimate_not_exposed' },
  }
  const port = hostPort('mock_unwired', async () => ({
    bindingId: result.bindingId, botId: result.botId, sessionKind: result.sessionKind,
    lastActual: result.lastActual, contextWindow: result.contextWindow, nextEstimate: result.nextEstimate,
  }))
  expect(contextRingSummary(target, await readContextUsage(port, target))).toMatchObject({ ratio: 18_420 / 64_000, label: '上下文用量 · 29%' })
  result = { ...result, contextWindow: null }
  expect(contextRingSummary(target, await readContextUsage(port, target))).toMatchObject({ ratio: null, label: '上下文用量 · 暂无记录' })
  result = { ...result, contextWindow: 64_000, lastActual: { kind: 'unknown', reason: 'no_requests_yet' } }
  expect(contextRingSummary(target, await readContextUsage(port, target))).toMatchObject({ ratio: null, label: '上下文用量 · 暂无记录' })
  result = { ...result, lastActual: { ...known, pressureTokens: 0 } }
  expect(contextRingSummary(target, await readContextUsage(port, target)).label).toBe('上下文用量 · <1%')
})

it('queries the Room Coordinator with no mentions and keeps explicit recipient percentages independent', async () => {
  const automatic = { kind: 'room', roomId: garden, mentionedBotIds: [] } as const
  const multiple = { ...automatic, mentionedBotIds: [moss, linus] }
  const a = { botId: moss, bindingId: 'room-a', dshSessionId: 'session-a', usage: known, contextWindow: 64_000 }
  const b = { ...a, botId: linus, bindingId: 'room-b', dshSessionId: 'session-b', usage: { ...known, pressureTokens: 27_500 } }
  const host = vi.fn()
    .mockResolvedValueOnce({ roomId: garden, recipients: [a] })
    .mockResolvedValueOnce({ roomId: garden, recipients: [a, b] })
  const port = hostPort('mock_unwired', host)
  const initial = await readContextUsage(port, automatic)
  expect(host).toHaveBeenNthCalledWith(1, 'roomContextUsage', { roomId: garden, mentionedBotIds: [] })
  expect(initial[0]?.view).toEqual({ kind: 'room_member', roomId: garden, botId: moss })
  const recipients = await readContextUsage(port, multiple)
  expect(host).toHaveBeenNthCalledWith(2, 'roomContextUsage', { roomId: garden, mentionedBotIds: [moss, linus] })
  expect(recipients.map(r => r.actual)).toMatchObject([{ pressureTokens: 18_420 }, { pressureTokens: 27_500 }])
  expect(contextRingSummary(multiple, recipients)).toEqual({ count: 2, ratio: null, label: '2 位收件人 · 分别查看' })
  expect(contextRingSummary(multiple, [])).toMatchObject({ count: 2, ratio: null })
})

it('labels partial fragment coverage and distinguishes missing evidence from a first request', () => {
  expect(contextCoverageLabel({ kind: 'partial', deliveredFragments: 1, totalFragments: 3 })).toBe('部分片段 1/3')
  expect(contextCoverageLabel({ kind: 'partial', deliveredFragments: 1, totalFragments: null })).toBe('部分片段 1/未知')
  expect(contextCoverageLabel({ kind: 'full' })).toBeNull()
  expect(contextDeliveryStatus({ status: 'evidence_unavailable', reason: 'snapshot_not_persisted' })).toBe('证据不可核实')
  expect(contextDeliveryStatus({ status: 'no_request_yet' })).toBe('尚无已提交请求')
})

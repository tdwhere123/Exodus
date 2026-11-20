import { expect, it } from 'vitest'
import type { SessionBinding, WorkAttempt, WorkItem } from '@exodus/protocol'
import { buildForkTargetView, projectWorkTrack } from '../src/client/shell/work-track-model.ts'

const item: WorkItem = {
  workItemId: 'work', ownerBotId: 'bot', originBindingId: 'main', originMessageId: null,
  parentWorkItemId: null, title: 'Inspect local files', goal: 'Check the docs', acceptanceCriteria: 'One result',
  status: 'running', audienceScope: { kind: 'bot_private', roomId: null, allowedBotIds: ['bot'] },
  activeAttemptId: 'done', cancelRequested: false, workPendingReview: false, retryBudgetUsed: 1,
  maxRetries: 3, nextAttemptAt: null, version: 1, createdAt: 0, updatedAt: 1,
}
const binding: SessionBinding = {
  bindingId: 'worker', kind: 'ephemeral_worker', botId: null, callerBotId: 'bot', roomId: null,
  workItemId: 'work', dshSessionId: 'worker-session', parentBindingId: 'main', cutPointRef: null,
  cwd: '/workspace/notes/archive', workspaceTarget: null, status: 'active', leaseVersion: 1, version: 1,
}
const failed: WorkAttempt = {
  attemptId: 'failed', workItemId: item.workItemId, attemptNo: 1, executorKind: 'ephemeral_worker',
  bindingId: binding.bindingId, dshSessionId: binding.dshSessionId, nativeRequestId: 'request-1',
  frozenConfig: {
    providerId: 'test', modelId: 'worker-model', effort: null, cwd: binding.cwd, bindingId: binding.bindingId,
    coordinatorRoleVersion: null, fileRefs: [],
  },
  leaseOwnerId: 'test-host', leaseEpoch: 1, retryCount: 0,
  usage: { kind: 'unknown', reason: 'fixture' }, deliverableRefs: [], resultSummary: null,
  error: { code: 'busy', message: 'Retryable provider failure', transient: true },
  status: 'failed', createdAt: 1, updatedAt: 2,
}
const completed: WorkAttempt = {
  ...failed, attemptId: 'done', attemptNo: 2, retryCount: 1, leaseEpoch: 2, error: null,
  status: 'completed', resultSummary: 'A verified deliverable', updatedAt: 3,
}

it('orders real attempts, preserves error and frozen configuration, and requires completed work for a result', () => {
  const projected = projectWorkTrack({ ...item, status: 'completed', activeAttemptId: null }, [completed, failed])
  expect(projected).toMatchObject({
    canCancel: false,
    frozenConfig: { cwd: '/workspace/notes/archive', modelId: 'worker-model' },
    steps: [
      { id: 'failed', kind: 'error', detail: 'Retryable provider failure' },
      { id: 'done', kind: 'result', detail: 'A verified deliverable' },
    ],
    resultSummary: 'A verified deliverable',
  })
  expect(projectWorkTrack(item, [completed, { ...failed, workItemId: 'different' }])).toMatchObject({
    canCancel: true, resultSummary: undefined, steps: [{ id: 'done' }],
  })
  expect(projectWorkTrack({ ...item, cancelRequested: true }, []).canCancel).toBe(false)
  expect(projectWorkTrack(item, []).steps).toEqual([])
})

it('labels a Fork by the Host cut turn and matches the frozen Attempt to its binding', () => {
  const fork = { ...binding, kind: 'bot_fork' as const, cutPointRef: '41:7', botId: item.ownerBotId, callerBotId: null }
  const attempt = { ...completed, executorKind: 'bot_fork' as const }
  expect(buildForkTargetView(fork, item, [failed, attempt], 'Main')).toMatchObject({
    sessionLabel: 'Fork · 第 7 轮', title: item.title, parentBindingId: binding.parentBindingId,
    frozenConfig: attempt.frozenConfig,
  })
  expect(buildForkTargetView({ ...fork, cutPointRef: null }, undefined, [], 'Main').sessionLabel).toBe('Fork · Main')
})

import { describe, expect, it } from 'vitest'
import {
  ACTION_REQUIRED_KINDS,
  ACTION_REQUIRED_STATUSES,
  ROUTINE_SOURCE_KINDS,
  ROUTINE_TRIGGER_STATUSES,
  WORK_ATTEMPT_STATUSES,
  WORK_ITEM_STATUSES,
  actionId,
  attemptId,
  canTransitionWorkAttempt,
  canTransitionWorkItem,
  isTerminalWorkAttemptStatus,
  isTerminalWorkItemStatus,
  parseActionRequiredItem,
  parseActionRequiredKind,
  parseActionRequiredStatus,
  parseRoutineRecord,
  parseRoutineSourceKind,
  parseRoutineTriggerResult,
  parseRoutineTriggerStatus,
  parseWorkAttempt,
  parseWorkAttemptStatus,
  parseWorkAudienceScope,
  parseWorkDeliverableRef,
  parseWorkExecutorKind,
  parseWorkItem,
  parseWorkItemStatus,
  parseWorkResultAnchor,
  routineId,
  workResultAnchorId,
} from '../src/index.ts'

const baseSnapshot = {
  providerId: 'exodus-fake',
  modelId: 'fake-model',
  effort: null,
  cwd: null,
  fileRefs: [],
  bindingId: 'bind-1',
  coordinatorRoleVersion: null,
}

const baseWorkItem = {
  workItemId: 'wi-1',
  parentWorkItemId: null,
  title: 'Background synthesis',
  goal: 'Compile project notes',
  acceptanceCriteria: 'Produces anchored summary',
  ownerBotId: 'bot-1',
  originBindingId: 'bind-1',
  originMessageId: 'msg-1',
  audienceScope: {
    kind: 'bot_private' as const,
    roomId: null,
    allowedBotIds: ['bot-1'],
  },
  activeAttemptId: 'att-1',
  status: 'running' as const,
  cancelRequested: false,
  workPendingReview: false,
  retryBudgetUsed: 1,
  maxRetries: 3,
  nextAttemptAt: null,
  version: 2,
  createdAt: 100,
  updatedAt: 200,
}

const baseAttempt = {
  attemptId: 'att-1',
  workItemId: 'wi-1',
  attemptNo: 1,
  executorKind: 'ephemeral_worker' as const,
  bindingId: 'bind-worker-1',
  dshSessionId: 'dsh-worker-1',
  nativeRequestId: 'nreq-1',
  frozenConfig: baseSnapshot,
  leaseOwnerId: 'host-1',
  leaseEpoch: 1,
  retryCount: 0,
  usage: { kind: 'unknown' as const, reason: 'provider omitted usage' },
  deliverableRefs: [
    { kind: 'file' as const, ref: '/workspace/out.md', label: 'Summary', digest: 'sha256:abc' },
  ],
  resultSummary: null,
  status: 'running' as const,
  error: null,
  createdAt: 100,
  updatedAt: 150,
}

describe('work protocol contracts', () => {
  it('validates branded work, action, and routine IDs', () => {
    expect(attemptId('att-1')).toBe('att-1')
    expect(actionId('act-1')).toBe('act-1')
    expect(routineId('rtn-1')).toBe('rtn-1')
    expect(workResultAnchorId('anc-1')).toBe('anc-1')
    expect(() => attemptId('')).toThrow()
    expect(() => actionId('')).toThrow()
    expect(() => routineId('')).toThrow()
    expect(() => workResultAnchorId('')).toThrow()
  })

  it('parses valid WorkItem, WorkAttempt, and WorkResultAnchor and preserves unknown usage', () => {
    expect(parseWorkItem(baseWorkItem)).toEqual(baseWorkItem)
    const parsedAttempt = parseWorkAttempt(baseAttempt)
    expect(parsedAttempt.usage).toEqual({ kind: 'unknown', reason: 'provider omitted usage' })
    expect(parseWorkAttempt({
      ...baseAttempt,
      usage: { kind: 'known', inputTokens: 120, outputTokens: 45 },
      error: { code: 'TIMEOUT', message: 'upstream timed out', transient: true },
    }).error?.transient).toBe(true)

    const anchor = {
      anchorId: 'anc-1',
      workItemId: 'wi-1',
      attemptId: 'att-1',
      originBindingId: 'bind-1',
      originMessageId: 'msg-1',
      summary: 'Completed successfully',
      deliverableRefs: [{ kind: 'artifact', ref: 'art-1', label: null, digest: null }],
      status: 'completed' as const,
      deliveryMode: 'ui_only' as const,
      createdAt: 300,
    }
    expect(parseWorkResultAnchor(anchor)).toEqual(anchor)
    expect(parseWorkExecutorKind('bot_fork')).toBe('bot_fork')
  })

  it('enforces retry bounds, attempt/lease bounds, and unknown usage preservation', () => {
    expect(() => parseWorkItem({ ...baseWorkItem, maxRetries: 4 })).toThrow(/maxRetries/)
    expect(() => parseWorkItem({ ...baseWorkItem, maxRetries: -1 })).toThrow()
    expect(() => parseWorkItem({ ...baseWorkItem, maxRetries: 2, retryBudgetUsed: 3 })).toThrow(/retryBudgetUsed/)
    expect(() => parseWorkItem({ ...baseWorkItem, parentWorkItemId: 'wi-1' })).toThrow(/parent/)

    expect(() => parseWorkAttempt({ ...baseAttempt, attemptNo: 0 })).toThrow(/positive integer/)
    expect(() => parseWorkAttempt({ ...baseAttempt, leaseEpoch: 0 })).toThrow(/positive integer/)
    expect(() => parseWorkAttempt({ ...baseAttempt, retryCount: 4 })).toThrow(/maxRetries/)
    expect(() => parseWorkAttempt({
      ...baseAttempt,
      usage: { kind: 'unknown', reason: 'omitted', inputTokens: 0 },
    })).toThrow(/token counts/)
  })

  it('enforces WorkAudienceScope and strict undeclared-field rejection', () => {
    expect(parseWorkAudienceScope({ kind: 'room_shared', roomId: 'room-1', allowedBotIds: ['bot-1', 'bot-2'] }).roomId).toBe('room-1')
    expect(() => parseWorkAudienceScope({ kind: 'room_shared', roomId: null, allowedBotIds: [] })).toThrow(/roomId/)
    expect(() => parseWorkAudienceScope({ kind: 'bot_private', roomId: 'room-1', allowedBotIds: [] })).toThrow(/roomId/)

    expect(() => parseWorkItem({ ...baseWorkItem, extra: true })).toThrow(/undeclared field extra/)
    expect(() => parseWorkAttempt({ ...baseAttempt, extra: 1 })).toThrow(/undeclared field extra/)
    expect(() => parseWorkDeliverableRef({ kind: 'file', ref: 'a', label: null, digest: null, extra: 1 })).toThrow(/undeclared/)
    expect(() => parseWorkAudienceScope({ kind: 'bot_private', roomId: null, allowedBotIds: [], extra: 1 })).toThrow(/undeclared/)
    expect(() => parseWorkResultAnchor({
      anchorId: 'anc-1',
      workItemId: 'wi-1',
      attemptId: 'att-1',
      originBindingId: 'bind-1',
      originMessageId: null,
      summary: null,
      deliverableRefs: [],
      status: 'completed',
      deliveryMode: 'wake_parent',
      createdAt: 1,
      extra: 1,
    })).toThrow(/undeclared/)
  })

  it('enforces terminal states and non-resurrection transitions', () => {
    expect(isTerminalWorkItemStatus('completed')).toBe(true)
    expect(isTerminalWorkItemStatus('cancelled')).toBe(true)
    expect(isTerminalWorkItemStatus('failed')).toBe(true)
    expect(isTerminalWorkItemStatus('unknown_pending_reconcile')).toBe(false)
    expect(isTerminalWorkItemStatus('running')).toBe(false)

    for (const target of WORK_ITEM_STATUSES) {
      expect(canTransitionWorkItem('completed', target)).toBe(false)
      expect(canTransitionWorkItem('cancelled', target)).toBe(false)
      expect(canTransitionWorkItem('failed', target)).toBe(target === 'running')
    }
    expect(canTransitionWorkItem('open', 'running')).toBe(true)
    expect(canTransitionWorkItem('unknown_pending_reconcile', 'completed')).toBe(true)
    expect(() => parseWorkItemStatus('paused')).toThrow()

    expect(isTerminalWorkAttemptStatus('interrupted')).toBe(true)
    expect(isTerminalWorkAttemptStatus('unknown_pending_reconcile')).toBe(false)
    for (const target of WORK_ATTEMPT_STATUSES) {
      expect(canTransitionWorkAttempt('completed', target)).toBe(false)
      expect(canTransitionWorkAttempt('cancelled', target)).toBe(false)
      expect(canTransitionWorkAttempt('interrupted', target)).toBe(false)
    }
    expect(canTransitionWorkAttempt('planned', 'completed')).toBe(false)
    expect(canTransitionWorkAttempt('planned', 'running')).toBe(true)
    expect(canTransitionWorkAttempt('running', 'completed')).toBe(true)
    expect(() => parseWorkAttemptStatus('open')).toThrow()
  })

  it('parses ActionRequired items and rejects invalid resolutions or undeclared fields', () => {
    for (const kind of ACTION_REQUIRED_KINDS) expect(parseActionRequiredKind(kind)).toBe(kind)
    for (const status of ACTION_REQUIRED_STATUSES) expect(parseActionRequiredStatus(status)).toBe(status)

    const pendingAction = {
      actionId: 'act-1',
      bindingId: 'bind-1',
      dshSessionId: 'dsh-1',
      workItemId: 'wi-1',
      attemptId: 'att-1',
      attemptEpoch: 1,
      kind: 'native_approval' as const,
      nativeRef: 'nat-1',
      status: 'pending' as const,
      version: 0,
      summary: 'Approve workspace command',
      payload: { command: 'pnpm test' },
      resolution: null,
      createdAt: 100,
      updatedAt: 100,
    }
    expect(parseActionRequiredItem(pendingAction)).toEqual(pendingAction)
    expect(parseActionRequiredItem({
      ...pendingAction,
      status: 'resolved',
      version: 1,
      resolution: { outcome: 'approved', detail: { scope: 'once' }, resolvedAt: 120 },
    }).resolution?.outcome).toBe('approved')

    expect(() => parseActionRequiredItem({
      ...pendingAction,
      resolution: { outcome: 'approved', detail: null, resolvedAt: 120 },
    })).toThrow(/pending/)
    expect(() => parseActionRequiredItem({ ...pendingAction, status: 'resolved' })).toThrow(/resolved/)
    expect(() => parseActionRequiredItem({ ...pendingAction, attemptEpoch: 0 })).toThrow(/positive integer/)
    expect(() => parseActionRequiredItem({ ...pendingAction, extra: 1 })).toThrow(/undeclared/)
  })

  it('parses Routines and RoutineTriggerResults with strict field and delivery invariants', () => {
    for (const kind of ROUTINE_SOURCE_KINDS) expect(parseRoutineSourceKind(kind)).toBe(kind)
    for (const status of ROUTINE_TRIGGER_STATUSES) expect(parseRoutineTriggerStatus(status)).toBe(status)

    const routine = {
      routineId: 'rtn-1',
      ownerBotId: 'bot-1',
      originBindingId: 'bind-1',
      title: 'Morning digest',
      sourceKind: 'schedule' as const,
      triggerSpec: { cron: '0 9 * * *' },
      policyScope: { allowExternal: false },
      cooldownMs: 60000,
      lastTriggeredAt: null,
      enabled: true,
      version: 0,
      createdAt: 100,
      updatedAt: 100,
    }
    expect(parseRoutineRecord(routine)).toEqual(routine)
    expect(() => parseRoutineRecord({ ...routine, cooldownMs: -1 })).toThrow()
    expect(() => parseRoutineRecord({ ...routine, extra: true })).toThrow(/undeclared/)

    expect(parseRoutineTriggerResult({
      status: 'dispatched',
      routineId: 'rtn-1',
      dedupeKey: '2026-11-19',
      deliveryId: 'del-1',
      reason: null,
    }).deliveryId).toBe('del-1')
    expect(parseRoutineTriggerResult({
      status: 'no_event',
      routineId: 'rtn-1',
      dedupeKey: '2026-11-19',
      deliveryId: null,
      reason: 'no matching events',
    }).status).toBe('no_event')

    expect(() => parseRoutineTriggerResult({
      status: 'dispatched',
      routineId: 'rtn-1',
      dedupeKey: 'k1',
      deliveryId: null,
      reason: null,
    })).toThrow(/deliveryId/)
    expect(() => parseRoutineTriggerResult({
      status: 'cooldown',
      routineId: 'rtn-1',
      dedupeKey: 'k1',
      deliveryId: 'del-1',
      reason: null,
    })).toThrow(/deliveryId/)
    expect(() => parseRoutineTriggerResult({
      status: 'no_event',
      routineId: 'rtn-1',
      dedupeKey: 'k1',
      deliveryId: null,
      reason: null,
      extra: 1,
    })).toThrow(/undeclared/)
  })
})

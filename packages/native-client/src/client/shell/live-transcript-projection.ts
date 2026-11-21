import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import {
  applyTranscriptEvent,
  type SessionTranscriptView,
  type TranscriptFoldEvent,
  type TranscriptStreamingTurn,
  type TranscriptTurnProcess,
  type TranscriptTurnProcessStep,
} from '@exodus/protocol'
import type { WorkerStepView } from './branch-view-types.ts'
import {
  formatDurationLabel,
  type ChatMessageView,
  type TurnProcessStepView,
  type TurnProcessView,
} from './center-stream-model.ts'

export interface LiveStreamOverlay {
  readonly committedEvents: readonly TranscriptFoldEvent[]
  readonly streamingTurn: TranscriptStreamingTurn | null
  readonly preparingSteps: readonly TranscriptTurnProcessStep[]
  readonly turn: number | null
}

export const EMPTY_OVERLAY: LiveStreamOverlay = {
  committedEvents: [],
  streamingTurn: null,
  preparingSteps: [],
  turn: null,
}

export function reconcileTranscriptWithOverlay(
  base: SessionTranscriptView,
  overlay: LiveStreamOverlay,
): SessionTranscriptView {
  if (overlay.committedEvents.length === 0) return base
  const maxBaseSeq = base.messages.reduce((max, msg) => Math.max(max, msg.sourceRef.eventSeq), 0)
  let next = base
  for (const ev of overlay.committedEvents) {
    if (ev.seq <= maxBaseSeq && base.messages.length > 0) continue
    next = applyTranscriptEvent(next, ev)
  }
  return next
}
const EMPTY_PROCESSES: readonly TranscriptTurnProcess[] = []
const SYNTHETIC_USER_KINDS: ReadonlySet<string> = new Set(['skill-catalog', 'skill-invocation'])
const SYSTEM_REMINDER_ONLY_RE = /^(?:\s*<system-reminder>[\s\S]*?<\/system-reminder>\s*)+$/

function toTurnProcessView(proc: TranscriptTurnProcess): TurnProcessView {
  const endTs = proc.finishedAt ?? Date.now()
  const steps: TurnProcessStepView[] = proc.steps.map(step => ({
    id: step.id,
    kind: step.kind,
    title: step.title,
    ...(step.detail !== undefined ? { detail: step.detail } : {}),
    ...(step.finishedAt !== undefined
      ? { durationLabel: formatDurationLabel(Math.max(0, step.finishedAt - step.startedAt)) }
      : {}),
    status: step.status,
  }))
  return {
    durationLabel: formatDurationLabel(Math.max(0, endTs - proc.startedAt)),
    steps,
  }
}

export function mergeTurnProcesses(
  base: readonly TranscriptTurnProcess[],
  overlay: LiveStreamOverlay,
): readonly TranscriptTurnProcess[] {
  if (overlay.preparingSteps.length === 0 || overlay.turn === null) return base
  const turn = overlay.turn
  const existing = base.find(proc => proc.turn === turn)
  if (existing !== undefined) {
    const knownIds = new Set(existing.steps.map(step => step.id))
    const extras = overlay.preparingSteps.filter(step => !knownIds.has(step.id))
    if (extras.length === 0) return base
    return base.map(proc => proc.turn === turn
      ? { ...proc, steps: [...proc.steps, ...extras], status: proc.status === 'waiting' ? 'waiting' : 'running' }
      : proc)
  }
  return [
    ...base,
    {
      turn,
      startedAt: overlay.preparingSteps[0]!.startedAt,
      status: 'running',
      steps: overlay.preparingSteps,
    },
  ]
}

export function resolveStreamingTurn(
  view: SessionTranscriptView,
  overlay: LiveStreamOverlay,
): TranscriptStreamingTurn | null {
  if (view.streamingTurn && view.streamingTurn.text.length > 0) return view.streamingTurn
  if (overlay.streamingTurn && overlay.streamingTurn.text.length > 0) {
    const alreadyCommitted = view.messages.some(msg => (
      msg.role === 'assistant' && msg.turn === overlay.streamingTurn!.turn && msg.text === overlay.streamingTurn!.text
    ))
    if (!alreadyCommitted) return overlay.streamingTurn
  }
  return null
}

export function projectTranscriptToChatMessages(
  view: SessionTranscriptView,
  overlay: LiveStreamOverlay = EMPTY_OVERLAY,
): readonly ChatMessageView[] {
  const baseTs = Date.now() - view.messages.length * 1000
  const processes = mergeTurnProcesses(view.turnProcesses ?? EMPTY_PROCESSES, overlay)
  const processByMessageId = new Map<string, TranscriptTurnProcess>()
  const processByTurn = new Map<number, TranscriptTurnProcess>()
  for (const proc of processes) {
    if (proc.steps.length === 0) continue
    if (proc.messageId) processByMessageId.set(proc.messageId, proc)
    processByTurn.set(proc.turn, proc)
  }

  const visibleMessages = view.messages.filter(msg => {
    if (msg.role !== 'user') return true
    if (msg.sourceKind !== undefined && SYNTHETIC_USER_KINDS.has(msg.sourceKind)) return false
    if (SYSTEM_REMINDER_ONLY_RE.test(msg.text)) return false
    return true
  })
  const lastAssistantIdxByTurn = new Map<number, number>()
  visibleMessages.forEach((msg, idx) => {
    if (msg.role === 'assistant' && msg.turn !== undefined) lastAssistantIdxByTurn.set(msg.turn, idx)
  })

  const attachedProcessTurns = new Set<number>()
  const result: ChatMessageView[] = visibleMessages.map((msg, idx) => {
    let proc: TranscriptTurnProcess | undefined
    if (msg.role === 'assistant') {
      proc = processByMessageId.get(msg.sourceRef.messageId)
      if (!proc && msg.turn !== undefined && lastAssistantIdxByTurn.get(msg.turn) === idx) {
        proc = processByTurn.get(msg.turn)
      }
      if (proc) attachedProcessTurns.add(proc.turn)
    }
    return {
      id: msg.sourceRef.messageId,
      role: msg.role === 'user' ? 'user' : 'bot',
      text: msg.text,
      createdAt: msg.createdAt ?? (baseTs + idx * 1000),
      ...(proc ? { process: toTurnProcessView(proc) } : {}),
    }
  })

  const streaming = resolveStreamingTurn(view, overlay)
  const openProcess = [...processes].reverse().find(proc => (
    proc.steps.length > 0 && !attachedProcessTurns.has(proc.turn)
    && (proc.finishedAt === undefined || streaming?.turn === proc.turn)
  ))

  if (streaming || openProcess) {
    const turn = streaming?.turn ?? openProcess!.turn
    const procForStreaming = openProcess && openProcess.turn === turn ? openProcess : processByTurn.get(turn)
    result.push({
      id: `streaming-turn:${turn}`,
      role: 'bot',
      text: streaming?.text ?? '',
      createdAt: streaming?.startedAt ?? openProcess?.startedAt ?? Date.now(),
      ...(procForStreaming && procForStreaming.steps.length > 0 ? { process: toTurnProcessView(procForStreaming) } : {}),
      streaming: true,
    })
  }

  return result
}

export function projectTranscriptToWorkerSteps(
  turnProcesses: readonly TranscriptTurnProcess[],
  streamingTurn: TranscriptStreamingTurn | null,
): readonly WorkerStepView[] {
  const steps: WorkerStepView[] = []
  for (const proc of turnProcesses) {
    for (const step of proc.steps) {
      const kind: WorkerStepView['kind'] = step.status === 'failed'
        ? 'error'
        : step.status === 'waiting'
          ? 'waiting'
          : step.status === 'running'
            ? 'progress'
            : step.kind === 'tool' || step.kind === 'file' || step.kind === 'search'
              ? 'tool'
              : 'result'
      const duration = step.finishedAt !== undefined
        ? formatDurationLabel(Math.max(0, step.finishedAt - step.startedAt))
        : (step.status === 'running' ? '进行中' : step.status === 'waiting' ? '待确认' : undefined)
      steps.push({
        id: `session-step:${proc.turn}:${step.id}`,
        kind,
        title: step.title,
        detail: step.detail ?? (step.status === 'done' ? '执行完成' : '正在执行'),
        ...(duration !== undefined ? { meta: duration } : {}),
      })
    }
  }
  if (streamingTurn && streamingTurn.text.trim().length > 0) {
    steps.push({
      id: `session-stream:${streamingTurn.turn}`,
      kind: 'progress',
      title: '正在输出结论',
      detail: streamingTurn.text.trim().slice(0, 180),
      meta: '流式输出中',
    })
  }
  return steps
}

export function readLiveStreamOverlay(reference: SessionReference): LiveStreamOverlay {
  const entries = reference.binding.eventSource.getSnapshot().entries
  const committedEvents: TranscriptFoldEvent[] = []
  let streamTurn: number | null = null
  let streamText = ''
  let streamStartedAt = 0
  const preparingById = new Map<string, TranscriptTurnProcessStep>()
  let liveTurn: number | null = null

  for (const entry of entries) {
    if (entry.type === 'event') {
      committedEvents.push({
        type: entry.event.type,
        seq: Number(entry.event.seq),
        time: entry.event.time,
        data: entry.event.data,
      })
      continue
    }
    if (entry.type !== 'transient' || entry.event.type !== 'assistant/live-chunk') continue
    const { turn, chunk } = entry.event.data
    const time = entry.event.time
    liveTurn = turn
    if (chunk.type === 'text-delta' && chunk.text.length > 0) {
      if (streamTurn === turn) {
        streamText += chunk.text
      } else {
        streamTurn = turn
        streamText = chunk.text
        streamStartedAt = time
      }
    } else if (chunk.type === 'tool-call-delta') {
      // Strictly read-only Preparing indicator; never triggers external effects.
      const existing = preparingById.get(chunk.id)
      const toolName = chunk.name ?? existing?.toolName
      preparingById.set(chunk.id, {
        id: chunk.id,
        kind: 'tool',
        title: toolName ? `准备调用 ${toolName}` : '正在准备工具调用',
        detail: 'Preparing',
        ...(toolName !== undefined ? { toolName } : {}),
        status: 'running',
        startedAt: existing?.startedAt ?? time,
      })
    }
  }

  return {
    committedEvents,
    streamingTurn: streamTurn !== null && streamText.length > 0
      ? { turn: streamTurn, text: streamText, startedAt: streamStartedAt }
      : null,
    preparingSteps: [...preparingById.values()],
    turn: liveTurn,
  }
}

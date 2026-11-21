import type {
  SessionTranscriptView,
  TranscriptConnectorActivity,
  TranscriptTurnProcess,
  TranscriptTurnProcessStep,
  TranscriptTurnProcessStepKind,
} from './port.ts'

export type TranscriptFoldEvent = {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: unknown
}

const MAX_DETAIL_LEN = 120
const MAX_CONNECTOR_ENTRIES = 24

function classifyToolKind(toolName: string): TranscriptTurnProcessStepKind {
  const lower = toolName.toLowerCase()
  if (/(search|grep|glob|find|web|query)/.test(lower)) return 'search'
  if (/(read|write|edit|file|fs|dir|patch|cat)/.test(lower)) return 'file'
  return 'tool'
}

function compactText(raw: string, maxLen = MAX_DETAIL_LEN): string {
  const normalized = raw.replace(/\s+/g, ' ').trim()
  return normalized.length <= maxLen ? normalized : `${normalized.slice(0, maxLen - 1)}…`
}

function summarizeArgs(rawArgs: string): string | undefined {
  const trimmed = rawArgs.trim()
  if (!trimmed || trimmed === '{}') return undefined
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const entries = Object.entries(parsed as Record<string, unknown>)
        .slice(0, 3)
        .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
      if (entries.length > 0) return compactText(entries.join(' · '))
    }
  } catch { /* Partial or non-JSON arguments remain read-only text. */ }
  return compactText(trimmed)
}

function extractTextBlocks(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is { type: 'text'; text: string } => (
      typeof block === 'object' && block !== null
      && (block as { type?: unknown }).type === 'text'
      && typeof (block as { text?: unknown }).text === 'string'
    ))
    .map(block => block.text)
    .join('')
}

function hasToolCallBlock(content: unknown): boolean {
  return Array.isArray(content) && content.some(block => (
    typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'tool-call'
  ))
}

function deriveProcessStatus(steps: readonly TranscriptTurnProcessStep[], closed: boolean): TranscriptTurnProcess['status'] {
  if (steps.some(step => step.status === 'waiting')) return 'waiting'
  if (!closed && steps.some(step => step.status === 'running')) return 'running'
  if (steps.some(step => step.status === 'failed')) return 'failed'
  return closed ? 'done' : 'running'
}

function latestOpenTurn(processes: readonly TranscriptTurnProcess[]): number | undefined {
  for (let i = processes.length - 1; i >= 0; i -= 1) {
    if (processes[i]?.finishedAt === undefined) return processes[i]?.turn
  }
  return undefined
}

function readTurn(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

function readNonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function upsertProcess(
  processes: readonly TranscriptTurnProcess[],
  turn: number,
  startedAt: number,
  update: (current: TranscriptTurnProcess) => TranscriptTurnProcess,
): readonly TranscriptTurnProcess[] {
  const index = processes.findIndex(item => item.turn === turn)
  if (index >= 0) {
    const next = [...processes]
    next[index] = update(processes[index]!)
    return next
  }
  return [...processes, update({ turn, startedAt, status: 'running', steps: [] })]
}

function upsertStep(steps: readonly TranscriptTurnProcessStep[], step: TranscriptTurnProcessStep): readonly TranscriptTurnProcessStep[] {
  const index = steps.findIndex(item => item.id === step.id)
  if (index < 0) return [...steps, step]
  const next = [...steps]
  next[index] = step
  return next
}

function updateConnector(
  list: readonly TranscriptConnectorActivity[],
  toolName: string,
  patch: { readonly status: TranscriptConnectorActivity['status']; readonly incrementCall: boolean; readonly lastUsedAt: number; readonly lastDetail?: string | undefined },
): readonly TranscriptConnectorActivity[] {
  const index = list.findIndex(item => item.toolName === toolName)
  const existing = index >= 0 ? list[index] : undefined
  const detail = patch.lastDetail ?? existing?.lastDetail
  const updated: TranscriptConnectorActivity = {
    toolName,
    status: patch.status,
    callCount: (existing?.callCount ?? 0) + (patch.incrementCall ? 1 : 0),
    lastUsedAt: patch.lastUsedAt,
    ...(detail !== undefined ? { lastDetail: detail } : {}),
  }
  const without = index >= 0 ? [...list.slice(0, index), ...list.slice(index + 1)] : [...list]
  return [updated, ...without].slice(0, MAX_CONNECTOR_ENTRIES)
}

function foldToolCall(state: SessionTranscriptView, data: Record<string, unknown>, seq: number, time: number): SessionTranscriptView {
  const processes = state.turnProcesses ?? []
  const turn = readTurn(data.turn, latestOpenTurn(processes) ?? 0)
  const callId = readNonEmpty(data.callId) ?? `tool:${seq}`
  const toolName = readNonEmpty(data.name) ?? 'tool'
  const detail = typeof data.arguments === 'string' ? summarizeArgs(data.arguments) : undefined
  const turnProcesses = upsertProcess(processes, turn, time, current => {
    const existing = current.steps.find(step => step.id === callId)
    const steps = upsertStep(current.steps, {
      id: callId, kind: classifyToolKind(toolName), title: `调用 ${toolName}`,
      ...(detail !== undefined ? { detail } : {}), toolName, status: 'running', startedAt: existing?.startedAt ?? time,
    })
    return { ...current, steps, status: deriveProcessStatus(steps, current.finishedAt !== undefined) }
  })
  const connectorActivity = updateConnector(state.connectorActivity ?? [], toolName, {
    status: 'active', incrementCall: true, lastUsedAt: time, lastDetail: detail,
  })
  return { ...state, turnProcesses, connectorActivity }
}

function foldToolResult(state: SessionTranscriptView, data: Record<string, unknown>, seq: number, time: number): SessionTranscriptView {
  const processes = state.turnProcesses ?? []
  const turn = readTurn(data.turn, latestOpenTurn(processes) ?? 0)
  const msg = (typeof data.message === 'object' && data.message !== null ? data.message : {}) as {
    toolCallId?: unknown; callId?: unknown; name?: unknown; isError?: unknown; content?: unknown; source?: { callId?: unknown }
  }
  const err = (typeof data.error === 'object' && data.error !== null ? data.error : undefined) as {
    code?: unknown; reason?: unknown
  } | undefined
  const callId = readNonEmpty(msg.toolCallId) ?? readNonEmpty(msg.callId) ?? readNonEmpty(msg.source?.callId) ?? `tool-result:${seq}`
  const matchedStep = processes.find(proc => proc.turn === turn)?.steps.find(step => step.id === callId)
    ?? processes.flatMap(proc => proc.steps).find(step => step.id === callId)
  const toolName = matchedStep?.toolName ?? readNonEmpty(msg.name) ?? 'tool'
  const isError = msg.isError === true
  const errorText = isError
    ? compactText(readNonEmpty(err?.reason) ?? readNonEmpty(err?.code) ?? (extractTextBlocks(msg.content) || '工具执行失败'))
    : undefined
  const turnProcesses = upsertProcess(processes, turn, time, current => {
    const existing = current.steps.find(step => step.id === callId)
    const detail = errorText ?? existing?.detail
    const steps = upsertStep(current.steps, {
      id: callId, kind: existing?.kind ?? (isError ? 'error' : classifyToolKind(toolName)),
      title: existing?.title ?? `调用 ${toolName}`, ...(detail !== undefined ? { detail } : {}),
      toolName: existing?.toolName ?? toolName, status: isError ? 'failed' : 'done',
      startedAt: existing?.startedAt ?? time, finishedAt: time,
    })
    return { ...current, steps, status: deriveProcessStatus(steps, current.finishedAt !== undefined) }
  })
  const stillRunning = turnProcesses.some(proc => proc.steps.some(step => (
    step.toolName === toolName && step.id !== callId && step.status === 'running'
  )))
  const connectorActivity = updateConnector(state.connectorActivity ?? [], toolName, {
    status: stillRunning ? 'active' : isError ? 'error' : 'idle',
    incrementCall: false, lastUsedAt: time, ...(errorText !== undefined ? { lastDetail: errorText } : {}),
  })
  return { ...state, turnProcesses, connectorActivity }
}

function foldApprovalAsked(state: SessionTranscriptView, data: Record<string, unknown>, seq: number, time: number): SessionTranscriptView {
  const processes = state.turnProcesses ?? []
  const id = readNonEmpty(data.id) ?? String(seq)
  const toolName = readNonEmpty(data.toolName) ?? 'tool'
  const reason = typeof data.reason === 'string' && data.reason.trim() ? compactText(data.reason) : undefined
  const turn = latestOpenTurn(processes) ?? 0
  const turnProcesses = upsertProcess(processes, turn, time, current => {
    const steps = upsertStep(current.steps, {
      id: `approval:${id}`, kind: 'approval', title: `等待确认 · ${toolName}`,
      ...(reason !== undefined ? { detail: reason } : {}), toolName, status: 'waiting', startedAt: time,
    })
    return { ...current, steps, status: deriveProcessStatus(steps, current.finishedAt !== undefined) }
  })
  return { ...state, turnProcesses }
}

function foldApprovalDecided(state: SessionTranscriptView, data: Record<string, unknown>, seq: number, time: number): SessionTranscriptView {
  const processes = state.turnProcesses ?? []
  const stepId = `approval:${readNonEmpty(data.id) ?? String(seq)}`
  const outcome = typeof data.outcome === 'string' ? data.outcome : 'unavailable'
  const allowed = outcome.startsWith('allowed')
  const detail = allowed ? '已允许' : outcome === 'rejected' ? '已拒绝' : `未通过 (${outcome})`
  let changed = false
  const turnProcesses = processes.map(proc => {
    const index = proc.steps.findIndex(step => step.id === stepId)
    if (index < 0) return proc
    changed = true
    const updatedStep: TranscriptTurnProcessStep = {
      ...proc.steps[index]!, status: allowed ? 'done' : 'failed', detail, finishedAt: time,
    }
    const steps = [...proc.steps.slice(0, index), updatedStep, ...proc.steps.slice(index + 1)]
    return { ...proc, steps, status: deriveProcessStatus(steps, proc.finishedAt !== undefined) }
  })
  return changed ? { ...state, turnProcesses } : state
}

function foldTurnEnd(state: SessionTranscriptView, data: Record<string, unknown>, time: number): SessionTranscriptView {
  const processes = state.turnProcesses ?? []
  const turn = readTurn(data.turn, latestOpenTurn(processes) ?? -1)
  const reason = (typeof data.reason === 'object' && data.reason !== null ? data.reason : {}) as {
    kind?: unknown; message?: unknown; code?: unknown
  }
  const isErrorTurn = reason.kind === 'error'
  const isCancelledTurn = reason.kind === 'cancelled'
  const turnProcesses: TranscriptTurnProcess[] = []
  for (const proc of processes) {
    if (proc.turn !== turn) { turnProcesses.push(proc); continue }
    let steps = proc.steps.map((step): TranscriptTurnProcessStep => (
      step.status !== 'running' ? step : { ...step, status: isErrorTurn || isCancelledTurn ? 'failed' : 'done', finishedAt: time }
    ))
    if (isErrorTurn && !steps.some(step => step.status === 'failed')) {
      const detail = compactText(readNonEmpty(reason.message) ?? readNonEmpty(reason.code) ?? '回合异常终止')
      steps = [...steps, {
        id: `turn-error:${proc.turn}`, kind: 'error', title: '执行失败', detail,
        status: 'failed', startedAt: proc.startedAt, finishedAt: time,
      }]
    }
    if (steps.length === 0 && !isErrorTurn) continue
    turnProcesses.push({ ...proc, finishedAt: time, steps, status: deriveProcessStatus(steps, true) })
  }
  const anyOpen = turnProcesses.some(proc => proc.finishedAt === undefined)
  const connectors = state.connectorActivity ?? []
  const connectorActivity = anyOpen
    ? connectors
    : connectors.map(item => item.status === 'active' ? { ...item, status: 'idle' as const } : item)
  return { ...state, streamingTurn: null, turnProcesses, connectorActivity }
}

export function initialTranscriptState(sessionId: string): SessionTranscriptView {
  return { dataSource: 'live', sessionId, messages: [], streamingTurn: null, turnProcesses: [], connectorActivity: [] }
}

/** Pure derived fold over native Session events (and optional stream deltas). Never persists a second store. */
export function applyTranscriptEvent(state: SessionTranscriptView, rawEvent: TranscriptFoldEvent): SessionTranscriptView {
  const time = typeof rawEvent.time === 'number' && Number.isFinite(rawEvent.time) && rawEvent.time >= 0 ? rawEvent.time : 0
  const data = (typeof rawEvent.data === 'object' && rawEvent.data !== null ? rawEvent.data : {}) as Record<string, unknown>
  const processes = state.turnProcesses ?? []

  switch (rawEvent.type) {
    case 'turn/start': {
      const turn = readTurn(data.turn, 0)
      const turnProcesses = upsertProcess(processes, turn, time, current => ({
        ...current, startedAt: current.startedAt || time, status: deriveProcessStatus(current.steps, false),
      }))
      return { ...state, streamingTurn: state.streamingTurn?.turn === turn ? state.streamingTurn : null, turnProcesses }
    }
    case 'llm/text-delta': {
      const delta = typeof data.text === 'string' ? data.text : typeof data.delta === 'string' ? data.delta : ''
      if (delta.length === 0) return state
      const turn = readTurn(data.turn, state.streamingTurn?.turn ?? latestOpenTurn(processes) ?? 0)
      const prev = state.streamingTurn?.turn === turn ? state.streamingTurn : null
      return { ...state, streamingTurn: { turn, text: `${prev?.text ?? ''}${delta}`, startedAt: prev?.startedAt ?? time } }
    }
    case 'tool-call-delta': {
      const turn = readTurn(data.turn, latestOpenTurn(processes) ?? 0)
      const callId = readNonEmpty(data.id) ?? readNonEmpty(data.callId) ?? `preparing:${turn}`
      const toolName = readNonEmpty(data.name)
      const turnProcesses = upsertProcess(processes, turn, time, current => {
        const existing = current.steps.find(step => step.id === callId)
        if (existing !== undefined && existing.detail !== 'Preparing') return current
        const steps = upsertStep(current.steps, {
          id: callId, kind: toolName ? classifyToolKind(toolName) : 'tool',
          title: toolName ? `准备调用 ${toolName}` : '正在准备工具调用', detail: 'Preparing',
          ...(toolName !== undefined ? { toolName } : {}), status: 'running', startedAt: existing?.startedAt ?? time,
        })
        return { ...current, steps, status: deriveProcessStatus(steps, current.finishedAt !== undefined) }
      })
      return { ...state, turnProcesses }
    }
    case 'user/message': {
      const message = data as { id?: string; content?: unknown; source?: { kind?: string } | null }
      const sourceKind = message.source?.kind
      if (sourceKind === 'runtime-context' || sourceKind === 'skill-catalog' || sourceKind === 'skill-invocation') return state
      if (typeof message.id !== 'string' || !message.id) return state
      if (state.messages.some(m => m.sourceRef.messageId === message.id)) return state
      const rawText = extractTextBlocks(message.content).trim()
      const stripped = rawText.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
      const text = stripped.trim()
      if (stripped !== rawText && !text) return state
      const turn = latestOpenTurn(processes)
      return {
        ...state,
        messages: [...state.messages, {
          role: 'user', text, ...(sourceKind === undefined ? {} : { sourceKind }),
          sourceRef: { sessionId: state.sessionId!, eventSeq: rawEvent.seq, messageId: message.id },
          createdAt: time, ...(turn !== undefined ? { turn } : {}),
        }],
      }
    }
    case 'assistant/message': {
      const payload = rawEvent.data as {
        turn?: number; message: { id: string; role: 'assistant'; content: readonly unknown[]; source: { kind: string } }
      }
      const message = payload.message
      const text = extractTextBlocks(message.content)
      const openTurn = latestOpenTurn(processes)
      const turn = typeof payload.turn === 'number' && Number.isSafeInteger(payload.turn) && payload.turn >= 0 ? payload.turn : openTurn
      const toolOnlyStep = text.length === 0 && hasToolCallBlock(message.content)
      const alreadyPresent = state.messages.some(m => m.sourceRef.messageId === message.id)
      const messages = toolOnlyStep || alreadyPresent ? state.messages : [...state.messages, {
        role: 'assistant' as const, text, sourceKind: message.source.kind,
        sourceRef: { sessionId: state.sessionId!, eventSeq: rawEvent.seq, messageId: message.id },
        createdAt: time, ...(turn !== undefined ? { turn } : {}),
      }]
      const turnProcesses = !toolOnlyStep && turn !== undefined
        ? processes.map(proc => proc.turn === turn ? { ...proc, messageId: message.id } : proc)
        : processes
      return { ...state, messages, streamingTurn: null, turnProcesses }
    }
    case 'tool/call': return foldToolCall(state, data, rawEvent.seq, time)
    case 'tool/result': return foldToolResult(state, data, rawEvent.seq, time)
    case 'approval/asked': return foldApprovalAsked(state, data, rawEvent.seq, time)
    case 'approval/decided': return foldApprovalDecided(state, data, rawEvent.seq, time)
    case 'turn/end': return foldTurnEnd(state, data, time)
    default: return state
  }
}

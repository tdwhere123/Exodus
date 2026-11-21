import { describe, expect, it } from 'vitest'
import { parseSessionTranscriptView } from '@exodus/protocol'
import { applyTranscriptEvent, initialTranscriptState } from '../src/transcript-projection.ts'

describe('exodusTranscript projection', () => {
  it('stays backwards-compatible with minimal legacy SessionTranscriptView payloads', () => {
    const legacy = {
      dataSource: 'live',
      sessionId: 'sess-legacy',
      messages: [{
        role: 'assistant',
        text: 'hello',
        sourceKind: 'model',
        sourceRef: { sessionId: 'sess-legacy', eventSeq: 2, messageId: 'm-1' },
      }],
    }
    const parsed = parseSessionTranscriptView(legacy)
    expect(parsed).toEqual(legacy)
  })

  it('projects only the user prompt when DSH includes system reminders', () => {
    const state = applyTranscriptEvent(initialTranscriptState('sess-reminders'), {
      type: 'user/message', seq: 1, time: 1_010,
      data: {
        id: 'u-1', role: 'user', source: { kind: 'user' },
        content: [
          { type: 'text', text: '<system-reminder>Sandbox permissions\nWorkspace write</system-reminder>\n\n' },
          { type: 'text', text: '  Please check the README.\n<system-reminder>Current working directory</system-reminder>' },
        ],
      },
    })
    expect(state.messages).toEqual([expect.objectContaining({ role: 'user', text: 'Please check the README.' })])
  })

  it('accumulates llm/text-delta into streamingTurn and clears atomically on assistant/message or turn/end', () => {
    let state = initialTranscriptState('sess-stream')
    state = applyTranscriptEvent(state, { type: 'turn/start', seq: 0, time: 1_000, data: { turn: 1 } })
    state = applyTranscriptEvent(state, {
      type: 'user/message', seq: 1, time: 1_010,
      data: { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'Hi' }], source: { kind: 'user' } },
    })
    state = applyTranscriptEvent(state, { type: 'llm/text-delta', seq: 2, time: 1_020, data: { turn: 1, text: 'Hello ' } })
    state = applyTranscriptEvent(state, { type: 'llm/text-delta', seq: 3, time: 1_030, data: { turn: 1, delta: 'world!' } })

    expect(state.streamingTurn).toEqual({ turn: 1, text: 'Hello world!', startedAt: 1_020 })
    expect(state.messages[0]).toMatchObject({ role: 'user', text: 'Hi', createdAt: 1_010, turn: 1 })

    // Assistant commit clears streamingTurn atomically with zero double-rendering.
    state = applyTranscriptEvent(state, {
      type: 'assistant/message', seq: 4, time: 1_100,
      data: {
        turn: 1,
        message: { id: 'a-1', role: 'assistant', content: [{ type: 'text', text: 'Hello world!' }], source: { kind: 'model' } },
      },
    })
    expect(state.streamingTurn).toBeNull()
    expect(state.messages).toHaveLength(2)
    expect(state.messages[1]).toMatchObject({ role: 'assistant', text: 'Hello world!', createdAt: 1_100, turn: 1 })

    // Plain-text completed turn prunes empty turnProcess on turn/end.
    state = applyTranscriptEvent(state, { type: 'turn/end', seq: 5, time: 1_120, data: { turn: 1, reason: { kind: 'completed' } } })
    expect(state.turnProcesses).toEqual([])
    expect(parseSessionTranscriptView(state)).toEqual(state)
  })

  it('projects Preparing tool-call-delta, tool/call, approval, tool/result, and connectorActivity', () => {
    let state = initialTranscriptState('sess-tools')
    state = applyTranscriptEvent(state, { type: 'turn/start', seq: 0, time: 2_000, data: { turn: 1 } })
    state = applyTranscriptEvent(state, {
      type: 'user/message', seq: 1, time: 2_010,
      data: { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'Check files' }], source: { kind: 'user' } },
    })
    // Streaming partial tool-call-delta is read-only Preparing indicator only.
    state = applyTranscriptEvent(state, {
      type: 'tool-call-delta', seq: 2, time: 2_020,
      data: { turn: 1, id: 'call-1', name: 'read_file', argumentsDelta: '{"path":"RE' },
    })
    expect(state.turnProcesses?.[0]?.steps[0]).toMatchObject({
      id: 'call-1', detail: 'Preparing', status: 'running', toolName: 'read_file',
    })
    expect(state.connectorActivity).toEqual([])

    // Tool-only intermediate assistant message does not create an empty bot bubble.
    state = applyTranscriptEvent(state, {
      type: 'assistant/message', seq: 3, time: 2_030,
      data: {
        turn: 1,
        message: { id: 'a-step-1', role: 'assistant', content: [{ type: 'tool-call', id: 'call-1', name: 'read_file' }], source: { kind: 'model' } },
      },
    })
    expect(state.messages.filter(m => m.role === 'assistant')).toHaveLength(0)

    state = applyTranscriptEvent(state, {
      type: 'tool/call', seq: 4, time: 2_040,
      data: { turn: 1, step: 1, callId: 'call-1', name: 'read_file', arguments: '{"path":"README.md"}' },
    })
    expect(state.connectorActivity).toEqual([
      expect.objectContaining({ toolName: 'read_file', status: 'active', callCount: 1 }),
    ])

    state = applyTranscriptEvent(state, {
      type: 'approval/asked', seq: 5, time: 2_050,
      data: { id: 'apr-1', toolName: 'read_file', callId: 'call-1', reason: 'Confirm workspace read' },
    })
    expect(state.turnProcesses?.[0]?.status).toBe('waiting')

    state = applyTranscriptEvent(state, {
      type: 'approval/decided', seq: 6, time: 2_100,
      data: { id: 'apr-1', outcome: 'allowed-once' },
    })
    expect(state.turnProcesses?.[0]?.steps.find(s => s.id === 'approval:apr-1')).toMatchObject({
      status: 'done', detail: '已允许', finishedAt: 2_100,
    })

    // DSH ToolResultMessage carries toolCallId (without name), matched back to read_file.
    state = applyTranscriptEvent(state, {
      type: 'tool/result', seq: 7, time: 2_200,
      data: {
        turn: 1, step: 1,
        message: { toolCallId: 'call-1', isError: false, content: [{ type: 'text', text: 'ok' }] },
      },
    })
    expect(state.connectorActivity).toEqual([
      expect.objectContaining({ toolName: 'read_file', status: 'idle', callCount: 1 }),
    ])

    state = applyTranscriptEvent(state, {
      type: 'assistant/message', seq: 8, time: 2_400,
      data: {
        turn: 1,
        message: { id: 'a-final', role: 'assistant', content: [{ type: 'text', text: 'Done reading.' }], source: { kind: 'model' } },
      },
    })
    state = applyTranscriptEvent(state, { type: 'turn/end', seq: 9, time: 2_500, data: { turn: 1, reason: { kind: 'completed' } } })

    const parsed = parseSessionTranscriptView(state)
    expect(parsed.turnProcesses).toHaveLength(1)
    expect(parsed.turnProcesses?.[0]).toMatchObject({ turn: 1, messageId: 'a-final', status: 'done' })
    expect(parsed.turnProcesses?.[0]?.steps).toHaveLength(2)
    expect(parsed.turnProcesses?.[0]?.steps[0]).toMatchObject({ kind: 'file', title: '调用 read_file', status: 'done' })
  })

  it('records failed tool results and error turn endings without dropping failure visibility', () => {
    let state = initialTranscriptState('sess-err')
    state = applyTranscriptEvent(state, { type: 'turn/start', seq: 0, time: 3_000, data: { turn: 1 } })
    state = applyTranscriptEvent(state, {
      type: 'tool/call', seq: 1, time: 3_010,
      data: { turn: 1, step: 1, callId: 'c-err', name: 'skill', arguments: '{"name":"blocked"}' },
    })
    state = applyTranscriptEvent(state, {
      type: 'tool/result', seq: 2, time: 3_050,
      data: {
        turn: 1, step: 1,
        message: { toolCallId: 'c-err', isError: true, content: [{ type: 'text', text: 'denied' }] },
        error: { name: 'HostError', code: 'denied', reason: 'skill "blocked" is not allowed' },
      },
    })
    state = applyTranscriptEvent(state, { type: 'turn/end', seq: 3, time: 3_100, data: { turn: 1, reason: { kind: 'error', message: 'aborted' } } })
    expect(state.turnProcesses?.[0]?.status).toBe('failed')
    expect(state.turnProcesses?.[0]?.steps[0]).toMatchObject({
      status: 'failed', detail: 'skill "blocked" is not allowed',
    })
    expect(state.connectorActivity?.[0]).toMatchObject({ toolName: 'skill', status: 'error', callCount: 1 })
  })
})

import { describe, expect, it } from 'vitest'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset, type SessionId } from '@deepseek-ai/dsh-session'
import { parseSessionTranscriptView } from '@exodus/protocol'
import { bootNativeChain, invokeSession } from '../src/boot.ts'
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

  it('drops a standalone runtime-context reminder after a user prompt', () => {
    const prompt = applyTranscriptEvent(initialTranscriptState('sess-reminders'), {
      type: 'user/message', seq: 1, time: 1_010,
      data: { id: 'u-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '你是谁？' }] },
    })
    const state = applyTranscriptEvent(prompt, {
      type: 'user/message', seq: 2, time: 1_020,
      data: {
        id: 'u-2', role: 'user', source: { kind: 'runtime-context' },
        content: [{ type: 'text', text: '<system-reminder>Current directory\n/tmp/workspace</system-reminder>' }],
      },
    })
    expect(state.messages).toEqual([expect.objectContaining({ role: 'user', text: '你是谁？' })])
  })

  it.each(['runtime-context', 'skill-catalog', 'skill-invocation'])(
    'drops %s user events even when the text has no reminder wrapper',
    kind => {
      const state = initialTranscriptState('sess-reminders')
      expect(applyTranscriptEvent(state, {
        type: 'user/message', seq: 1, time: 1_010,
        data: { id: 'u-1', role: 'user', source: { kind }, content: [{ type: 'text', text: 'Runtime metadata' }] },
      })).toBe(state)
    },
  )

  it.each([
    ['<system-reminder>Context</system-reminder>\n  ', []],
    ['<system-reminder>Context</system-reminder>\nHello', ['Hello']],
    ['Literal <system-reminder> tag', ['Literal <system-reminder> tag']],
  ])('folds unlabelled user text %j without inventing a source', (text, expected) => {
    const state = applyTranscriptEvent(initialTranscriptState('sess-reminders'), {
      type: 'user/message', seq: 1, time: 1_010,
      data: { id: 'u-1', role: 'user', content: [{ type: 'text', text }] },
    })
    const messages = parseSessionTranscriptView(state).messages
    expect(messages.map(message => message.text)).toEqual(expected)
    for (const message of messages) expect(message.sourceKind).toBeUndefined()
  })

  it('replays the native event log when a v2 checkpoint still contains a reminder', async () => {
    const chain = await bootNativeChain()
    try {
      const { sessionId } = await invokeSession(chain, 'create', {
        request: { cwd: process.env.TMPDIR ?? '/tmp' },
      }) as { sessionId: SessionId }
      const { sessions, sessionProjections } = chain.host.ctx
      const session = sessions.get(sessionId)!
      session.append('user/message', {
        id: 'u-1' as MessageId, role: 'user', source: { kind: 'user' },
        content: [{ type: 'text', text: '你是谁？' }],
      }, { surfaceOp: 'append' })
      const reminder = '<system-reminder>Available skills</system-reminder>'
      const event = session.append('user/message', {
        id: 'u-2' as MessageId, role: 'user', source: { kind: 'skill-catalog', form: 'catalog', entries: [] },
        content: [{ type: 'text', text: reminder }],
      }, { surfaceOp: 'append' })
      const live = sessionProjections.snapshot(session).values.exodusTranscript
      expect(live?.messages.map(message => message.text)).toEqual(['你是谁？'])
      const initial = sessionProjections.restore(
        {}, session.snapshotEvents(), SessionLogOffset(0), session.header, session.inheritedEventCount,
      )
      const legacy = {
        ...initial.checkpoint,
        exodusTranscript: {
          ver: 2, seq: event.seq,
          val: { ...live, messages: [...live!.messages, {
            role: 'user', text: reminder, sourceKind: 'skill-catalog',
            sourceRef: { sessionId, eventSeq: event.seq, messageId: event.data.id },
          }] },
        },
      }
      expect(() => sessionProjections.restore(
        legacy, [], SessionLogOffset(event.seq + 1), session.header, session.inheritedEventCount,
      )).toThrow(/version-mismatched/)
      const replay = sessionProjections.restore(
        legacy, session.snapshotEvents(), SessionLogOffset(0), session.header, session.inheritedEventCount,
      )
      expect(replay.checkpoint.exodusTranscript?.ver).toBe(3)
      expect(replay.snapshot.values.exodusTranscript).toEqual(live)
    } finally {
      await chain.dispose()
    }
  }, 30_000)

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

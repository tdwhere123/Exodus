import type { Context } from '@deepseek-ai/cordis'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import { parseSessionTranscriptView, type SessionTranscriptView } from '@exodus/protocol'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    exodusTranscript: SessionTranscriptView
  }
}

export const name = 'native-transcript-projection'
export const inject = ['sessionProjections']

// One small derived view, not a second persisted conversation store. Native
// event sequence and message identity remain the source authority.
const schema = z.unknown().transform(value => parseSessionTranscriptView(value))
const definition = {
  key: 'exodusTranscript', stateVersion: 0, stateSchema: schema,
  init: header => ({ dataSource: 'live', sessionId: header.id, messages: [] }),
  apply(state, event) {
    if (event.type !== 'user/message' && event.type !== 'assistant/message') return state
    const message = event.type === 'user/message' ? event.data : event.data.message
    const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('')
    return {
      ...state,
      messages: [...state.messages, {
        role: message.role, text, sourceKind: message.source.kind,
        sourceRef: { sessionId: state.sessionId!, eventSeq: event.seq, messageId: message.id },
      }],
    }
  },
  wire: { viewSchema: schema, view: state => state },
} satisfies ProjectionDefinition<'exodusTranscript', SessionTranscriptView>

export async function apply(ctx: Context): Promise<void> {
  await ctx.sessionProjections.register(definition)
}

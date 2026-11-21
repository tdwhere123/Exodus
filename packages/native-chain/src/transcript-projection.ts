import type { Context } from '@deepseek-ai/cordis'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import {
  applyTranscriptEvent,
  initialTranscriptState,
  parseSessionTranscriptView,
  type SessionTranscriptView,
  type TranscriptFoldEvent,
} from '@exodus/protocol'

export { applyTranscriptEvent, initialTranscriptState, type TranscriptFoldEvent }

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
  key: 'exodusTranscript',
  stateVersion: 2,
  stateSchema: schema,
  init: header => initialTranscriptState(header.id),
  apply: (state, event) => applyTranscriptEvent(state, event),
  wire: { viewSchema: schema, view: state => state },
} satisfies ProjectionDefinition<'exodusTranscript', SessionTranscriptView>

export async function apply(ctx: Context): Promise<void> {
  await ctx.sessionProjections.register(definition)
}

import type { SessionTranscriptView } from '@exodus/protocol'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    exodusTranscript: SessionTranscriptView
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'native.proof': { kind: 'single', scope: 'session' }
  }
}

export {}

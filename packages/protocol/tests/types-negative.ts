import type { BotId, DataSource, RequestId, TurnState, ExodusHostPort } from '../src/index.ts'
import { botId, requestId } from '../src/index.ts'

const bot: BotId = botId('bot-1')
const req: RequestId = requestId('req-1')

// @ts-expect-error BotId is not assignable to RequestId
export const mixedId: RequestId = bot
void req

// @ts-expect-error mock provenance is not a TurnState
export const mockTurn: TurnState = 'mock_unwired'

// @ts-expect-error model readiness is not a TurnState
export const readinessTurn: TurnState = 'model_unavailable'

// @ts-expect-error memory result is not a TurnState
export const memoryTurn: TurnState = 'zero_memory_formed'

export const live: DataSource = 'live'
void live

export function hostContractTypes(port: ExodusHostPort) {
  // @ts-expect-error lifecycle mutation requires an entity version
  void port.request('archive', { botId: 'b', successorPrimaryBotId: null })
  // @ts-expect-error caller-supplied role text is not a trusted principal
  void port.request('send', { requestId: 'r', botId: 'b', text: 'x', principal: 'owner' })
  // @ts-expect-error permanent deletion requires explicit confirmation
  void port.request('permanentlyDelete', { botId: 'b', successorPrimaryBotId: null, expectedVersion: 0 })
}

import type {
  ActionId,
  AttemptId,
  BotId,
  DataSource,
  ExodusHostPort,
  RequestId,
  RoutineId,
  TurnState,
  WorkAttemptStatus,
  WorkItemStatus,
  WorkResultAnchorId,
} from '../src/index.ts'
import { actionId, attemptId, botId, requestId, routineId, workResultAnchorId } from '../src/index.ts'

const bot: BotId = botId('bot-1')
const req: RequestId = requestId('req-1')
const att: AttemptId = attemptId('att-1')
const act: ActionId = actionId('act-1')
const rtn: RoutineId = routineId('rtn-1')
const anc: WorkResultAnchorId = workResultAnchorId('anc-1')

// @ts-expect-error BotId is not assignable to RequestId
export const mixedId: RequestId = bot
// @ts-expect-error AttemptId is not assignable to ActionId
export const mixedAttemptAction: ActionId = att
// @ts-expect-error RoutineId is not assignable to WorkResultAnchorId
export const mixedRoutineAnchor: WorkResultAnchorId = rtn
void req
void act
void anc

// @ts-expect-error planned is an Attempt status, not a WorkItemStatus
export const invalidWorkItemStatus: WorkItemStatus = 'planned'

// @ts-expect-error open is a WorkItem status, not a WorkAttemptStatus
export const invalidAttemptStatus: WorkAttemptStatus = 'open'

// @ts-expect-error interrupted is an Attempt status, not a WorkItemStatus
export const interruptedWorkItemStatus: WorkItemStatus = 'interrupted'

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
  // @ts-expect-error cancelWorkItem requires expectedVersion
  void port.request('cancelWorkItem', { workItemId: 'wi-1' })
  // @ts-expect-error respondActionRequired requires expectedVersion
  void port.request('respondActionRequired', { actionId: 'act-1', decision: 'approve' })
  // @ts-expect-error updateRoutine requires expectedVersion
  void port.request('updateRoutine', { routineId: 'rtn-1', enabled: false })
  // @ts-expect-error dispatchWorker does not accept caller-supplied principal
  void port.request('dispatchWorker', { requestId: 'r1', workItemId: 'wi-1', callerBotId: 'b', taskBrief: 'go', principal: 'owner' })
}

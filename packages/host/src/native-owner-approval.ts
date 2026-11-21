import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import { denied } from './errors.ts'

const rechecks = new WeakMap<Context, (session: Session) => void>()

export function mountApprovalRecheck(ctx: Context, recheck: (session: Session) => void): () => void {
  rechecks.set(ctx, recheck)
  return () => { rechecks.delete(ctx) }
}

export async function requireOwnerApproval(ctx: Context, exec: ToolRunContext, reason: string): Promise<void> {
  const approval = ctx.get('approval')
  if (exec.agent === undefined || approval === undefined) throw denied('native owner approval is unavailable')
  exec.signal.throwIfAborted()
  const outcome = await approval.request({ agent: exec.agent, toolName: exec.name, callId: exec.callId, reason, signal: exec.signal })
  if (outcome !== 'allowed-once') throw denied(`owner approval: ${outcome}`)
  await ctx.sessionPersistence.flush()
  exec.signal.throwIfAborted()
  const recheck = rechecks.get(ctx)
  if (recheck === undefined) throw denied('managed tool authority is unavailable')
  recheck(exec.agent.session)
}

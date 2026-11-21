import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { expect, vi } from 'vitest'
import type { ExodusHostChain } from '../src/boot.ts'

export function scheduleTool(
  chain: ExodusHostChain['chain'], name: string, args: Record<string, unknown>, callId: string,
): void {
  let pending = true
  chain.adapter.responder = async function* () {
    if (pending) {
      pending = false
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: {
        type: 'tool-call', id: brandString<ToolCallId>(callId), name, arguments: JSON.stringify(args),
      } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    } else {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done.' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
}

export async function approvalCard(host: ExodusHostChain['host'], bindingId: string, callId: string) {
  return vi.waitFor(() => {
    const pending = host.listActionRequired({ bindingId }).find(item => item.payload.callId === callId)
    expect(pending).toBeDefined()
    return pending!
  })
}

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type { SessionBinding } from '@exodus/protocol'
import { EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME, EXODUS_MEMORY_RECALL_TOOL_NAME } from './alaya-dsh-tools.ts'
import { getBinding, managedBindingBySession } from './bindings.ts'
import { CHARTER_READ, CHARTER_WRITE, readCharter } from './charters.ts'
import { isPrimaryMain } from './creation-admission.ts'
import { getBot, readSettings } from './identity.ts'
import type { ExodusHost } from './plugin.ts'
import { getRoom } from './rooms.ts'
import { isMissing, readScopedText } from './scoped-files.ts'
import { WORKSPACE_NATIVE_TOOLS } from './workspace-native-tools.ts'
import { bindingWorkspace, workspacePath } from './workspace-tool-access.ts'

const NATURAL_CONVERSATION = 'Respond naturally, warmly, and directly in the user’s language. In conversation, greetings, and open-ended thinking, follow the user’s lead without imposing a coding task, plan, or review format.'

export function mountExodusSystemPrompt(ctx: Context, host: ExodusHost): () => void {
  return ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembly = await next()
    const agent = context.agent
    if (agent === undefined) return assembly
    const binding = managedBindingBySession(host.store, agent.session.id)
    if (binding?.status !== 'active') return assembly
    const { cwd } = bindingWorkspace(host, binding)
    const tools = new Set(ctx.tools.definitions(agent, context.toolSet).map(tool => tool.name))
    const sections = [
      section('harness:identity', identity(host, binding)),
      ...personalSections(host, binding),
      section('exodus:project-instructions', projectInstructions(host, cwd)),
      section('exodus:capabilities', capabilities(cwd, tools, isPrimaryMain(host, agent.session.id))),
    ].filter(item => item.text !== '')
    return { ...assembly, sections: [...sections, ...assembly.sections.filter(item => item.name !== 'harness:identity')] }
  })
}

function section(name: string, text: string) {
  return { name, text, interpolate: false } as const
}

function identity(host: ExodusHost, binding: SessionBinding): string {
  if (binding.kind === 'ephemeral_worker' || binding.botId === null) {
    return 'You are a temporary background Worker in Exodus, executing a bounded WorkItem. You have no persistent Bot persona, Alaya memory, or personal charters. Work within the task brief and return a focused result.'
  }
  const bot = getBot(host.store, binding.botId)
  const user = readSettings(host.store).userDisplayName
  const owner = user?.trim() ? ` The user’s display name is ${JSON.stringify(user)}.` : ''
  if (binding.kind === 'bot_fork') {
    const parent = binding.parentBindingId === null ? null : getBinding(host.store, binding.parentBindingId)
    const origin = parent === null ? 'the parent Session' : `parent Session ${JSON.stringify(parent.dshSessionId)}`
    return `You are ${bot.name}, a persistent personal AI companion in Exodus, working in a dedicated Fork branched from ${origin}. Complete the focused task and return the result.${owner}`
  }
  if (binding.kind === 'room_member' && binding.roomId !== null) {
    const { room, members } = getRoom(host.store, binding.roomId)
    const names = members.filter(member => member.status === 'active')
      .map(member => getBot(host.store, member.botId))
      .filter(member => member.lifecycleState === 'active')
      .map(member => JSON.stringify(member.name))
    const role = room.coordinatorBotId === bot.botId ? 'the Room Coordinator' : 'a peer member'
    return `You are ${bot.name}, a persistent personal AI companion in Exodus participating in the shared multi-Bot Room ${JSON.stringify(room.name)}. You are ${role}. Active Room members: ${names.join(', ')}.${owner}\n\n${NATURAL_CONVERSATION}`
  }
  return `You are ${bot.name}, a persistent personal AI companion in Exodus.${owner}\n\n${NATURAL_CONVERSATION}`
}

function personalSections(host: ExodusHost, binding: SessionBinding) {
  if (binding.kind === 'ephemeral_worker' || binding.botId === null) return []
  const bot = getBot(host.store, binding.botId)
  const shared = readCharter(host, {}).content
  const privateCharter = readCharter(host, { botId: bot.botId }).content
  return [
    section('exodus:bot-persona', bot.systemPrompt?.trim() ? `## Bot persona\n${bot.systemPrompt}` : ''),
    section('exodus:shared-charter', shared.trim() ? `## Shared AGENTS.md\n${shared}` : ''),
    section('exodus:bot-charter', privateCharter.trim() ? `## Bot AGENTS.md\n${privateCharter}` : ''),
  ]
}

function projectInstructions(host: ExodusHost, cwd: string | null): string {
  if (cwd === null) return ''
  for (const name of ['AGENTS.override.md', 'AGENTS.md']) {
    try {
      const content = readScopedText(workspacePath(host, cwd, name))
      return content.trim() ? `## Project ${name}\n${content}` : ''
    } catch (error) {
      // An unreadable override must never redirect prompt assembly to an external file.
      if (!isMissing(error)) return ''
    }
  }
  return ''
}

function capabilities(cwd: string | null, tools: ReadonlySet<string>, primaryMain: boolean): string {
  const guide = ['## Active capabilities']
  if (cwd === null) {
    guide.push('No workspace directory is attached. If the user asks to work with local files or commands, suggest selecting a folder in the composer.')
  } else {
    const active = WORKSPACE_NATIVE_TOOLS.filter(tool => tools.has(tool))
    guide.push(`Attached workspace: ${JSON.stringify(cwd)}.`)
    if (active.length > 0) guide.push(`Available workspace tools: ${active.join(', ')}. File changes and Bash commands require owner approval.`)
  }
  if (tools.has('exodus_ui')) {
    guide.push('Use exodus_ui when a structured visual adds value. Supported items include metric_cards, table, chart, comparison, document_preview, source_excerpt, and action_input. Insert {{ui:<key>}} in your Markdown for each item you want displayed.')
  }
  if (tools.has(EXODUS_MEMORY_RECALL_TOOL_NAME)) guide.push('Use exodus_memory_recall to retrieve relevant authorized memory.')
  if (tools.has(EXODUS_MEMORY_OPEN_SOURCE_TOOL_NAME)) guide.push('Use exodus_memory_open_source to inspect an authorized source behind a memory.')
  if (tools.has(CHARTER_READ)) guide.push('Use exodus_charter_read for Shared or your own Bot AGENTS.md.')
  if (tools.has(CHARTER_WRITE)) guide.push('Use exodus_charter_write to propose charter changes for owner approval.')
  if (primaryMain && tools.has('exodus_create_bots')) guide.push('When the user asks to create Bots, use exodus_create_bots to propose their names and models for owner approval.')
  return guide.join('\n')
}

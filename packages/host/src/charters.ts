import { fsyncSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { botId as typedBotId, type CharterDocumentView, type HostCommandRequests } from '@exodus/protocol'
import { managedBindingBySession } from './bindings.ts'
import { denied, invalid, versionConflict } from './errors.ts'
import { getBot, requireActiveBot } from './identity.ts'
import { requireOwnerApproval } from './native-owner-approval.ts'
import type { ExodusHost } from './plugin.ts'
import { isMissing, readScopedText, replaceScopedText, withScopedFile } from './scoped-files.ts'
import type { HostStore } from './store.ts'

export const CHARTER_READ = 'exodus_charter_read'
export const CHARTER_WRITE = 'exodus_charter_write'
export const CHARTER_TOOLS = [CHARTER_READ, CHARTER_WRITE] as const

const MAX_CHARTER_BYTES = 64 * 1024
type CharterScope = Pick<CharterDocumentView, 'scope' | 'botId'> & { key: string, path: string | null }
type CharterRow = { content: string, version: number, updated_at: number | null }
type CharterRequest = { readonly botId?: string | null }

function charterRoot(store: HostStore): string | null {
  return store.databasePath === ':memory:' ? null : join(dirname(resolve(store.databasePath)), 'charters')
}

function target(store: HostStore, botId: string | null): CharterScope {
  const root = charterRoot(store)
  if (botId === null) return { scope: 'shared', botId, key: 'shared', path: root === null ? null : join(root, 'AGENTS.md') }
  if (botId.length === 0 || botId === '.' || botId.includes('..') || /[/\\\0]/.test(botId)) {
    throw invalid('charter Bot ID must be a safe path segment')
  }
  return { scope: 'bot', botId: typedBotId(botId), key: `bot:${botId}`, path: root === null ? null : join(root, 'bots', botId, 'AGENTS.md') }
}

function getScope(store: HostStore, req: CharterRequest): CharterScope {
  const scope = target(store, req.botId ?? null)
  if (scope.botId !== null && getBot(store, scope.botId).lifecycleState === 'deleted_tombstone') {
    throw denied('deleted Bot charter is unavailable')
  }
  return scope
}

function view(scope: CharterScope, row: CharterRow): CharterDocumentView {
  return { scope: scope.scope, botId: scope.botId, content: row.content, version: row.version, updatedAt: row.updated_at }
}

function persist(store: HostStore, scope: CharterScope, content: string, version: number): CharterRow {
  const updated_at = Date.now()
  store.db.prepare(`INSERT INTO charter_documents (scope_key, scope_kind, bot_id, content, version, updated_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(scope_key) DO UPDATE
    SET content = excluded.content, version = excluded.version, updated_at = excluded.updated_at`)
    .run(scope.key, scope.scope, scope.botId, content, version, updated_at)
  store.appendEvent('charter/updated', { scope: scope.scope, botId: scope.botId, version })
  return { content, version, updated_at }
}

function storedCharter(store: HostStore, scope: CharterScope): CharterRow {
  return store.db.prepare('SELECT content, version, updated_at FROM charter_documents WHERE scope_key = ?')
    .get(scope.key) as CharterRow | undefined ?? { content: '', version: 0, updated_at: null }
}

function currentCharter(store: HostStore, scope: CharterScope): CharterRow {
  const row = storedCharter(store, scope)
  if (scope.path === null) return row
  let disk = ''
  try { disk = readScopedText(scope.path, MAX_CHARTER_BYTES) } catch (error) {
    if (!isMissing(error)) throw error
  }
  if (disk === row.content) return row
  // External edits and a rename that survived a rolled-back DB transaction both
  // advance the version before an editor can overwrite the bytes.
  return store.transact(() => persist(store, scope, disk, row.version + 1))
}

export function readCharter(host: Pick<ExodusHost, 'store'>, req: CharterRequest): CharterDocumentView {
  const scope = getScope(host.store, req)
  return view(scope, currentCharter(host.store, scope))
}

export function saveCharter(host: Pick<ExodusHost, 'store'>, req: Omit<HostCommandRequests['saveCharter'], 'botId'> & CharterRequest): CharterDocumentView {
  const { store } = host
  const scope = getScope(store, req)
  if (Buffer.byteLength(req.content) > MAX_CHARTER_BYTES || req.content.includes('\0')
    || Buffer.from(req.content, 'utf8').toString('utf8') !== req.content) {
    throw invalid(`charter must be valid UTF-8 text of at most ${MAX_CHARTER_BYTES} bytes`)
  }
  currentCharter(store, scope)
  return store.transact(() => {
    const current = storedCharter(store, scope)
    if (req.expectedVersion !== null && req.expectedVersion !== current.version) {
      throw versionConflict('charter', req.expectedVersion, current.version)
    }
    const next = persist(store, scope, req.content, current.version + 1)
    if (scope.path !== null) {
      withScopedFile(scope.path, (path, fd) => replaceScopedText(path, fd, req.content), true)
    }
    return view(scope, next)
  })
}

export function purgeBotCharterFile(store: HostStore, botId: string): void {
  const { path } = target(store, botId)
  if (path === null) return
  try {
    withScopedFile(path, (anchored, parentFd) => {
      unlinkSync(anchored)
      fsyncSync(parentFd)
    })
  } catch (error) {
    if (!isMissing(error)) throw error
  }
}

function callerScope(host: ExodusHost, exec: ToolRunContext, scope: string): CharterRequest {
  const id = exec.agent?.session.id
  const binding = id === undefined ? undefined : managedBindingBySession(host.store, id)
  if (binding?.status !== 'active' || binding.kind === 'ephemeral_worker' || binding.botId === null) {
    throw denied('charters require an active persistent Bot binding')
  }
  requireActiveBot(host.store, binding.botId)
  return { botId: scope === 'shared' ? null : binding.botId }
}

export function mountCharterTools(ctx: Context, host: ExodusHost): () => void {
  const scope = { type: 'string', enum: ['shared', 'bot'], required: true } as const
  const output = { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] } as const
  const when = ({ agent }: { agent: Agent }) => {
    const binding = managedBindingBySession(host.store, agent.session.id)
    return binding?.status === 'active' && binding.kind !== 'ephemeral_worker' && binding.botId !== null
  }
  const unRead = ctx.tools.register(defineTool({
    name: CHARTER_READ,
    description: 'Read the shared charter or this Bot’s own AGENTS.md charter.',
    parameters: { scope },
    output,
    async execute(args, exec) {
      return JSON.stringify(readCharter(host, callerScope(host, exec, args.scope)))
    },
  }), { when })
  const unWrite = ctx.tools.register(defineTool({
    name: CHARTER_WRITE,
    description: 'Propose an update to the shared charter or this Bot’s own AGENTS.md charter for owner approval.',
    parameters: { scope, content: { type: 'string', required: true }, summary: { type: 'string' } },
    output,
    async execute(args, exec) {
      const request = callerScope(host, exec, args.scope)
      const before = readCharter(host, request)
      const label = before.botId === null ? 'shared' : `Bot ${JSON.stringify(getBot(host.store, before.botId).name)}`
      const summary = args.summary?.slice(0, 500).trim()
      await requireOwnerApproval(ctx, exec, `Update ${label} AGENTS.md (${Buffer.byteLength(args.content)} bytes)${summary ? ` — ${summary}` : ''}`)
      callerScope(host, exec, args.scope)
      return JSON.stringify(saveCharter(host, { ...request, content: args.content, expectedVersion: before.version }))
    },
  }), { when })
  return () => { unWrite(); unRead() }
}

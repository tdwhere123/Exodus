import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  RICH_UI_ACTION_SCHEMA_VERSION,
  RICH_UI_TOOL_NAME,
  parseRichUiToolArgs,
  type RichUiDegradeReason,
  type RichUiItemInput,
  type SessionBinding,
  type WorkAudienceScope,
} from '@exodus/protocol'
import { bindingBySession } from './bindings.ts'
import { digestStableJson } from './digest.ts'
import { denied } from './errors.ts'
import { requireActiveBot } from './identity.ts'
import type { ExodusHost } from './plugin.ts'
import {
  resolveDocumentPreviewSource,
  resolveRichUiSource,
  type ResolvedRichUiDataset,
} from './rich-ui-datasets.ts'
import { attachRichUiRuntime, type RichUiRuntime } from './rich-ui-schema.ts'
import { requireActiveRoom, requireActiveRoomMember } from './rooms.ts'
import type { HostStore } from './store.ts'
import { turnSnapshot } from './turn-bindings.ts'
import { getWorkItem } from './work-items.ts'

export type RichUiToolResult = {
  viewId: string
  actionSchemaVersion: number
  items: {
    key: string
    itemId: string
    status: 'ready' | 'degraded'
    degradedReason: string | null
  }[]
}

export type RichUiToolExecContext = {
  readonly callId?: string | undefined
  readonly agent?: { readonly session: { readonly id: string } } | undefined
}

type PreparedItem = {
  readonly itemId: string
  readonly ord: number
  readonly key: string
  readonly type: RichUiItemInput['type']
  readonly componentVersion: number
  readonly title: string | null
  readonly status: 'ready' | 'degraded'
  readonly degradedReason: RichUiDegradeReason | null
  readonly params: Record<string, unknown>
  readonly fields: RichUiItemInput['fields'] | null
  readonly dataset: ResolvedRichUiDataset | null
}

type AdmittedCaller = {
  readonly binding: SessionBinding
  readonly authorBotId: string
  readonly routeBindingId: string
  readonly workItemId: string | null
  readonly audience: WorkAudienceScope
  readonly turn: number | null
  readonly frozenCwd: string | null
}

export function mountRichUiTool(ctx: Context, host: ExodusHost): () => void {
  const runtime: RichUiRuntime = {
    native: host.native,
    workspaceRoot: () => host.config.workspaceRoot,
  }
  attachRichUiRuntime(host.store, runtime)
  return ctx.tools.register(defineTool({
    name: RICH_UI_TOOL_NAME,
    description: 'Render controlled whitelist rich UI items (tables, charts, metrics, comparisons, excerpts, inputs, document previews) bound to Host-verified datasets and frozen author routes.',
    parameters: {
      items: {
        type: 'array',
        required: true,
        items: { type: 'json' },
        description: 'Ordered flat list of 1..8 controlled rich UI item specs.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          viewId: { type: 'string', required: true },
          actionSchemaVersion: { type: 'integer', required: true },
          items: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', required: true },
                itemId: { type: 'string', required: true },
                status: { type: 'string', enum: ['ready', 'degraded'], required: true },
                degradedReason: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({
        viewId: value.viewId,
        actionSchemaVersion: value.actionSchemaVersion,
      }),
    },
    async execute(args, exec) {
      return executeRichUiTool(host.store, runtime, args, {
        callId: typeof exec.callId === 'string' ? exec.callId : undefined,
        agent: exec.agent,
      })
    },
  }))
}

export async function executeRichUiTool(
  store: HostStore,
  runtime: RichUiRuntime,
  rawArgs: unknown,
  exec: RichUiToolExecContext,
): Promise<RichUiToolResult> {
  const admitted = admitToolCaller(store, runtime, exec)
  // Strict whole-batch validation before any disk read or DB write.
  const parsed = parseRichUiToolArgs(rawArgs)
  const sessionId = admitted.binding.dshSessionId
  const callId = exec.callId && exec.callId.length > 0
    ? exec.callId
    : `hash:${createHash('sha256').update(`${sessionId}:${admitted.turn ?? 'none'}:${digestStableJson(parsed)}`).digest('hex')}`

  const existingBefore = loadExistingToolResult(store, sessionId, callId)
  if (existingBefore !== undefined) return existingBefore

  const workspaceRoot = runtime.workspaceRoot()
  const prepared = parsed.items.map((item, ord) => prepareItem(workspaceRoot, admitted.frozenCwd, item, ord))
  const callSeq = await findCallSeq(runtime, sessionId, callId)

  return store.transact(() => {
    const existing = loadExistingToolResult(store, sessionId, callId)
    if (existing !== undefined) return existing
    const viewId = randomUUID()
    const now = Date.now()
    store.db.prepare(`
      INSERT INTO rich_ui_views (
        view_id, dsh_session_id, binding_id, call_id, turn, author_bot_id, work_item_id,
        route_binding_id, audience_json, action_schema_version, anchor_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      viewId, sessionId, admitted.binding.bindingId, callId, admitted.turn,
      admitted.authorBotId, admitted.workItemId, admitted.routeBindingId,
      JSON.stringify(admitted.audience), RICH_UI_ACTION_SCHEMA_VERSION,
      JSON.stringify({ messageIds: [], roomMessageId: null, callSeq }), now,
    )
    const insertItem = store.db.prepare(`
      INSERT INTO rich_ui_items (
        view_id, item_id, ord, key, type, component_version, title, status,
        degraded_reason, params_json, fields_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const insertDataset = store.db.prepare(`
      INSERT INTO rich_ui_datasets (
        dataset_id, view_id, item_id, source_kind, contained_path, inline_json,
        format, source_version, byte_size, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    for (const item of prepared) {
      insertItem.run(
        viewId, item.itemId, item.ord, item.key, item.type, item.componentVersion,
        item.title, item.status, item.degradedReason, JSON.stringify(item.params),
        item.fields === null ? null : JSON.stringify(item.fields),
      )
      if (item.dataset !== null) {
        const storedJson = item.dataset.sourceKind === 'inline'
          ? item.dataset.inlineJson
          : JSON.stringify({
            displayName: item.dataset.displayName,
            columns: item.dataset.columns,
            rowCount: item.dataset.rowCount,
          })
        insertDataset.run(
          randomUUID(), viewId, item.itemId, item.dataset.sourceKind,
          item.dataset.containedPath, storedJson, item.dataset.format,
          item.dataset.sourceVersion, item.dataset.byteSize, now,
        )
      }
    }
    return {
      viewId,
      actionSchemaVersion: RICH_UI_ACTION_SCHEMA_VERSION,
      items: prepared.map(item => ({
        key: item.key,
        itemId: item.itemId,
        status: item.status,
        degradedReason: item.degradedReason,
      })),
    }
  })
}

function admitToolCaller(store: HostStore, runtime: RichUiRuntime, exec: RichUiToolExecContext): AdmittedCaller {
  const sessionId = exec.agent?.session.id
  if (!sessionId) throw denied('exodus_ui requires a live native Agent session')
  const binding = bindingBySession(store, sessionId)
  if (binding === undefined || binding.status !== 'active') throw denied('exodus_ui requires an active session binding')
  const turn = runtime.native.currentTurn(sessionId)
  const snapshot = turn !== null ? turnSnapshot(store, sessionId, turn) : undefined
  const frozenCwd = snapshot === undefined ? binding.cwd : snapshot.cwd

  if (binding.kind === 'ephemeral_worker') {
    if (binding.workItemId === null) throw denied('ephemeral worker binding requires a WorkItem')
    const workItem = getWorkItem(store, binding.workItemId)
    requireActiveBot(store, workItem.ownerBotId)
    return {
      binding,
      authorBotId: workItem.ownerBotId,
      routeBindingId: workItem.originBindingId,
      workItemId: workItem.workItemId,
      audience: workItem.audienceScope,
      turn,
      frozenCwd,
    }
  }

  if (binding.botId === null) throw denied('binding is missing author botId')
  requireActiveBot(store, binding.botId)

  if (binding.kind === 'room_member') {
    if (binding.roomId === null) throw denied('room_member binding is missing roomId')
    requireActiveRoom(store, binding.roomId)
    requireActiveRoomMember(store, binding.roomId, binding.botId)
    const restrictedTurn = turn !== null && store.db.prepare(`
      SELECT 1 FROM turn_bindings t JOIN rich_ui_actions a ON a.request_id = t.request_id
      WHERE t.dsh_session_id = ? AND t.turn = ? AND a.audience_kind != 'room_shared'
    `).get(sessionId, turn) !== undefined
    let audience: WorkAudienceScope
    if (restrictedTurn) {
      audience = { kind: 'bot_private', roomId: null, allowedBotIds: [binding.botId] }
    } else if (binding.workItemId !== null) {
      audience = getWorkItem(store, binding.workItemId).audienceScope
    } else {
      const members = store.db.prepare(
        `SELECT bot_id FROM room_members WHERE room_id = ? AND status = 'active' ORDER BY bot_id ASC`,
      ).all(binding.roomId) as { bot_id: string }[]
      audience = { kind: 'room_shared', roomId: binding.roomId, allowedBotIds: members.map(m => m.bot_id) }
    }
    return {
      binding,
      authorBotId: binding.botId,
      routeBindingId: binding.bindingId,
      workItemId: binding.workItemId,
      audience,
      turn,
      frozenCwd,
    }
  }

  const audience: WorkAudienceScope = binding.workItemId !== null
    ? getWorkItem(store, binding.workItemId).audienceScope
    : { kind: 'bot_private', roomId: null, allowedBotIds: [binding.botId] }
  return {
    binding,
    authorBotId: binding.botId,
    routeBindingId: binding.bindingId,
    workItemId: binding.workItemId,
    audience,
    turn,
    frozenCwd,
  }
}

function prepareItem(
  workspaceRoot: string | undefined,
  frozenCwd: string | null,
  item: RichUiItemInput,
  ord: number,
): PreparedItem {
  const itemId = randomUUID()
  const baseParams = stripPathParam(item.params as Record<string, unknown>)

  if (item.type === 'document_preview') {
    const resolved = resolveDocumentPreviewSource(workspaceRoot, frozenCwd, item.params.path)
    if (resolved.status === 'degraded') {
      return {
        itemId, ord, key: item.key, type: item.type, componentVersion: item.componentVersion,
        title: item.title ?? null, status: 'degraded', degradedReason: resolved.reason,
        params: baseParams, fields: item.fields ?? null, dataset: null,
      }
    }
    return {
      itemId, ord, key: item.key, type: item.type, componentVersion: item.componentVersion,
      title: item.title ?? null, status: 'ready', degradedReason: null,
      params: { ...baseParams, displayName: resolved.dataset.displayName },
      fields: item.fields ?? null, dataset: resolved.dataset,
    }
  }

  if (item.source !== undefined) {
    const resolved = resolveRichUiSource(workspaceRoot, frozenCwd, item.source, item.fields)
    if (resolved.status === 'degraded') {
      return {
        itemId, ord, key: item.key, type: item.type, componentVersion: item.componentVersion,
        title: item.title ?? null, status: 'degraded', degradedReason: resolved.reason,
        params: baseParams, fields: item.fields ?? null, dataset: null,
      }
    }
    return {
      itemId, ord, key: item.key, type: item.type, componentVersion: item.componentVersion,
      title: item.title ?? null, status: 'ready', degradedReason: null,
      params: baseParams, fields: item.fields ?? null, dataset: resolved.dataset,
    }
  }

  return {
    itemId, ord, key: item.key, type: item.type, componentVersion: item.componentVersion,
    title: item.title ?? null, status: 'ready', degradedReason: null,
    params: baseParams, fields: item.fields ?? null, dataset: null,
  }
}

function stripPathParam(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (k !== 'path') out[k] = v
  }
  return out
}

function loadExistingToolResult(store: HostStore, sessionId: string, callId: string): RichUiToolResult | undefined {
  const view = store.db.prepare(
    'SELECT view_id, action_schema_version FROM rich_ui_views WHERE dsh_session_id = ? AND call_id = ?',
  ).get(sessionId, callId) as { view_id: string, action_schema_version: number } | undefined
  if (view === undefined) return undefined
  const items = store.db.prepare(
    'SELECT key, item_id, status, degraded_reason FROM rich_ui_items WHERE view_id = ? ORDER BY ord ASC',
  ).all(view.view_id) as { key: string, item_id: string, status: 'ready' | 'degraded', degraded_reason: string | null }[]
  return {
    viewId: view.view_id,
    actionSchemaVersion: view.action_schema_version,
    items: items.map(item => ({
      key: item.key,
      itemId: item.item_id,
      status: item.status,
      degradedReason: item.degraded_reason,
    })),
  }
}

async function findCallSeq(runtime: RichUiRuntime, sessionId: string, callId: string): Promise<number | null> {
  try {
    const events = await runtime.native.readSessionEvents(sessionId)
    const callEvent = events.find(ev => ev.type === 'tool/call' && ev.data.callId === callId)
    return callEvent?.seq ?? null
  } catch {
    return null
  }
}

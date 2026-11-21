import type { BotId, MemoryRef, RoomId, SourceRef } from './ids.ts'
import { parseSurfaceCompleteness, type SurfaceCompleteness } from './surface-result.ts'
import {
  booleanCheck,
  list,
  literal,
  nonEmptyString,
  nonNegInt,
  nullable,
  object,
  oneOf,
  shape,
  textString,
  typedParser,
  variant,
} from './validation.ts'

export type GraphNodeView = {
  readonly memoryRef: MemoryRef
  readonly label: string
  readonly updatedAt: number | null
  readonly layer: 'source' | 'cognition' | null
  readonly group: 'user_stated' | 'bot_understanding' | 'shared_knowledge' | null
}

export type RelationEdgeView = {
  readonly from: MemoryRef
  readonly to: MemoryRef
  readonly kind: string
  readonly edgeClass: 'assertion' | 'path_projection' | 'exploratory'
  readonly evidenceCount: number | null
}

export type GraphSlice = {
  readonly nodes: readonly GraphNodeView[]
  readonly edges: readonly RelationEdgeView[]
  readonly focus: MemoryRef | null
  readonly continuation: string | null
  readonly completeness: SurfaceCompleteness
  readonly grantVersion: number | null
}

export type ExodusMessageSourceView = {
  readonly kind: 'exodus_message'
  readonly sourceRef: SourceRef
  readonly messageId: string
  readonly location: { readonly kind: 'bot'; readonly botId: BotId } | { readonly kind: 'room'; readonly roomId: RoomId }
  readonly excerpt: string
  readonly author?:
    | { readonly kind: 'user' }
    | { readonly kind: 'bot'; readonly botId: BotId; readonly botName?: string }
    | { readonly kind: 'worker'; readonly workItemId: string; readonly publisherBotId: BotId }
    | { readonly kind: 'deleted_bot_tombstone'; readonly name: 'Deleted' }
}

export type ExternalSourceView = {
  readonly kind: 'external'
  readonly sourceRef: SourceRef
  readonly origin: string
  readonly originalPath: string | null
  readonly available: boolean
  readonly excerpt: string
}

export type SourceView = ExodusMessageSourceView | ExternalSourceView

export const parseGraphNodeView = typedParser<GraphNodeView>(shape({
  memoryRef: nonEmptyString,
  label: textString,
  updatedAt: nullable(nonNegInt),
  layer: nullable(oneOf(['source', 'cognition'], 'graph node layer')),
  group: nullable(oneOf(['user_stated', 'bot_understanding', 'shared_knowledge'], 'graph node group')),
}))

export const parseRelationEdgeView = typedParser<RelationEdgeView>(shape({
  from: nonEmptyString,
  to: nonEmptyString,
  kind: nonEmptyString,
  edgeClass: oneOf(['assertion', 'path_projection', 'exploratory'], 'graph edge class'),
  evidenceCount: nullable(nonNegInt),
}))

export const parseGraphSlice = typedParser<GraphSlice>(shape({
  nodes: list(parseGraphNodeView),
  edges: list(parseRelationEdgeView),
  focus: nullable(nonEmptyString),
  continuation: nullable(nonEmptyString),
  completeness: parseSurfaceCompleteness,
  grantVersion: nullable(nonNegInt),
}))

const exodusSource = shape({
  kind: literal('exodus_message'),
  sourceRef: nonEmptyString,
  messageId: nonEmptyString,
  location: variant('kind', {
    bot: shape({ kind: literal('bot'), botId: nonEmptyString }),
    room: shape({ kind: literal('room'), roomId: nonEmptyString }),
  }, 'message source location'),
  excerpt: textString,
}, {
  author: variant('kind', {
    user: shape({ kind: literal('user') }),
    bot: shape({ kind: literal('bot'), botId: nonEmptyString }, { botName: textString }),
    worker: shape({ kind: literal('worker'), workItemId: nonEmptyString, publisherBotId: nonEmptyString }),
    deleted_bot_tombstone: shape({ kind: literal('deleted_bot_tombstone'), name: literal('Deleted') }),
  }, 'source author'),
})

export const parseExternalSourceView = typedParser<ExternalSourceView>(shape({
  kind: literal('external'),
  sourceRef: nonEmptyString,
  origin: nonEmptyString,
  originalPath: nullable(nonEmptyString),
  available: booleanCheck,
  excerpt: textString,
}))

export function parseSourceView(value: unknown): SourceView {
  const item = object(value)
  if (item.kind === 'exodus_message') {
    exodusSource(value)
    return value as SourceView
  }
  if (item.kind === 'external') {
    return parseExternalSourceView(value)
  }
  throw new Error('source view kind must be exodus_message or external')
}

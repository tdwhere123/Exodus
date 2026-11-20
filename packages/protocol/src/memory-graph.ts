import type { MemoryRef, SourceRef } from './ids.ts'
import { parseSurfaceCompleteness, type SurfaceCompleteness } from './surface-result.ts'
import {
  booleanCheck,
  list,
  literal,
  nonEmptyString,
  nonNegInt,
  nullable,
  object,
  shape,
  textString,
  typedParser,
} from './validation.ts'

export type GraphNodeView = {
  readonly memoryRef: MemoryRef
  readonly label: string
  readonly updatedAt: number | null
}

export type RelationEdgeView = {
  readonly from: MemoryRef
  readonly to: MemoryRef
  readonly kind: string
  readonly evidenceCount: number | null
}

export type GraphSlice = {
  readonly nodes: readonly GraphNodeView[]
  readonly edges: readonly RelationEdgeView[]
  readonly focus: MemoryRef | null
  readonly continuation: string | null
  readonly completeness: SurfaceCompleteness
}

export type ExodusMessageSourceView = {
  readonly kind: 'exodus_message'
  readonly sourceRef: SourceRef
  readonly messageId: string
  readonly excerpt: string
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
}))

export const parseRelationEdgeView = typedParser<RelationEdgeView>(shape({
  from: nonEmptyString,
  to: nonEmptyString,
  kind: nonEmptyString,
  evidenceCount: nullable(nonNegInt),
}))

export const parseGraphSlice = typedParser<GraphSlice>(shape({
  nodes: list(parseGraphNodeView),
  edges: list(parseRelationEdgeView),
  focus: nullable(nonEmptyString),
  continuation: nullable(nonEmptyString),
  completeness: parseSurfaceCompleteness,
}))

const exodusSource = shape({
  kind: literal('exodus_message'),
  sourceRef: nonEmptyString,
  messageId: nonEmptyString,
  excerpt: textString,
})

const externalSource = shape({
  kind: literal('external'),
  sourceRef: nonEmptyString,
  origin: nonEmptyString,
  originalPath: nullable(nonEmptyString),
  available: booleanCheck,
  excerpt: textString,
})

export function parseSourceView(value: unknown): SourceView {
  const item = object(value)
  if (item.kind === 'exodus_message') {
    exodusSource(value)
    return value as SourceView
  }
  if (item.kind === 'external') {
    externalSource(value)
    return value as SourceView
  }
  throw new Error('source view kind must be exodus_message or external')
}

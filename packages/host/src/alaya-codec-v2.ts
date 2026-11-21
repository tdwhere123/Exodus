import { memoryRef, type GovernanceStatusView, type MemoryRef, type RelationEdgeView } from '@exodus/protocol'
import type { AlayaGraphNeighborRaw } from './alaya-ports.ts'

export type SourceDisclosureTuple = readonly [
  version: 1,
  materialKind: 'original_body' | 'retained_excerpt' | 'retained_gist' | 'interpretation' | 'canonical_projection' | 'unknown',
  sourceBinding: 'checked_record' | 'unbound',
  sourceRepresentation: Readonly<Record<string, unknown>> | null,
  evaluatedAsOf: string,
  sourceTime: Readonly<Record<string, unknown>> | null,
  validity: Readonly<Record<string, unknown>>,
  temporalState: 'before_start' | 'within_interval' | 'at_or_after_end' | 'unknown',
  proofUse: Readonly<Record<string, unknown>>,
]

export class AlayaProtocolError extends Error {
  constructor(
    readonly reason: 'version_mismatch' | 'transport_error',
    message: string,
  ) {
    super(message)
    this.name = 'AlayaProtocolError'
  }
}

const MATERIAL_KINDS = new Set([
  'original_body',
  'retained_excerpt',
  'retained_gist',
  'interpretation',
  'canonical_projection',
  'unknown',
])
const SOURCE_BINDINGS = new Set(['checked_record', 'unbound'])
const TEMPORAL_STATES = new Set(['before_start', 'within_interval', 'at_or_after_end', 'unknown'])
const DELTA_KEYS = new Set(['v', '1', '2', '3', '4', '5', '6', '7', '8'])

const ASSERTION_EDGE_KINDS = new Set([
  'supports',
  'derives_from',
  'contradicts',
  'supersedes',
  'exception_to',
  'incompatible_with',
])
const PATH_PROJECTION_EDGE_KINDS = new Set([
  'derived_from',
  'belongs_to',
  'references',
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function validateDisclosureTuple(raw: readonly unknown[]): SourceDisclosureTuple {
  if (raw.length !== 9) {
    throw new AlayaProtocolError('transport_error', `source_disclosure tuple expected length 9, got ${String(raw.length)}`)
  }
  if (raw[0] !== 1) {
    throw new AlayaProtocolError('version_mismatch', `unsupported source_disclosure tuple version: ${String(raw[0])}`)
  }
  if (typeof raw[1] !== 'string' || !MATERIAL_KINDS.has(raw[1])) {
    throw new AlayaProtocolError('transport_error', 'invalid source_disclosure material_kind')
  }
  if (typeof raw[2] !== 'string' || !SOURCE_BINDINGS.has(raw[2])) {
    throw new AlayaProtocolError('transport_error', 'invalid source_disclosure source_binding')
  }
  if (raw[3] !== null && !isPlainObject(raw[3])) {
    throw new AlayaProtocolError('transport_error', 'invalid source_disclosure source_representation')
  }
  if (typeof raw[4] !== 'string' || raw[4].trim().length === 0) {
    throw new AlayaProtocolError('transport_error', 'invalid source_disclosure evaluated_as_of')
  }
  if (raw[5] !== null && !isPlainObject(raw[5])) {
    throw new AlayaProtocolError('transport_error', 'invalid source_disclosure source_time')
  }
  if (!isPlainObject(raw[6])) {
    throw new AlayaProtocolError('transport_error', 'invalid source_disclosure validity')
  }
  if (typeof raw[7] !== 'string' || !TEMPORAL_STATES.has(raw[7])) {
    throw new AlayaProtocolError('transport_error', 'invalid source_disclosure temporal_state')
  }
  if (!isPlainObject(raw[8])) {
    throw new AlayaProtocolError('transport_error', 'invalid source_disclosure proof_use')
  }
  return Object.freeze([...raw]) as unknown as SourceDisclosureTuple
}

function decodeDeltaSlot(
  slot: Record<string, unknown>,
  anchor: SourceDisclosureTuple | undefined,
  disclosureCodec: string | undefined,
): SourceDisclosureTuple {
  if (disclosureCodec !== 'page_delta') {
    throw new AlayaProtocolError(
      'version_mismatch',
      `Codec v2 source_disclosure delta requires disclosure_codec === 'page_delta' (got "${String(disclosureCodec ?? 'unset')}")`,
    )
  }
  if (slot.v !== 2) {
    throw new AlayaProtocolError('version_mismatch', `unsupported source_disclosure delta version: ${String(slot.v)}`)
  }
  for (const key of Object.keys(slot)) {
    if (!DELTA_KEYS.has(key)) {
      throw new AlayaProtocolError('transport_error', `unexpected source_disclosure delta key "${key}"`)
    }
  }
  if (anchor === undefined) {
    throw new AlayaProtocolError(
      'transport_error',
      'source_disclosure Codec v2 delta cannot precede the base v1 9-tuple on the page',
    )
  }
  const reconstructed: unknown[] = [1]
  for (let index = 1; index <= 8; index++) {
    const key = String(index)
    const hasOverride = Object.hasOwn(slot, key) && slot[key] !== undefined
    reconstructed.push(hasOverride ? slot[key] : anchor[index])
  }
  return validateDisclosureTuple(reconstructed)
}

/**
 * Decodes a page of Alaya `source_disclosure` slots (Codec v1 9-tuples and Codec v2 `page_delta` objects).
 * Per protocol 44.0.0, delta slots are only valid when `disclosureCodec === 'page_delta'` and after
 * a preceding full v1 9-tuple on the same page.
 */
export function decodeSourceDisclosurePage(
  rows: readonly { readonly source_disclosure?: unknown }[],
  disclosureCodec: string | undefined,
): readonly (SourceDisclosureTuple | null)[] {
  let anchor: SourceDisclosureTuple | undefined
  const decoded: (SourceDisclosureTuple | null)[] = []
  for (const row of rows) {
    const slot = row.source_disclosure
    if (slot === undefined || slot === null) {
      decoded.push(null)
      continue
    }
    if (Array.isArray(slot)) {
      const tuple = validateDisclosureTuple(slot)
      anchor ??= tuple
      decoded.push(tuple)
      continue
    }
    if (isPlainObject(slot)) {
      const tuple = decodeDeltaSlot(slot, anchor, disclosureCodec)
      decoded.push(tuple)
      continue
    }
    throw new AlayaProtocolError('transport_error', 'source_disclosure slot must be a tuple or Codec v2 delta')
  }
  return decoded
}

export function classifyAlayaEdgeClass(edgeType: string): RelationEdgeView['edgeClass'] {
  if (ASSERTION_EDGE_KINDS.has(edgeType)) return 'assertion'
  if (PATH_PROJECTION_EDGE_KINDS.has(edgeType)) return 'path_projection'
  return 'exploratory'
}

export function mapAlayaEdgeToRelationEdge(
  focusMemoryRef: MemoryRef,
  raw: AlayaGraphNeighborRaw,
): RelationEdgeView {
  const neighborRef = memoryRef(raw.memoryId)
  return {
    from: raw.direction === 'outbound' ? focusMemoryRef : neighborRef,
    to: raw.direction === 'outbound' ? neighborRef : focusMemoryRef,
    kind: raw.edgeType,
    edgeClass: classifyAlayaEdgeClass(raw.edgeType),
    evidenceCount: null,
  }
}

export const GOVERNANCE_CAPABILITY_REASONS = Object.freeze({
  remember: 'user_seed signal emission does not materialize synchronous memory objects',
  manage_grants: 'audience grants are enforced by Exodus Host ACL',
})

export function governanceCapabilitiesView(memoryObject = true): GovernanceStatusView['capabilities'] {
  return {
    correct: { state: memoryObject ? 'available' : 'not_wired' },
    retire: { state: memoryObject ? 'available' : 'not_wired' },
    remember: { state: 'not_wired' },
    manage_grants: { state: 'not_wired' },
  }
}

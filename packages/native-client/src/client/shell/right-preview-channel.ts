import { useSyncExternalStore } from 'react'

/*
 * Window-event channel between inline conversation artifacts (Rich UI cards,
 * Companion outputs) and the Right Preview pane. Opening is a request the
 * panel may honour; the panel alone publishes which external preview key is
 * actually visible, so inline cards can show "previewing on the right" without
 * guessing from their own clicks.
 */

export const RIGHT_PREVIEW_OPEN_EVENT = 'exodus:open-right-preview'
export const RIGHT_PREVIEW_CLOSE_EVENT = 'exodus:close-right-preview'

export type RightPreviewKind = 'rich_ui' | 'markdown' | 'code'

export interface RightPreviewRequest {
  readonly key: string
  readonly title: string
  readonly subtitle?: string | undefined
  readonly kind: RightPreviewKind
  readonly content: string
}

export function isRightPreviewRequest(value: unknown): value is RightPreviewRequest {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  const validKind = candidate.kind === 'rich_ui' || candidate.kind === 'markdown' || candidate.kind === 'code'
  return typeof candidate.key === 'string'
    && candidate.key.trim().length > 0
    && typeof candidate.title === 'string'
    && candidate.title.trim().length > 0
    && validKind
    && typeof candidate.content === 'string'
    && (candidate.subtitle === undefined || typeof candidate.subtitle === 'string')
}

export function requestRightPreview(detail: RightPreviewRequest): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<RightPreviewRequest>(RIGHT_PREVIEW_OPEN_EVENT, { detail }))
}

export function requestCloseRightPreview(key: string): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<{ readonly key: string }>(RIGHT_PREVIEW_CLOSE_EVENT, { detail: { key } }))
}

let visibleKey: string | null = null
const listeners = new Set<() => void>()

/** Called only by the Right Preview pane when its visible external preview changes. */
export function publishVisibleRightPreview(key: string | null): void {
  if (visibleKey === key) return
  visibleKey = key
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useVisibleRightPreviewKey(): string | null {
  return useSyncExternalStore(subscribe, () => visibleKey, () => null)
}

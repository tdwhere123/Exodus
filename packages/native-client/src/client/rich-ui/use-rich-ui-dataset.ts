import { useCallback, useEffect, useRef, useState } from 'react'
import type { RichUiDatasetMeta, RichUiDegradeReason, RichUiScalar } from '@exodus/protocol'
import { useSurfaces } from '../data/surfaces.tsx'

export type RichUiDatasetState =
  | { readonly status: 'idle', readonly rows: readonly (readonly RichUiScalar[])[], readonly offset: number, readonly total: number | null, readonly nextOffset: number | null }
  | { readonly status: 'loading', readonly rows: readonly (readonly RichUiScalar[])[], readonly offset: number, readonly total: number | null, readonly nextOffset: number | null }
  | { readonly status: 'ok', readonly rows: readonly (readonly RichUiScalar[])[], readonly offset: number, readonly total: number | null, readonly nextOffset: number | null, readonly sourceVersion: string }
  | { readonly status: 'stale', readonly rows: readonly [], readonly currentSourceVersion: string | null }
  | { readonly status: 'denied', readonly rows: readonly [], readonly reason: RichUiDegradeReason }
  | { readonly status: 'error', readonly rows: readonly [], readonly message: string }

export function useRichUiDataset(
  viewId: string,
  itemId: string,
  dataset: RichUiDatasetMeta | null,
  pageSize = 20,
  enabled = true,
): {
  readonly state: RichUiDatasetState
  readonly pageSize: number
  readonly goNext: () => void
  readonly goPrev: () => void
  readonly reload: () => void
} {
  const { hostPort } = useSurfaces()
  const [offset, setOffset] = useState(0)
  const [reloadTick, setReloadTick] = useState(0)
  const [state, setState] = useState<RichUiDatasetState>({
    status: 'idle', rows: [], offset: 0, total: dataset?.rowCount ?? null, nextOffset: null,
  })
  const generationRef = useRef(0)

  const expectedVersion = dataset?.sourceVersion ?? null

  useEffect(() => {
    setOffset(0)
  }, [viewId, itemId, expectedVersion])

  useEffect(() => {
    if (!enabled || !dataset || !expectedVersion) {
      setState({ status: 'idle', rows: [], offset: 0, total: null, nextOffset: null })
      return
    }
    const gen = generationRef.current + 1
    generationRef.current = gen
    setState(prev => ({
      status: 'loading',
      rows: prev.status === 'ok' ? prev.rows : [],
      offset,
      total: dataset.rowCount,
      nextOffset: prev.status === 'ok' ? prev.nextOffset : null,
    }))

    void hostPort.request('richUiDataset', {
      viewId,
      itemId,
      offset,
      limit: pageSize,
      expectedSourceVersion: expectedVersion,
    }).then(
      page => {
        if (generationRef.current !== gen) return
        if (page.status === 'ok') {
          setState({
            status: 'ok',
            rows: page.rows,
            offset: page.offset,
            total: page.total,
            nextOffset: page.nextOffset,
            sourceVersion: page.sourceVersion,
          })
        } else if (page.status === 'stale') {
          // Drop cached rows immediately on version drift.
          setState({ status: 'stale', rows: [], currentSourceVersion: page.currentSourceVersion })
        } else {
          setState({ status: 'denied', rows: [], reason: page.reason })
        }
      },
      err => {
        if (generationRef.current !== gen) return
        setState({
          status: 'error',
          rows: [],
          message: err instanceof Error ? err.message : '数据加载失败',
        })
      },
    )
  }, [dataset, enabled, expectedVersion, hostPort, itemId, offset, pageSize, reloadTick, viewId])

  const goNext = useCallback(() => {
    if (state.status === 'ok' && state.nextOffset !== null) {
      setOffset(state.nextOffset)
    }
  }, [state])

  const goPrev = useCallback(() => {
    setOffset(prev => Math.max(0, prev - pageSize))
  }, [pageSize])

  const reload = useCallback(() => {
    setReloadTick(tick => tick + 1)
  }, [])

  return { state, pageSize, goNext, goPrev, reload }
}

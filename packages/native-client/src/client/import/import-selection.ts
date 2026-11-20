import type { ImportSelection, ImportSessionCandidate, ImportSessionKey } from '@exodus/protocol'

export type ImportSelectionState = {
  readonly selectedKeys: ReadonlySet<ImportSessionKey>
  readonly excludedKeys: ReadonlySet<ImportSessionKey>
  readonly collapsedProjects: ReadonlySet<string>
}

export type ProjectCheckState = 'checked' | 'unchecked' | 'indeterminate'

export function isSelectableCandidate(candidate: ImportSessionCandidate): boolean {
  return candidate.status !== 'unparseable' && candidate.status !== 'withdrawn'
}

export function isDefaultSelectedCandidate(candidate: ImportSessionCandidate): boolean {
  return candidate.status === 'new' || candidate.status === 'changed' || candidate.status === 'needs_confirmation'
}

export function createInitialSelectionState(candidates: readonly ImportSessionCandidate[]): ImportSelectionState {
  const selected = new Set<ImportSessionKey>()
  const excluded = new Set<ImportSessionKey>()
  for (const item of candidates) {
    if (!isSelectableCandidate(item)) continue
    if (isDefaultSelectedCandidate(item)) selected.add(item.sessionKey)
    else excluded.add(item.sessionKey)
  }
  return {
    selectedKeys: selected,
    excludedKeys: excluded,
    collapsedProjects: new Set<string>(),
  }
}

export function toggleSessionSelection(
  state: ImportSelectionState,
  sessionKey: ImportSessionKey,
): ImportSelectionState {
  const nextSelected = new Set(state.selectedKeys)
  const nextExcluded = new Set(state.excludedKeys)
  if (nextSelected.has(sessionKey)) {
    nextSelected.delete(sessionKey)
    nextExcluded.add(sessionKey)
  } else {
    nextExcluded.delete(sessionKey)
    nextSelected.add(sessionKey)
  }
  return {
    ...state,
    selectedKeys: nextSelected,
    excludedKeys: nextExcluded,
  }
}

/** Toggle all selectable sessions in a project; preserves selections outside the project. */
export function toggleProjectSelection(
  state: ImportSelectionState,
  projectCandidates: readonly ImportSessionCandidate[],
): ImportSelectionState {
  const selectable = projectCandidates.filter(isSelectableCandidate)
  if (selectable.length === 0) return state
  const allSelected = selectable.every(item => state.selectedKeys.has(item.sessionKey))
  const nextSelected = new Set(state.selectedKeys)
  const nextExcluded = new Set(state.excludedKeys)
  for (const item of selectable) {
    if (allSelected) {
      nextSelected.delete(item.sessionKey)
      nextExcluded.add(item.sessionKey)
    } else {
      nextExcluded.delete(item.sessionKey)
      nextSelected.add(item.sessionKey)
    }
  }
  return {
    ...state,
    selectedKeys: nextSelected,
    excludedKeys: nextExcluded,
  }
}

/** Batch-exclude only the currently filtered selectable keys without disturbing unselected/other items. */
export function excludeVisibleSessions(
  state: ImportSelectionState,
  visibleCandidates: readonly ImportSessionCandidate[],
): ImportSelectionState {
  const nextSelected = new Set(state.selectedKeys)
  const nextExcluded = new Set(state.excludedKeys)
  for (const item of visibleCandidates) {
    if (!isSelectableCandidate(item)) continue
    nextSelected.delete(item.sessionKey)
    nextExcluded.add(item.sessionKey)
  }
  return {
    ...state,
    selectedKeys: nextSelected,
    excludedKeys: nextExcluded,
  }
}

export function toggleProjectCollapsed(
  state: ImportSelectionState,
  projectLabel: string,
): ImportSelectionState {
  const next = new Set(state.collapsedProjects)
  if (next.has(projectLabel)) next.delete(projectLabel)
  else next.add(projectLabel)
  return { ...state, collapsedProjects: next }
}

export function projectCheckState(
  state: ImportSelectionState,
  projectCandidates: readonly ImportSessionCandidate[],
): ProjectCheckState {
  const selectable = projectCandidates.filter(isSelectableCandidate)
  if (selectable.length === 0) return 'unchecked'
  let count = 0
  for (const item of selectable) {
    if (state.selectedKeys.has(item.sessionKey)) count += 1
  }
  if (count === 0) return 'unchecked'
  if (count === selectable.length) return 'checked'
  return 'indeterminate'
}

export function toImportSelection(
  state: ImportSelectionState,
  allCandidates: readonly ImportSessionCandidate[],
): ImportSelection {
  const selectedSessionKeys: ImportSessionKey[] = []
  const excludedSessionKeys: ImportSessionKey[] = []
  for (const item of allCandidates) {
    if (!isSelectableCandidate(item)) continue
    if (state.selectedKeys.has(item.sessionKey)) selectedSessionKeys.push(item.sessionKey)
    else excludedSessionKeys.push(item.sessionKey)
  }
  return { selectedSessionKeys, excludedSessionKeys }
}

export type FrozenFileRef = {
  readonly path: string
  readonly version: string
}

export type FrozenSendSnapshot = {
  readonly workspaceRoot?: string | null
  readonly steerTargetTurn?: number
  readonly providerId: string
  readonly modelId: string
  /** Explicit effort, or null when the adapter default applies. */
  readonly effort: string | null
  /** Null when the accepted send has no workspace directory. */
  readonly cwd: string | null
  readonly fileRefs: readonly FrozenFileRef[]
  readonly bindingId: string
  /** Room coordinator role version when applicable; otherwise null. */
  readonly coordinatorRoleVersion: string | null
}

export function parseFrozenSendSnapshot(value: unknown): FrozenSendSnapshot {
  if (typeof value !== 'object' || value === null) throw new Error('frozen snapshot must be an object')
  const record = value as {
    workspaceRoot?: unknown
    steerTargetTurn?: unknown
    providerId?: unknown
    modelId?: unknown
    effort?: unknown
    cwd?: unknown
    fileRefs?: unknown
    bindingId?: unknown
    coordinatorRoleVersion?: unknown
  }
  if (typeof record.providerId !== 'string' || record.providerId.length === 0) {
    throw new Error('frozen snapshot requires providerId')
  }
  if (typeof record.modelId !== 'string' || record.modelId.length === 0) {
    throw new Error('frozen snapshot requires modelId')
  }
  if (record.effort !== null && (typeof record.effort !== 'string' || record.effort.length === 0)) {
    throw new Error('frozen snapshot effort must be a string or null')
  }
  if (record.cwd !== null && (typeof record.cwd !== 'string' || record.cwd.length === 0)) {
    throw new Error('frozen snapshot cwd must be a string or null')
  }
  if (typeof record.bindingId !== 'string' || record.bindingId.length === 0) {
    throw new Error('frozen snapshot requires bindingId')
  }
  if (record.coordinatorRoleVersion !== null
    && (typeof record.coordinatorRoleVersion !== 'string' || record.coordinatorRoleVersion.length === 0)) {
    throw new Error('frozen snapshot coordinatorRoleVersion must be a string or null')
  }
  if (!Array.isArray(record.fileRefs)) throw new Error('frozen snapshot fileRefs must be an array')
  if (record.workspaceRoot !== undefined && record.workspaceRoot !== null && (typeof record.workspaceRoot !== 'string' || !record.workspaceRoot)) throw new Error('workspaceRoot must be a string or null')
  if (record.steerTargetTurn !== undefined && (!Number.isSafeInteger(record.steerTargetTurn) || (record.steerTargetTurn as number) < 1)) throw new Error('Steer must target a positive Turn')
  return {
    ...(record.workspaceRoot === undefined ? {} : { workspaceRoot: record.workspaceRoot as string | null }),
    ...(record.steerTargetTurn === undefined ? {} : { steerTargetTurn: record.steerTargetTurn as number }),
    providerId: record.providerId,
    modelId: record.modelId,
    effort: record.effort,
    cwd: record.cwd,
    bindingId: record.bindingId,
    coordinatorRoleVersion: record.coordinatorRoleVersion,
    fileRefs: record.fileRefs.map(parseFrozenFileRef),
  }
}

function parseFrozenFileRef(value: unknown): FrozenFileRef {
  if (typeof value !== 'object' || value === null) throw new Error('file ref must be an object')
  const record = value as { path?: unknown, version?: unknown }
  if (typeof record.path !== 'string' || record.path.length === 0) throw new Error('file ref requires path')
  if (typeof record.version !== 'string' || record.version.length === 0) throw new Error('file ref requires version')
  return { path: record.path, version: record.version }
}

export function snapshotsMatchForSteer(
  queued: FrozenSendSnapshot,
  activeTurn: FrozenSendSnapshot,
): boolean {
  return queued.providerId === activeTurn.providerId
    && queued.modelId === activeTurn.modelId
    && queued.effort === activeTurn.effort
    && queued.cwd === activeTurn.cwd
}

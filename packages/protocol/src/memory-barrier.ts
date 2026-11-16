/** Fail-closed memory entry while Alaya is not connected. Never a successful empty set. */
export class MemoryUnavailableError extends Error {
  readonly code = 'memory_unavailable' as const

  constructor(operation: string) {
    super(`${operation} is unavailable: Alaya is not connected`)
    this.name = 'MemoryUnavailableError'
  }
}

export function refuseUnconnectedMemory(operation: string): never {
  throw new MemoryUnavailableError(operation)
}

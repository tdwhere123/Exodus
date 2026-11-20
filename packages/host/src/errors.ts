export class HostError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message)
    this.name = 'HostError'
  }
}

export function versionConflict(entity: string, expected: number, actual: number): HostError {
  return new HostError('version_conflict', `${entity} version ${expected} does not match ${actual}`, {
    expected,
    actual,
  })
}

export function payloadConflict(requestId: string): HostError {
  return new HostError('payload_conflict', `request "${requestId}" was already accepted with a different payload`, {
    requestId,
  })
}

export function notFound(entity: string, id: string): HostError {
  return new HostError('not_found', `${entity} "${id}" was not found`, { id })
}

export function denied(reason: string, details: Readonly<Record<string, unknown>> = {}): HostError {
  return new HostError('denied', reason, details)
}

export function invalid(reason: string, details: Readonly<Record<string, unknown>> = {}): HostError {
  return new HostError('invalid', reason, details)
}

export function notImplemented(command: string): HostError {
  return new HostError('not_implemented', `${command} is unavailable`)
}

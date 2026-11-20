export type Check = (value: unknown) => void

export function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('expected object')
  return value as Record<string, unknown>
}

export const nonEmptyString: Check = value => {
  if (typeof value !== 'string' || !value.trim()) throw new Error('expected nonempty string')
}

export const textString: Check = value => {
  if (typeof value !== 'string') throw new Error('expected text')
}

export const nonNegInt: Check = value => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('expected nonnegative integer')
  }
}

export const posInt: Check = value => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error('expected positive integer')
  }
}

export const booleanCheck: Check = value => {
  if (typeof value !== 'boolean') throw new Error('expected boolean')
}

export const nullable = (check: Check): Check => value => {
  if (value !== null) check(value)
}

export const list = (check: Check): Check => value => {
  if (!Array.isArray(value)) throw new Error('expected array')
  value.forEach(check)
}

export function shape(required: Record<string, Check>, optional: Record<string, Check> = {}): Check {
  return value => {
    const item = object(value)
    for (const key of Object.keys(item)) {
      if (!Object.hasOwn(required, key) && !Object.hasOwn(optional, key)) {
        throw new Error(`undeclared field ${key}`)
      }
    }
    for (const [key, check] of Object.entries(required)) check(item[key])
    for (const [key, check] of Object.entries(optional)) {
      if (item[key] !== undefined) check(item[key])
    }
  }
}

export type Check = (value: unknown) => void

export function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('expected object')
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) throw new Error('expected plain object')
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

export const finiteNumber: Check = value => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('expected finite number')
}

export const posFinite: Check = value => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error('expected positive finite number')
  }
}

export const nullable = (check: Check): Check => value => {
  if (value !== null) check(value)
}

export const list = (check: Check): Check => value => {
  if (!Array.isArray(value)) throw new Error('expected array')
  value.forEach(check)
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function oneOf<T extends string>(values: readonly T[], label: string): (value: unknown) => T {
  const allowed = new Set<string>(values)
  return value => {
    if (typeof value !== 'string' || !allowed.has(value)) throw new Error(`invalid ${label}`)
    return value as T
  }
}

export function stringMap(valueCheck: Check): Check {
  return value => {
    const item = object(value)
    for (const key of Object.keys(item)) {
      if (FORBIDDEN_KEYS.has(key) || !key.trim()) throw new Error(`invalid map key ${key}`)
      valueCheck(item[key])
    }
  }
}

export function literal(expected: string): Check {
  return value => {
    if (value !== expected) throw new Error(`expected ${expected}`)
  }
}

export function typedParser<T>(check: Check, assert?: (value: T) => void): (value: unknown) => T {
  return value => {
    check(value)
    const parsed = value as T
    assert?.(parsed)
    return parsed
  }
}

export function variant<T extends string>(
  key: string,
  variants: { readonly [K in T]: Check },
  label: string,
): Check {
  return value => {
    const item = object(value)
    const tag = item[key]
    if (typeof tag !== 'string' || !Object.hasOwn(variants, tag)) throw new Error(`invalid ${label}`)
    variants[tag as T](value)
  }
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

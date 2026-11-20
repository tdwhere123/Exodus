import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { denied, invalid } from './errors.ts'

export function containPath(workspaceRoot: string | undefined, target: string): string {
  const resolved = resolve(target)
  if (workspaceRoot === undefined) throw denied('no authorized workspace root is configured')
  const rootReal = realExisting(resolve(workspaceRoot)) ?? resolve(workspaceRoot)
  const targetReal = realExisting(resolved) ?? resolved
  const rel = relative(rootReal, targetReal)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw denied('path is outside the workspace root', { path: target })
  }
  return targetReal
}

export function resolveSendCwd(
  workspaceRoot: string | undefined,
  cwd: string | null,
): string | null {
  if (cwd === null || cwd.length === 0) return null
  const contained = containPath(workspaceRoot, cwd)
  let stat
  try {
    stat = lstatSync(contained)
  } catch {
    throw invalid(`workspace directory "${cwd}" is not readable`)
  }
  if (!stat.isDirectory()) throw invalid(`workspace directory "${cwd}" is not a directory`)
  return contained
}

export function resolveFileRefPath(
  workspaceRoot: string | undefined,
  cwd: string | null,
  filePath: string,
): string {
  if (!isAbsolute(filePath)) {
    if (cwd === null) throw invalid('relative file references require a workspace directory')
    return containPath(workspaceRoot, resolve(cwd, filePath))
  }
  return containPath(workspaceRoot, filePath)
}

function realExisting(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { denied, invalid } from './errors.ts'

export type WorkspaceRootsInput = string | readonly string[] | undefined

function normalizeWorkspaceRoots(workspaceRoots: WorkspaceRootsInput): string[] {
  if (workspaceRoots === undefined) return []
  const list = typeof workspaceRoots === 'string' ? [workspaceRoots] : workspaceRoots
  return list.filter(item => item.length > 0)
}

export function containPath(workspaceRoots: WorkspaceRootsInput, target: string): string {
  const resolved = resolve(target)
  const roots = normalizeWorkspaceRoots(workspaceRoots)
  if (roots.length === 0) throw denied('no authorized workspace root is configured')
  const targetReal = realExisting(resolved) ?? resolved
  for (const root of roots) {
    const rootReal = realExisting(resolve(root)) ?? resolve(root)
    const rel = relative(rootReal, targetReal)
    if (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) {
      return targetReal
    }
  }
  throw denied('path is outside the workspace root', { path: target })
}

export function resolveSendCwd(
  workspaceRoots: WorkspaceRootsInput,
  cwd: string | null,
): string | null {
  if (cwd === null || cwd.length === 0) return null
  const contained = containPath(workspaceRoots, cwd)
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
  workspaceRoots: WorkspaceRootsInput,
  cwd: string | null,
  filePath: string,
): string {
  if (!isAbsolute(filePath)) {
    if (cwd === null) throw invalid('relative file references require a workspace directory')
    return containPath(workspaceRoots, resolve(cwd, filePath))
  }
  return containPath(workspaceRoots, filePath)
}

function realExisting(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

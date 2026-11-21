import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { denied, invalid } from './errors.ts'
import { within } from './scoped-files.ts'

export type WorkspaceRootsInput = string | readonly string[] | undefined

function normalizeWorkspaceRoots(workspaceRoots: WorkspaceRootsInput): string[] {
  if (workspaceRoots === undefined) return []
  const list = typeof workspaceRoots === 'string' ? [workspaceRoots] : workspaceRoots
  return list.filter(item => item.length > 0)
}

function requireWorkspacePath(roots: WorkspaceRootsInput, path: string): void {
  if (!normalizeWorkspaceRoots(roots).some(root => within(resolve(root), path))) {
    throw denied('path is outside the workspace root', { path })
  }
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
  const directory = resolve(cwd)
  requireWorkspacePath(workspaceRoots, directory)
  return requireRealWorkspaceDirectory(directory)
}

export function requireRealWorkspaceDirectory(path: string): string {
  if (!isAbsolute(path) || path.includes('\0')) {
    throw invalid('cwd must be an absolute directory path')
  }
  const directory = resolve(path)
  let stat
  try {
    stat = lstatSync(directory)
  } catch {
    throw invalid(`workspace directory "${path}" is not readable`)
  }
  if (stat.isSymbolicLink()) throw denied(`workspace directory "${path}" cannot traverse symbolic links`)
  if (!stat.isDirectory()) throw invalid(`workspace directory "${path}" is not a directory`)
  if (realpathSync(directory) !== directory) throw denied(`workspace directory "${path}" cannot traverse symbolic links`)
  return directory
}

export function resolveFileRefPath(
  workspaceRoots: WorkspaceRootsInput,
  cwd: string | null,
  filePath: string,
): string {
  if (!isAbsolute(filePath) && cwd === null) throw invalid('relative file references require a workspace directory')
  const path = resolve(cwd ?? '/', filePath)
  requireWorkspacePath(workspaceRoots, path)
  const real = realExisting(path)
  if (real !== undefined && real !== path) {
    requireWorkspacePath(workspaceRoots, real)
    throw denied('file reference cannot traverse symbolic links')
  }
  return path
}

function realExisting(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

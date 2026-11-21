import { lstatSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type { AlayaWorkspaceId } from './alaya-ports.ts'

const unsafePathCharacters = /[\x00-\x1f\x7f;&|<>`$!()[\]{}*?'"\\]/

function installedBinary(path: string | undefined | null): string | null {
  if (!path || !isAbsolute(path) || unsafePathCharacters.test(path)) return null
  try {
    const resolved = realpathSync(path)
    const name = basename(resolved)
    return (name === 'alaya' || name === 'alaya.mjs') && !unsafePathCharacters.test(resolved)
      && statSync(resolved).isFile() ? resolved : null
  } catch { return null }
}

export function detectAlayaBinaryPath(configuredPath?: string | null): string | null {
  // An RPC caller can select an installation. The Host deployment supplies the
  // installation locations, since a filename alone cannot authenticate code.
  const installations = [
    process.env.EXODUS_ALAYA_BIN,
    '/opt/exodus-alaya-runtime/bin/alaya.mjs',
    join(homedir(), '.local', 'bin', 'alaya'),
    '/usr/local/bin/alaya',
    '/usr/bin/alaya',
  ].map(installedBinary).filter(path => path !== null)
  if (configuredPath == null) return installations[0] ?? null
  const configured = installedBinary(configuredPath)
  return configured !== null && installations.includes(configured) ? configured : null
}

function containedBy(path: string, parent: string): boolean {
  return path === parent || path.startsWith(parent + sep)
}

export function validateAlayaDataDir(path: string, hostDatabase: string | undefined): string {
  if (!isAbsolute(path) || unsafePathCharacters.test(path)) throw new Error('Alaya data directory must be an absolute path')
  const normalized = resolve(path)
  let ancestor = normalized
  const suffix: string[] = []
  while (lstatSync(ancestor, { throwIfNoEntry: false }) === undefined) {
    suffix.unshift(basename(ancestor))
    ancestor = dirname(ancestor)
  }
  const existing = realpathSync(ancestor)
  if (!statSync(existing).isDirectory()) throw new Error('Alaya data directory must be a directory')
  const canonical = join(existing, ...suffix)
  const homes = [resolve(homedir()), realpathSync(homedir())]
  if ([normalized, canonical].some(candidate => candidate === '/' || homes.includes(candidate)
    || ['/etc', '/usr', '/proc', '/sys', '/dev'].some(root => containedBy(candidate, root))
    || basename(candidate) === 'exodus.sqlite'
    || (hostDatabase && containedBy(hostDatabase, candidate)))) {
    throw new Error('Alaya data directory must be separate from system and Exodus Host data')
  }
  return canonical
}

export function alayaWorkspacePath(dataDir: string, workspaceId: AlayaWorkspaceId, imported = false): string {
  if (!/^exodus_(bot|room)_[a-zA-Z0-9_-]{1,160}$/.test(workspaceId)) throw new Error('invalid Alaya workspace identity')
  return join(checkedAlayaDirectory(dataDir, imported ? 'imported-workspaces' : 'workspaces'), workspaceId)
}

export function checkedAlayaDirectory(root: string, name: string): string {
  const rootStat = lstatSync(root, { throwIfNoEntry: false })
  if (rootStat !== undefined && (!rootStat.isDirectory() || realpathSync(root) !== root)) {
    throw new Error('Alaya runtime root changed after validation')
  }
  const path = join(root, name)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat !== undefined && !stat.isDirectory()) throw new Error('Alaya runtime path must be a real directory')
  if (stat !== undefined && realpathSync(path) !== path) throw new Error('Alaya runtime path must stay inside its data directory')
  return path
}

export function checkAlayaDatabase(directory: string): void {
  for (const name of ['alaya.db', 'alaya.db-wal', 'alaya.db-shm', 'alaya.db-journal']) {
    const stat = lstatSync(join(directory, name), { throwIfNoEntry: false })
    if (stat !== undefined && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Alaya database path is not a private regular file')
  }
}

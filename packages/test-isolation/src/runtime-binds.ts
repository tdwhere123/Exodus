import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve, relative, isAbsolute } from 'node:path'

export type NodeBind = {
  readonly executable: string
  readonly pathDir: string
}

export type AlayaBind = {
  readonly sourceRoot: string
  readonly sandboxBin: string
}

function failClosed(message: string): never {
  throw new Error(message)
}

function isBroadPrefix(prefix: string, hostHome: string): boolean {
  const home = realpathSync(hostHome)
  if (prefix === '/' || prefix === '/home' || prefix === '/usr' || prefix === home) return true
  return home.startsWith(`${prefix}/`)
}

/** Bind the Node executable only. Never promote a bin/ parent into $HOME. */
export function resolveNodeBind(execPath: string, hostHome: string): NodeBind {
  const executable = realpathSync(execPath)
  if (!existsSync(executable) || !statSync(executable).isFile()) {
    failClosed(`node executable is not a file: ${execPath}`)
  }
  const pathDir = dirname(executable)
  const maybePrefix = dirname(pathDir)
  if (isBroadPrefix(pathDir, hostHome) || isBroadPrefix(maybePrefix, hostHome)) {
    if (pathDir === '/usr/bin' || pathDir === '/bin') {
      return { executable, pathDir }
    }
  }
  if (executable.startsWith('/usr/') || executable.startsWith('/bin/')) {
    return { executable, pathDir }
  }
  if (isBroadPrefix(pathDir, hostHome)) {
    failClosed(`refusing to bind a home-wide node directory: ${pathDir}`)
  }
  return { executable, pathDir }
}

/** Only the active Node installation's headers (or system Node headers). */
export function resolveNodeHeaders(node: NodeBind): { source: string, target: string } {
  const prefix = dirname(node.pathDir)
  const target = resolve(prefix, 'include/node')
  const source = realpathSync(target)
  const rel = relative(prefix, source)
  const contained = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  if ((!contained && source !== '/usr/include/node') || !statSync(join(source, 'node_api.h')).isFile()) {
    failClosed('refusing headers outside the active Node installation')
  }
  return { source, target }
}

export function parentDirectories(absPath: string): string[] {
  const parents: string[] = []
  let current = dirname(absPath)
  while (current !== '/' && current !== '.') {
    parents.push(current)
    current = dirname(current)
  }
  return parents.reverse()
}

export function whichBwrap(): string {
  const direct = '/usr/bin/bwrap'
  if (existsSync(direct)) return direct
  failClosed('bwrap is required for Exodus test isolation')
}

export function nodePathEnv(pathDir: string): string {
  return `${pathDir}:/usr/bin:/bin`
}

/**
 * Resolve an optional read-only bind for the pinned sibling Alaya checkout when
 * present and commit-verified against `pins.json#alaya.commit`.
 */
export function resolveVerifiedAlayaBind(worktree: string, hostHome: string): AlayaBind | null {
  const pinsPath = join(worktree, 'pins.json')
  if (!existsSync(pinsPath)) return null
  let expectedCommit = ''
  try {
    const pins = JSON.parse(readFileSync(pinsPath, 'utf8')) as { alaya?: { commit?: unknown } }
    if (typeof pins.alaya?.commit === 'string') expectedCommit = pins.alaya.commit.trim()
  } catch {
    return null
  }
  if (!expectedCommit) return null

  const candidates = [
    process.env.EXODUS_ALAYA_SOURCE_DIR,
    resolve(worktree, '../Do-SOUL-Alaya'),
    resolve(hostHome, 'vibe/Do-SOUL-Alaya'),
  ].filter((v): v is string => typeof v === 'string' && v.length > 0)

  for (const raw of candidates) {
    if (!existsSync(raw)) continue
    let sourceRoot: string
    try {
      sourceRoot = realpathSync(raw)
    } catch {
      continue
    }
    if (isBroadPrefix(sourceRoot, hostHome)) continue
    const binPath = join(sourceRoot, 'bin/alaya.mjs')
    const distPath = join(sourceRoot, 'apps/core-daemon/dist/index.js')
    if (!existsSync(binPath) || !existsSync(distPath)) continue
    const rev = spawnSync('git', ['-C', sourceRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
    if (rev.status !== 0 || rev.stdout.trim() !== expectedCommit) continue
    return {
      sourceRoot,
      sandboxBin: '/opt/exodus-alaya-runtime/bin/alaya.mjs',
    }
  }
  return null
}

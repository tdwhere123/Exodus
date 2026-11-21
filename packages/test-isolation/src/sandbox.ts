import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { sandboxPathEnv } from './policy.ts'
import { listenHostCanaries } from './host-canary.ts'
import {
  nodePathEnv,
  parentDirectories,
  resolveNodeBind,
  resolveNodeHeaders,
  resolveVerifiedAlayaBind,
  whichBwrap,
} from './runtime-binds.ts'
import { stageWorktree } from './stage.ts'
import { promoteClientBuild } from './client-artifacts.ts'

export type ConfineOptions = {
  worktree: string
  command: string[]
  execPath: string
  hostHome: string
  uid: number
  gid: number
  keepEvidence?: boolean
  /** Native source builds may read only this Node installation's headers. */
  nodeHeaders?: boolean
  /** Collect only this repository's compiled native Client after a clean build. */
  collectClientBuild?: boolean
}

export function createSandboxRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'exodus-isolation-'))
  for (const name of ['home', 'tmp', 'dsh-home', 'xdg-config', 'xdg-data', 'xdg-state', 'xdg-cache', 'stage']) {
    mkdirSync(join(root, name), { recursive: true })
  }
  return root
}

export function buildBwrapArgs(
  sandboxRoot: string,
  options: ConfineOptions,
  canaries: { tcpHost: string, tcpPort: number, udsPath: string },
): string[] {
  const node = resolveNodeBind(options.execPath, options.hostHome)
  const stage = join(sandboxRoot, 'stage')
  const pathEnv = sandboxPathEnv(sandboxRoot)
  const args = [
    '--unshare-user',
    '--unshare-net',
    '--unshare-pid',
    '--uid', String(options.uid),
    '--gid', String(options.gid),
    '--die-with-parent',
    '--dev', '/dev',
    '--proc', '/proc',
    '--tmpfs', '/tmp',
    '--tmpfs', '/home',
    '--ro-bind', '/usr', '/usr',
    '--ro-bind-try', '/lib', '/lib',
    '--ro-bind-try', '/lib64', '/lib64',
    '--ro-bind-try', '/bin', '/bin',
  ]
  for (const dir of parentDirectories(node.executable)) {
    if (dir === '/home' || dir === '/usr' || dir === '/bin' || dir === '/lib' || dir === '/lib64') continue
    if (dir.startsWith('/home/')) args.push('--dir', dir)
  }
  if (!node.executable.startsWith('/usr/') && !node.executable.startsWith('/bin/')) {
    args.push('--ro-bind', node.executable, node.executable)
  }
  if (options.nodeHeaders === true) {
    const headers = resolveNodeHeaders(node)
    args.push('--ro-bind', headers.source, headers.target)
  }
  const alayaBind = resolveVerifiedAlayaBind(options.worktree, options.hostHome)
  if (alayaBind !== null) {
    args.push(
      '--ro-bind', alayaBind.sourceRoot, '/opt/exodus-alaya-runtime',
      '--tmpfs', '/opt/exodus-alaya-runtime/.git',
    )
  }
  args.push(
    '--bind', sandboxRoot, sandboxRoot,
    '--chdir', stage,
    '--clearenv',
  )
  const env: Record<string, string> = {
    ...pathEnv,
    PATH: nodePathEnv(node.pathDir),
    USER: process.env.USER ?? 'exodus-test',
    LOGNAME: process.env.LOGNAME ?? process.env.USER ?? 'exodus-test',
    LANG: process.env.LANG ?? 'C.UTF-8',
    EXODUS_HOST_TCP_CANARY: `${canaries.tcpHost}:${String(canaries.tcpPort)}`,
    EXODUS_HOST_UDS_CANARY: canaries.udsPath,
    ...(alayaBind !== null ? { EXODUS_ALAYA_BIN: alayaBind.sandboxBin } : {}),
  }
  for (const [key, value] of Object.entries(env)) {
    args.push('--setenv', key, value)
  }
  args.push('--', ...options.command)
  return args
}

function cleanup(sandboxRoot: string, keep: boolean): void {
  if (keep) return
  rmSync(sandboxRoot, { recursive: true, force: true })
}

export async function confineAndRun(options: ConfineOptions): Promise<number> {
  const keep = options.keepEvidence === true || process.env.EXODUS_KEEP_ISOLATION_EVIDENCE === '1'
  let sandboxRoot: string | undefined
  let canaries: Awaited<ReturnType<typeof listenHostCanaries>> | undefined
  try {
    sandboxRoot = createSandboxRoot()
    canaries = await listenHostCanaries()
    const stage = join(sandboxRoot, 'stage')
    stageWorktree(resolve(options.worktree), stage)
    const inner = [
      options.execPath,
      '--experimental-strip-types',
      join(stage, 'packages/test-isolation/src/inner.ts'),
      ...options.command,
    ]
    const args = buildBwrapArgs(sandboxRoot, { ...options, command: inner }, canaries)
    const result = spawnSync(whichBwrap(), args, { stdio: 'inherit' })
    if (result.error) throw result.error
    if (result.status === 0 && options.collectClientBuild === true) {
      promoteClientBuild(stage, options.worktree)
    }
    return result.status ?? 1
  } finally {
    canaries?.close()
    if (sandboxRoot !== undefined) cleanup(sandboxRoot, keep)
  }
}

import { spawn, spawnSync } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { denied } from './errors.ts'
import { isMissing, within, withScopedDirectory } from './scoped-files.ts'

const OUTPUT_LIMIT = 64 * 1024
const SYSTEM_DIRS = ['/usr', '/bin', '/lib', '/lib64', '/dev', '/proc']
const SANDBOX_ENV = { PATH: '/usr/bin:/bin', HOME: '/tmp', TMPDIR: '/tmp', LANG: 'C.UTF-8', TERM: 'dumb' }
type ShellResult = { exitCode: number | null, signal: NodeJS.Signals | null, stdout: string, stderr: string, truncated: boolean }

export function isShellWorkspace(cwd: string): boolean {
  return cwd !== '/' && cwd !== '/tmp' && !SYSTEM_DIRS.some(dir => within(dir, cwd) || within(cwd, dir))
}

function workspaceSandboxArgs(cwd: string, privatePaths: readonly string[], readOnly: boolean): string[] {
  if (!isShellWorkspace(cwd)) throw denied('workspace directory overlaps the sandbox runtime')
  return [
    '--unshare-all', '--unshare-user', '--die-with-parent', '--disable-userns', '--as-pid-1',
    '--ro-bind', '/usr', '/usr', '--ro-bind-try', '/bin', '/bin',
    '--ro-bind-try', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
    '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
    readOnly ? '--ro-bind' : '--bind', '/proc/self/fd/3', cwd,
    ...[...new Set(privatePaths)].flatMap(path => privateMount(cwd, path)), '--chdir', cwd,
  ]
}

export function runWorkspaceGit(cwd: string, privatePaths: readonly string[], args: readonly string[], timeout: number, maxBuffer: number): string | undefined {
  const mounts = workspaceSandboxArgs(cwd, privatePaths, true)
  return withScopedDirectory(cwd, fd => {
    const result = spawnSync('/usr/bin/bwrap', [
      ...mounts, '--', '/bin/bash', '-c', 'exec 3<&-; exec /usr/bin/git "$@"', 'exodus-git', ...args,
    ], {
      stdio: ['ignore', 'pipe', 'pipe', fd], timeout, maxBuffer, encoding: 'utf8',
      env: { ...SANDBOX_ENV, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
    })
    return result.status === 0 ? result.stdout : undefined
  })
}

export function runWorkspaceShell(
  cwd: string, privatePaths: readonly string[], command: string, timeoutMs: number, signal: AbortSignal,
): Promise<ShellResult> {
  signal.throwIfAborted()
  const mounts = workspaceSandboxArgs(cwd, privatePaths, false)
  return withScopedDirectory(cwd, fd => {
    const args = [
      ...mounts,
      // Close the mount descriptor before evaluating any model-supplied shell text.
      '--', '/bin/bash', '-c', 'exec 3<&-; exec /bin/bash -lc "$1"', 'exodus-shell', command,
    ]
    const child = spawn('/usr/bin/bwrap', args, {
      // In the child, descriptor 3 pins the authorized directory across path replacement.
      stdio: ['ignore', 'pipe', 'pipe', fd], detached: true,
      env: SANDBOX_ENV,
    })
    return new Promise<ShellResult>((resolve, reject) => {
      const stdout: Buffer[] = [], stderr: Buffer[] = []
      let remaining = OUTPUT_LIMIT
      let truncated = false
      let stop: 'timeout' | 'abort' | undefined
      const append = (target: Buffer[], chunk: Buffer) => {
        const taken = Math.min(remaining, chunk.length)
        if (taken > 0) target.push(chunk.subarray(0, taken))
        remaining -= taken
        truncated ||= taken < chunk.length
      }
      const terminate = (reason: 'timeout' | 'abort') => {
        stop ??= reason
        if (child.pid !== undefined) {
          try { process.kill(-child.pid, 'SIGKILL') } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill('SIGKILL')
          }
        }
      }
      const abort = () => terminate('abort')
      const timer = setTimeout(() => terminate('timeout'), timeoutMs)
      signal.addEventListener('abort', abort, { once: true })
      child.stdout?.on('data', (chunk: Buffer) => append(stdout, chunk))
      child.stderr?.on('data', (chunk: Buffer) => append(stderr, chunk))
      child.once('error', reject)
      child.once('close', (exitCode, exitSignal) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        if (stop === 'abort') { reject(signal.reason); return }
        if (stop === 'timeout') { reject(denied(`bash timed out after ${timeoutMs}ms`)); return }
        resolve({ exitCode, signal: exitSignal, stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'), truncated })
      })
      if (signal.aborted) abort()
    })
  })
}

function privateMount(cwd: string, path: string): string[] {
  if (!within(cwd, path)) return []
  try {
    const stat = lstatSync(path)
    if (stat.isDirectory()) return ['--tmpfs', path, '--remount-ro', path]
    if (stat.isFile()) return ['--ro-bind', '/dev/null', path]
    throw denied('cannot mask a non-regular Exodus Host path in the shell')
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
}

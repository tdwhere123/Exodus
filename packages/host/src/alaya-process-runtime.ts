import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { checkAlayaDatabase, checkedAlayaDirectory, detectAlayaBinaryPath } from './alaya-runtime-paths.ts'

const execFileAsync = promisify(execFile)
export const DEFAULT_CALL_TIMEOUT_MS = 20_000
const DEFAULT_PROBE_TIMEOUT_MS = 15_000

export function alayaCommand(binaryPath: string, args: readonly string[]) {
  if (detectAlayaBinaryPath(binaryPath) !== binaryPath) throw new AlayaBridgeError('not_configured', 'Alaya installation is unavailable')
  return basename(binaryPath) === 'alaya.mjs'
    ? { command: process.execPath, args: [binaryPath, ...args] }
    : { command: binaryPath, args: [...args] }
}

export function buildIsolatedAlayaEnv(root: string, workspaceDir: string): NodeJS.ProcessEnv {
  return {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    LANG: process.env.LANG,
    HOME: root,
    TMPDIR: process.env.TMPDIR,
    XDG_CONFIG_HOME: checkedAlayaDirectory(root, 'xdg-config'),
    XDG_DATA_HOME: checkedAlayaDirectory(root, 'xdg-data'),
    XDG_STATE_HOME: checkedAlayaDirectory(root, 'xdg-state'),
    XDG_CACHE_HOME: checkedAlayaDirectory(root, 'xdg-cache'),
    DATA_DIR: workspaceDir,
    ALAYA_LOG_LEVEL: 'warn',
  }
}

export async function runAlayaCli(binaryPath: string, args: readonly string[], root: string, cwd: string, timeout = DEFAULT_CALL_TIMEOUT_MS) {
  const command = alayaCommand(binaryPath, args)
  try {
    const { stdout } = await execFileAsync(command.command, command.args, {
      cwd, env: buildIsolatedAlayaEnv(root, cwd), timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
    })
    return parseLastJsonLine(stdout)
  } catch {
    throw new AlayaBridgeError('transport_error', 'Alaya CLI result could not be confirmed')
  }
}

export class AlayaBridgeError extends Error {
  constructor(
    readonly kind: 'not_configured' | 'transport_error' | 'version_mismatch' | 'tool_error',
    message: string,
    readonly errorCode?: string,
  ) {
    super(message)
    this.name = 'AlayaBridgeError'
  }
}

export type AlayaProbeResult = {
  readonly ok: boolean
  readonly binaryPath: string
  readonly daemonVersion: string | null
  readonly protocolVersion: string | null
  readonly completedSteps: readonly string[]
  readonly checkedAt: string | null
  readonly reason: string | null
}


function readJsonFileVersion(pkgPath: string): string | null {
  try {
    const stat = statSync(pkgPath)
    if (!stat.isFile() || stat.size > 64 * 1024) return null
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown }
    return typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : null
  } catch { return null }
}

export function readAlayaPackageVersions(binaryPath: string): { readonly daemonVersion: string | null, readonly protocolVersion: string | null } {
  try {
    const rootDir = dirname(dirname(binaryPath))
    return {
      daemonVersion: readJsonFileVersion(join(rootDir, 'apps', 'core-daemon', 'package.json')),
      protocolVersion: readJsonFileVersion(join(rootDir, 'packages', 'protocol', 'package.json')),
    }
  } catch { return { daemonVersion: null, protocolVersion: null } }
}

function parseLastJsonLine(stdout: string): Record<string, unknown> {
  const candidate = stdout.split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith('{') && l.endsWith('}')).at(-1)
  if (candidate === undefined) throw new AlayaBridgeError('transport_error', 'Alaya CLI returned no JSON payload on stdout')
  const parsed = JSON.parse(candidate) as unknown
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new AlayaBridgeError('transport_error', 'Alaya CLI JSON output must be an object')
  }
  return parsed as Record<string, unknown>
}

export async function probeAlayaBinary(binaryPath: string, isolatedDataRoot: string): Promise<AlayaProbeResult> {
  const versions = readAlayaPackageVersions(binaryPath)
  try {
    if (versions.protocolVersion !== '44.0.0' || versions.daemonVersion !== '0.3.11') {
      return { ok: false, binaryPath, ...versions, completedSteps: [], checkedAt: null, reason: 'Alaya 0.3.11 / protocol 44.0.0 is required' }
    }
    const probeDir = checkedAlayaDirectory(isolatedDataRoot, 'probe')
    mkdirSync(probeDir, { recursive: true, mode: 0o700 })
    checkAlayaDatabase(probeDir)
    const report = await runAlayaCli(binaryPath, ['status', '--json'], isolatedDataRoot, probeDir, DEFAULT_PROBE_TIMEOUT_MS)
    const daemon = report.daemon as { up?: unknown, completed_steps?: unknown } | undefined
    const completedSteps = Array.isArray(daemon?.completed_steps)
      ? daemon.completed_steps.filter((s): s is string => typeof s === 'string') : []
    const checkedAt = typeof report.checked_at === 'string' ? report.checked_at : null
    if (daemon?.up !== true) {
      return { ok: false, binaryPath, ...versions, completedSteps, checkedAt, reason: 'Alaya daemon status reported up=false' }
    }
    return { ok: true, binaryPath, ...versions, completedSteps, checkedAt, reason: null }
  } catch (error) {
    return { ok: false, binaryPath, ...versions, completedSteps: [], checkedAt: null, reason: error instanceof Error ? error.message : String(error) }
  }
}

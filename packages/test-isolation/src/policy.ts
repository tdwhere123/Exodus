export const DENIED_ENV_PATTERN = /(?:API_KEY|SECRET|TOKEN|PASSWORD|ACCESS_KEY|PRIVATE_KEY)/i

export const STAGE_ROOT_FILES = [
  'pins.json',
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'tsconfig.json',
  'vitest.config.ts',
] as const

export const STAGE_ROOT_DIRS = ['packages', 'node_modules', 'scripts', '.cache/browser'] as const

const ENV_ALLOWLIST = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TMPDIR',
  'TMP',
  'TEMP',
  'TZ',
  'NODE_ENV',
  'NO_COLOR',
  'FORCE_COLOR',
  'CI',
  'EXODUS_SANDBOX',
  'EXODUS_ALAYA_BIN',
  'EXODUS_HOST_TCP_CANARY',
  'EXODUS_HOST_UDS_CANARY',
  'DSH_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
])

export function isSecretBasename(name: string): boolean {
  if (name === '.codex' || name.startsWith('.codex.') || name.startsWith('.codex-')) return true
  if (name === '.claude' || name.startsWith('.claude.') || name.startsWith('.claude-')) return true
  return name.startsWith('.env')
}

export function isDeniedEnvName(name: string): boolean {
  if (ENV_ALLOWLIST.has(name)) return false
  return DENIED_ENV_PATTERN.test(name)
}

export function sandboxPathEnv(sandboxRoot: string): Record<string, string> {
  return {
    HOME: `${sandboxRoot}/home`,
    TMPDIR: `${sandboxRoot}/tmp`,
    TMP: `${sandboxRoot}/tmp`,
    TEMP: `${sandboxRoot}/tmp`,
    DSH_HOME: `${sandboxRoot}/dsh-home`,
    XDG_CONFIG_HOME: `${sandboxRoot}/xdg-config`,
    XDG_DATA_HOME: `${sandboxRoot}/xdg-data`,
    XDG_STATE_HOME: `${sandboxRoot}/xdg-state`,
    XDG_CACHE_HOME: `${sandboxRoot}/xdg-cache`,
    EXODUS_SANDBOX: sandboxRoot,
    NODE_ENV: 'test',
  }
}

import { spawnSync } from 'node:child_process'
import { lstatSync, opendirSync } from 'node:fs'
import { basename, dirname, join, matchesGlob, relative, resolve, sep } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRegistrationOptions, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { managedBindingBySession } from './bindings.ts'
import { denied, invalid } from './errors.ts'
import { requireOwnerApproval } from './native-owner-approval.ts'
import type { ExodusHost } from './plugin.ts'
import {
  DEFAULT_TEXT_LIMIT, fileState, isMissing, readAnchoredText, readScopedText, replaceScopedText,
  within, withScopedDirectory, withScopedFile,
} from './scoped-files.ts'
import { isShellWorkspace, runWorkspaceShell } from './workspace-shell.ts'
import { privateWorkspacePaths } from './workspace-private-paths.ts'
import { bindingWorkspace, hasWorkspace, requireToolWorkspace, workspacePath } from './workspace-tool-access.ts'

export const WORKSPACE_NATIVE_TOOLS = ['read', 'glob', 'grep', 'write', 'edit', 'bash'] as const

const MAX_MATCHES = 500
const MAX_WORKSPACE_ENTRIES = 20_000
const MAX_GREP_BYTES = 8 * 1024 * 1024
const MAX_WRITE_BYTES = 1024 * 1024
const SKIP = new Set(['.git', 'node_modules'])
const text = { type: 'string', required: true } as const
const optionalText = { type: 'string' } as const
const integer = { type: 'integer' } as const
const output = {
  schema: { type: 'json' },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
} as const

export function mountWorkspaceNativeTools(ctx: Context, host: ExodusHost): () => void {
  const activation: ToolRegistrationOptions = { when: ({ agent }) => hasWorkspace(host, agent.session.id) }
  const dataHome = host.store.databasePath === ':memory:' ? null : dirname(resolve(host.store.databasePath))
  const shellAllowed = (cwd: string) => cwd !== dataHome && isShellWorkspace(cwd)
  const cwdFor = (exec: ToolRunContext) => requireToolWorkspace(ctx, host, exec.agent?.session).cwd
  const unmount = [
    ctx.tools.register(defineTool({
      name: 'read',
      description: 'Read UTF-8 lines in the attached workspace. Use 1-based offset and limit to page.',
      parameters: { path: text, offset: integer, limit: integer },
      output,
      async execute(args, exec) {
        const cwd = cwdFor(exec)
        const path = workspacePath(host, cwd, args.path)
        const start = positive(args.offset, 1, Number.MAX_SAFE_INTEGER)
        const limit = positive(args.limit, 2_000, 2_000)
        return readLines(relative(cwd, path), readScopedText(path, MAX_WRITE_BYTES), start, limit)
      },
    }), activation),
    ctx.tools.register(defineTool({
      name: 'glob',
      description: 'Find workspace files by glob pattern, excluding symlinks and dependency metadata.',
      parameters: { pattern: text, path: optionalText },
      output,
      async execute(args, exec) {
        const cwd = cwdFor(exec)
        const files = walkFiles(host, cwd, workspacePath(host, cwd, args.path ?? '.'))
        const matches = files.paths.filter(path => matchesPattern(path, args.pattern))
        return { paths: matches.slice(0, MAX_MATCHES), truncated: files.truncated || matches.length > MAX_MATCHES }
      },
    }), activation),
    ctx.tools.register(defineTool({
      name: 'grep',
      description: 'Search workspace UTF-8 text lines with a ripgrep regular expression and optional file glob.',
      parameters: { pattern: text, path: optionalText, include: optionalText, limit: integer },
      output,
      async execute(args, exec) {
        const cwd = cwdFor(exec)
        const path = workspacePath(host, cwd, args.path ?? '.')
        return grepFiles(host, cwd, path, args.pattern, args.include, positive(args.limit, MAX_MATCHES, MAX_MATCHES))
      },
    }), activation),
    ctx.tools.register(defineTool({
      name: 'write',
      description: 'Create or replace a UTF-8 file in the workspace after owner approval.',
      parameters: { path: text, content: text },
      output,
      async execute(args, exec) {
        verifyWritableText(args.content)
        const { path, label } = await approvedFile(ctx, host, exec, args.path,
          name => `write ${name} (${Buffer.byteLength(args.content)} bytes)`)
        withScopedFile(path, (anchored, fd) => replaceScopedText(anchored, fd, args.content), true)
        return { path: label, bytes: Buffer.byteLength(args.content) }
      },
    }), activation),
    ctx.tools.register(defineTool({
      name: 'edit',
      description: 'Replace an exact string in a workspace file after owner approval. The match must be unique unless replaceAll is true.',
      parameters: { path: text, oldString: text, newString: text, replaceAll: { type: 'boolean' } },
      output,
      async execute(args, exec) {
        if (args.oldString === '') throw invalid('oldString must be non-empty')
        const { path, label } = await approvedFile(ctx, host, exec, args.path, name => `edit ${name}`)
        return withScopedFile(path, (anchored, fd) => {
          const previous = readAnchoredText(anchored, MAX_WRITE_BYTES)
          const parts = previous.split(args.oldString)
          if (parts.length === 1) throw invalid('oldString was not found')
          if (args.replaceAll !== true && parts.length !== 2) throw invalid('oldString must match exactly once')
          const content = parts.join(args.newString)
          verifyWritableText(content)
          replaceScopedText(anchored, fd, content)
          return { path: label, replacements: parts.length - 1 }
        })
      },
    }), activation),
    ctx.tools.register(defineTool({
      name: 'bash',
      description: 'Run a Bash command in the attached workspace sandbox after owner approval.',
      parameters: { command: text, timeoutMs: integer },
      output,
      async execute(args, exec) {
        if (args.command.trim() === '' || args.command.includes('\0') || Buffer.byteLength(args.command) > 8192) {
          throw invalid('bash requires a non-empty command of up to 8192 bytes')
        }
        const timeoutMs = positive(args.timeoutMs, 30_000, 120_000)
        const { cwd } = await approvedWorkspace(ctx, host, exec, root => {
          if (!shellAllowed(root)) throw denied('workspace directory overlaps the shell runtime or Exodus Host data root')
          return `bash: ${args.command} (cwd: ${root})`
        })
        return runWorkspaceShell(cwd, privateWorkspacePaths(host.store, cwd), args.command, timeoutMs, exec.signal)
      },
    }), { when: ({ agent }) => {
      const binding = managedBindingBySession(host.store, agent.session.id)
      const cwd = binding?.status === 'active' ? bindingWorkspace(host, binding).cwd : null
      return cwd !== null && shellAllowed(cwd)
    } }),
  ]
  return () => { for (const release of unmount.reverse()) release() }
}

async function approvedWorkspace(
  ctx: Context, host: ExodusHost, exec: ToolRunContext, describe: (cwd: string) => string,
) {
  const session = exec.agent?.session
  const before = requireToolWorkspace(ctx, host, session, true)
  await requireOwnerApproval(ctx, exec, describe(before.cwd))
  const after = requireToolWorkspace(ctx, host, session, true)
  if (after.cwd !== before.cwd || after.turn !== before.turn) throw denied('workspace authority changed during owner approval')
  return after
}

async function approvedFile(
  ctx: Context, host: ExodusHost, exec: ToolRunContext, input: string, describe: (relativePath: string) => string,
) {
  const { cwd } = await approvedWorkspace(ctx, host, exec, root => {
    const path = workspacePath(host, root, input)
    if (path === root) throw invalid('a workspace file path is required')
    try { withScopedFile(path, anchored => fileState(anchored)) } catch (error) {
      if (!isMissing(error)) throw error
    }
    return describe(relative(root, path))
  })
  const path = workspacePath(host, cwd, input)
  return { path, label: relative(cwd, path) }
}

function verifyWritableText(content: string): void {
  if (Buffer.byteLength(content) > MAX_WRITE_BYTES || content.includes('\0')
    || Buffer.from(content, 'utf8').toString('utf8') !== content) throw invalid('workspace write requires valid UTF-8 text up to 1 MiB')
}

function positive(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1) throw invalid('expected a positive integer')
  return Math.min(value, max)
}

function lines(content: string): string[] {
  if (content === '') return []
  const result = content.split(/\r?\n/)
  if (result.at(-1) === '') result.pop()
  return result
}

function readLines(path: string, content: string, offset: number, limit: number) {
  const all = lines(content)
  const text: string[] = []
  let size = 0
  for (const [index, value] of all.slice(offset - 1, offset - 1 + limit).entries()) {
    const prefix = `${offset + index}: `
    const line = prefix + value
    const bytes = Buffer.from(line, 'utf8')
    if (size + bytes.length + 1 > DEFAULT_TEXT_LIMIT) {
      if (size === 0) {
        return { path, text: new StringDecoder('utf8').write(bytes.subarray(0, DEFAULT_TEXT_LIMIT)), truncated: true }
      }
      break
    }
    size += bytes.length + 1
    text.push(line)
  }
  return { path, text: text.join('\n'), truncated: offset - 1 + text.length < all.length }
}

function matchesPattern(path: string, pattern: string): boolean {
  return matchesGlob(pattern.includes('/') ? path : basename(path), pattern)
}

function walkFiles(host: ExodusHost, cwd: string, root: string) {
  if (relative(cwd, root).split(sep).some(segment => SKIP.has(segment))) return { paths: [], truncated: false }
  if (root !== cwd && withScopedFile(root, anchored => lstatSync(anchored).isFile())) {
    return { paths: [relative(cwd, root)], truncated: false }
  }
  const paths: string[] = []
  const pending = [root]
  const privatePaths = privateWorkspacePaths(host.store, cwd)
  let inspected = 0
  while (pending.length > 0 && inspected < MAX_WORKSPACE_ENTRIES) {
    const path = pending.pop()!
    withScopedDirectory(path, (_fd, anchored) => {
      const dir = opendirSync(anchored)
      try {
        for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
          if (inspected++ === MAX_WORKSPACE_ENTRIES) { pending.push(path); break }
          if (SKIP.has(entry.name) || entry.isSymbolicLink()) continue
          const target = join(path, entry.name)
          if (privatePaths.some(privatePath => within(privatePath, target))) continue
          if (entry.isDirectory()) pending.push(target)
          if (entry.isFile()) paths.push(relative(cwd, target))
        }
      } finally {
        dir.closeSync()
      }
    })
  }
  return { paths: paths.sort(), truncated: pending.length > 0 }
}

function grepFiles(host: ExodusHost, cwd: string, path: string, pattern: string, include: string | undefined, limit: number) {
  if (pattern.length === 0 || pattern.length > 4096 || pattern.includes('\0')) throw invalid('invalid grep pattern')
  const files = walkFiles(host, cwd, path)
  const records: { path: string, start: number }[] = []
  const input: string[] = []
  let lineCount = 0
  let remaining = MAX_GREP_BYTES
  let truncated = files.truncated
  for (const name of files.paths) {
    if (include !== undefined && !matchesPattern(name, include)) continue
    let file
    try { file = lines(readScopedText(resolve(cwd, name))) } catch { continue }
    const size = file.reduce((bytes, line) => bytes + Buffer.byteLength(line) + 1, 0)
    if (size > remaining) { truncated = true; break }
    if (file.length === 0) continue
    records.push({ path: name, start: lineCount + 1 })
    input.push(file.join('\n') + '\n')
    remaining -= size
    lineCount += file.length
  }
  // Match text in ripgrep's bounded linear-time engine. It receives zero filesystem paths.
  const result = spawnSync('/usr/bin/rg', ['--no-config', '--no-heading', '--color', 'never', '-n', '-m', String(limit + 1), '-e', pattern, '-'],
    { input: input.join(''), encoding: 'utf8', env: { LANG: 'C.UTF-8' }, timeout: 2000, maxBuffer: MAX_GREP_BYTES })
  if (result.error !== undefined) throw denied('workspace grep engine could not complete')
  if (result.status !== 0 && result.status !== 1) throw invalid('ripgrep rejected the search pattern')
  return grepMatches(lines(result.stdout), records, limit, truncated)
}

function grepMatches(raw: string[], records: readonly { path: string, start: number }[], limit: number, truncated: boolean) {
  const matches: { path: string, line: number, text: string }[] = []
  let file = 0
  let bytes = 0
  for (const match of raw) {
    const colon = match.indexOf(':')
    const line = Number(match.slice(0, colon))
    while ((records[file + 1]?.start ?? Infinity) <= line) file += 1
    const record = records[file]
    if (record === undefined) break
    const text = match.slice(colon + 1)
    bytes += Buffer.byteLength(record.path) + Buffer.byteLength(text) + 32
    if (matches.length >= limit || bytes > DEFAULT_TEXT_LIMIT) return { matches, truncated: true }
    matches.push({ path: record.path, line: line - record.start + 1, text })
  }
  return { matches, truncated }
}

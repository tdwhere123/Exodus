import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { isSecretBasename, STAGE_ROOT_DIRS, STAGE_ROOT_FILES } from './policy.ts'

function isInsideRoot(candidate: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function copySymlinkIfContained(src: string, dest: string, root: string): void {
  const target = readlinkSync(src)
  const resolved = resolve(dirname(src), target)
  if (!isInsideRoot(resolved, resolve(root))) return
  mkdirSync(dirname(dest), { recursive: true })
  symlinkSync(target, dest)
}

export function copyFiltered(src: string, dest: string, root: string): void {
  let stat
  try {
    stat = lstatSync(src)
  } catch {
    return
  }
  if (stat.isSocket() || stat.isFIFO() || stat.isCharacterDevice() || stat.isBlockDevice()) return
  if (isSecretBasename(basename(src))) return
  if (stat.isSymbolicLink()) {
    copySymlinkIfContained(src, dest, root)
    return
  }
  if (stat.isDirectory()) {
    mkdirSync(dest, { recursive: true })
    for (const name of readdirSync(src, { encoding: 'utf8' })) {
      copyFiltered(join(src, name), join(dest, name), root)
    }
    return
  }
  if (stat.isFile()) {
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(src, dest)
  }
}

export function stageWorktree(worktree: string, dest: string): void {
  mkdirSync(dest, { recursive: true })
  const root = resolve(worktree)
  for (const file of STAGE_ROOT_FILES) {
    const src = join(root, file)
    if (existsSync(src)) copyFiltered(src, join(dest, file), root)
  }
  for (const dir of STAGE_ROOT_DIRS) {
    const src = join(root, dir)
    if (existsSync(src)) copyFiltered(src, join(dest, dir), root)
  }
}

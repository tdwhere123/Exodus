import { randomUUID } from 'node:crypto'
import {
  closeSync, constants, fchmodSync, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync,
  readFileSync, readSync, renameSync, unlinkSync, writeFileSync, type Stats,
} from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { denied, invalid } from './errors.ts'

export const DEFAULT_TEXT_LIMIT = 64 * 1024

export function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

export function scopedPath(root: string, input: string): string {
  if (input.includes('\0') || input.length === 0) throw invalid('a non-empty path is required')
  if (input.split(sep).includes('..')) throw denied('parent path segments are not allowed')
  const path = resolve(root, input)
  if (!within(root, path)) throw denied('path is outside the authorized directory')
  return path
}

export function within(root: string, path: string): boolean {
  const suffix = relative(root, path)
  return suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix)
}

/** Anchor each lookup to an open directory on Linux, even if its name is replaced. */
export function withScopedDirectory<T>(path: string, visit: (fd: number, anchored: string) => T, create = false): T {
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
  let fd = openSync('/', flags)
  try {
    for (const segment of resolve(path).split(sep).filter(Boolean)) {
      const entry = `/proc/self/fd/${fd}/${segment}`
      const child = openDirectory(entry, flags, create)
      closeSync(fd)
      fd = child
    }
    return visit(fd, `/proc/self/fd/${fd}`)
  } finally {
    closeSync(fd)
  }
}

function openDirectory(path: string, flags: number, create: boolean): number {
  try {
    return openSync(path, flags)
  } catch (error) {
    if (create && isMissing(error)) {
      try { mkdirSync(path, { mode: 0o700 }) } catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError
      }
      return openDirectory(path, flags, false)
    }
    if (['ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      throw denied('a directory segment is a symlink or is not a directory')
    }
    throw error
  }
}

export function withScopedFile<T>(path: string, visit: (anchored: string, parentFd: number) => T, create = false): T {
  if (path === '/') throw invalid('a file path is required')
  return withScopedDirectory(dirname(path), (fd, parent) => visit(`${parent}/${basename(path)}`, fd), create)
}

export function fileState(path: string): Stats | undefined {
  try {
    const stat = lstatSync(path)
    if (!stat.isFile()) throw denied('path must be a regular file and cannot be a symlink')
    if (stat.nlink !== 1) throw denied('path must be a regular file without hard links')
    return stat
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

export function readScopedText(path: string, limit = DEFAULT_TEXT_LIMIT): string {
  return withScopedFile(path, anchored => readAnchoredText(anchored, limit))
}

export function readScopedBytes(path: string): Buffer {
  return withScopedFile(path, anchored => {
    const fd = openSync(anchored, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.nlink !== 1) throw denied('path must be a regular file without hard links')
      return readFileSync(fd)
    } finally { closeSync(fd) }
  })
}

export function readAnchoredText(path: string, limit: number): string {
  fileState(path)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1) throw denied('path must be a regular file without hard links')
    if (stat.size > limit) throw invalid(`text file exceeds ${limit} bytes`)
    const bytes = Buffer.allocUnsafe(limit + 1)
    let size = 0
    while (size < bytes.length) {
      const read = readSync(fd, bytes, size, bytes.length - size, null)
      if (read === 0) break
      size += read
    }
    if (size > limit) throw invalid(`text file exceeds ${limit} bytes`)
    const data = bytes.subarray(0, size)
    if (data.includes(0)) throw invalid('file contains binary data')
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
    } catch {
      throw invalid('file is not valid UTF-8 text')
    }
  } finally {
    closeSync(fd)
  }
}

/** Callers keep the directory open for the entire inspection and replacement. */
export function replaceScopedText(path: string, parentFd: number, content: string): void {
  const original = fileState(path)
  const temporary = `${dirname(path)}/.exodus-${randomUUID()}.tmp`
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try {
    writeFileSync(fd, content, 'utf8')
    if (original !== undefined) {
      // Preserve executable bits without carrying special mode bits into the replacement.
      fchmodSync(fd, original.mode & 0o777)
    }
    fsyncSync(fd)
    renameSync(temporary, path)
    fsyncSync(parentFd)
  } finally {
    closeSync(fd)
    try { unlinkSync(temporary) } catch (error) { if (!isMissing(error)) throw error }
  }
}

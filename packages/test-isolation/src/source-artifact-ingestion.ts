import { createHash } from 'node:crypto'
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

export type SourceArtifact = { name: string, version: string, filename: string, integrity: string }

function requireOwnedDirectory(path: string): void {
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid!()) {
    throw new Error(`artifact boundary requires an owned directory, not a symlink: ${path}`)
  }
}

function readOwnedArtifact(directory: string, filename: string): Buffer {
  const path = join(directory, filename)
  // The source-operation lease excludes live build writers. Check every
  // directory before opening, and still use O_NOFOLLOW on the final file.
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid!() || stat.nlink !== 1) {
    throw new Error(`artifact must be owned regular data, not a link: ${filename}`)
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`artifact is not regular data: ${filename}`)
    return readFileSync(fd)
  } finally { closeSync(fd) }
}

function validatePins(pins: readonly SourceArtifact[]): void {
  const names = new Set<string>()
  const filenames = new Set<string>()
  for (const pin of pins) {
    if (!/^@[a-z0-9-]+\/[a-z0-9-]+$/.test(pin.name) || !/^[0-9][a-zA-Z0-9.+-]*$/.test(pin.version)
      || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.tgz$/.test(pin.filename)
      || names.has(pin.name) || filenames.has(pin.filename)) throw new Error('invalid trusted artifact pin')
    names.add(pin.name)
    filenames.add(pin.filename)
  }
  if (pins.length === 0) throw new Error('artifact pins must not be empty')
}

/** Call only under the source-operation lease. Build metadata is never path authority. */
export function ingestSourceArtifacts(
  buildWork: string, destination: string, pins: readonly SourceArtifact[], record = false,
): SourceArtifact[] {
  validatePins(pins)
  requireOwnedDirectory(buildWork)
  const artifacts = join(buildWork, 'artifacts')
  requireOwnedDirectory(artifacts)
  if (lstatSync(destination, { throwIfNoEntry: false }) !== undefined) requireOwnedDirectory(destination)
  mkdirSync(dirname(destination), { recursive: true })
  const next = mkdtempSync(join(dirname(destination), '.dsh-artifacts-next-'))
  const verified: SourceArtifact[] = []
  try {
    for (const pin of pins) {
      const bytes = readOwnedArtifact(artifacts, pin.filename)
      const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`
      if (!record && integrity !== pin.integrity) throw new Error(`source artifact integrity mismatch: ${pin.name}`)
      writeFileSync(join(next, pin.filename), bytes, { flag: 'wx' })
      verified.push({ ...pin, integrity })
    }
    publishVerifiedDirectory(next, destination)
    return verified
  } finally { rmSync(next, { recursive: true, force: true }) }
}

/** Publish only after the entire batch passes; restore the old cache on rename failure. */
function publishVerifiedDirectory(next: string, destination: string): void {
  const backup = mkdtempSync(join(dirname(destination), '.dsh-artifacts-previous-'))
  rmSync(backup, { recursive: true })
  const hadPrevious = lstatSync(destination, { throwIfNoEntry: false }) !== undefined
  if (hadPrevious) renameSync(destination, backup)
  try { renameSync(next, destination) } catch (error) {
    if (hadPrevious) renameSync(backup, destination)
    throw error
  }
  rmSync(backup, { recursive: true, force: true })
}

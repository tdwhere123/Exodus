import {
  constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync,
  realpathSync, renameSync, rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'

function requireDirectory(path: string): void {
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Client artifact boundary requires a directory, not a link: ${path}`)
  }
}

function clientDirectory(root: string): string {
  const absolute = resolve(root)
  // Neither a guest-controlled source ancestor nor a checkout destination
  // ancestor may redirect collection away from the fixed artifact location.
  if (realpathSync(absolute) !== absolute) throw new Error(`Client artifact root contains a link: ${root}`)
  requireDirectory(absolute)
  const packages = join(absolute, 'packages')
  requireDirectory(packages)
  const client = join(packages, 'native-client')
  requireDirectory(client)
  return client
}

function copyRegularTree(source: string, destination: string): void {
  requireDirectory(source)
  for (const name of readdirSync(source)) {
    const src = join(source, name)
    const dest = join(destination, name)
    const stat = lstatSync(src)
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      mkdirSync(dest)
      copyRegularTree(src, dest)
    } else if (stat.isFile() && stat.nlink === 1) {
      copyFileSync(src, dest, constants.COPYFILE_EXCL)
    } else {
      throw new Error(`Client artifact must be regular data, not a link or special file: ${src}`)
    }
  }
}

/** Collect only after the confined build exits, never merge into a previous tree. */
export function promoteClientBuild(stage: string, worktree: string): void {
  const source = join(clientDirectory(stage), 'lib')
  const parent = clientDirectory(worktree)
  const destination = join(parent, 'lib')
  const previous = lstatSync(destination, { throwIfNoEntry: false })
  if (previous !== undefined) requireDirectory(destination)
  const temporary = mkdtempSync(join(parent, '.client-artifacts-'))
  const next = join(temporary, 'next')
  const backup = join(temporary, 'previous')
  try {
    mkdirSync(next)
    // Validate/copy the whole output before changing any accepted artifacts.
    // Old child links are removed with the old tree, never followed on copy.
    copyRegularTree(source, next)
    if (previous !== undefined) renameSync(destination, backup)
    try { renameSync(next, destination) } catch (error) {
      if (previous !== undefined) renameSync(backup, destination)
      throw error
    }
    rmSync(backup, { recursive: true, force: true })
  } finally {
    rmSync(next, { recursive: true, force: true })
    // If restoring the old tree itself failed, retain it for recovery.
    if (lstatSync(backup, { throwIfNoEntry: false }) === undefined) rmSync(temporary, { recursive: true, force: true })
  }
}

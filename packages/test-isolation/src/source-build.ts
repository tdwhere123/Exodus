import { spawn } from 'node:child_process'
import { lstatSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { buildBwrapArgs, createSandboxRoot } from './sandbox.ts'
import { copyFiltered } from './stage.ts'
import { listenHostCanaries } from './host-canary.ts'

export type SourceBuildOptions = {
  worktree: string
  buildWork: string
  command?: string[]
  args?: string[]
  signal?: AbortSignal
  nodeHeaders?: boolean
}

/** Only mutable build work is mounted; acquisition state is never visible. */
export async function runSourceBuild(options: SourceBuildOptions): Promise<number> {
  const work = lstatSync(options.buildWork)
  if (!work.isDirectory() || work.isSymbolicLink() || work.uid !== process.getuid!()) {
    throw new Error('source build work must be an owned directory; reacquire it')
  }
  const launch = createSandboxRoot()
  const stage = join(launch, 'stage')
  const canaries = await listenHostCanaries()
  try {
    for (const path of ['packages/test-isolation/src', 'scripts/build-dsh-inner.mjs', 'scripts/native-roster.json', 'packages/native-chain/package.json', 'pins.json', 'patches/dsh']) {
      copyFiltered(join(options.worktree, path), join(stage, path), options.worktree)
    }
    const command = [process.execPath, join(stage, 'packages/test-isolation/src/inner.ts'),
      ...(options.command ?? [process.execPath, join(stage, 'scripts/build-dsh-inner.mjs'), ...(options.args ?? [])])]
    const args = buildBwrapArgs(launch, {
      worktree: options.worktree, command, execPath: process.execPath, hostHome: homedir(),
      uid: process.getuid!(), gid: process.getgid!(), nodeHeaders: options.nodeHeaders === true,
    }, canaries)
    args.splice(args.indexOf('--'), 0, '--bind', options.buildWork, '/build')
    return await new Promise<number>((resolve, reject) => {
      const child = spawn('/usr/bin/bwrap', args, {
        stdio: 'inherit', ...(options.signal ? { signal: options.signal } : {}),
      })
      let failure: Error | undefined
      child.on('error', error => { if (error.name !== 'AbortError') failure = error })
      // Do not release the lease on AbortError: wait for PID namespace teardown.
      child.once('close', (code, signal) => failure ? reject(failure) : resolve(code ?? (signal ? 128 : 1)))
    })
  } finally {
    canaries.close()
    // Nothing from this guest-writable launch snapshot is reused by a parent.
    rmSync(launch, { recursive: true, force: true })
  }
}

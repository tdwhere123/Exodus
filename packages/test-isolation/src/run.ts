import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { confineAndRun } from './sandbox.ts'

function worktreeFromHere(): string {
  return dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))))
}

async function main(): Promise<number> {
  const clientBuild = process.argv[2] === '--build-client'
  return confineAndRun({
    worktree: worktreeFromHere(),
    collectClientBuild: clientBuild,
    command: clientBuild ? [process.execPath, 'scripts/build-client.mjs'] : process.argv.slice(2),
    execPath: process.execPath,
    hostHome: homedir(),
    uid: process.getuid?.() ?? 1000,
    gid: process.getgid?.() ?? 1000,
  })
}

const entry = process.argv[1]
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main().then(code => {
    process.exit(code)
  }, error => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}

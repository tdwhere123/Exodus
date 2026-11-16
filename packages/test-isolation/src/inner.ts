import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runIsolationProbes } from './probes.ts'

function defaultCommand(): string[] {
  const vitest = join(process.cwd(), 'node_modules', 'vitest', 'vitest.mjs')
  if (!existsSync(vitest)) {
    throw new Error(`vitest is not installed at ${vitest}; run pnpm install`)
  }
  return [process.execPath, vitest, 'run']
}

async function main(): Promise<number> {
  await runIsolationProbes()
  const forwarded = process.argv.slice(2)
  // Rebuild the staged Client for every default test run; stale checkout
  // outputs must never make a changed browser contribution appear green.
  if (forwarded.length === 0) {
    const build = spawnSync(process.execPath, ['scripts/build-client.mjs'], { stdio: 'inherit', cwd: process.cwd() })
    if (build.error) throw build.error
    if (build.status !== 0) return build.status ?? 1
  }
  const command = forwarded.length > 0 ? forwarded : defaultCommand()
  const result = spawnSync(command[0]!, command.slice(1), { stdio: 'inherit', cwd: process.cwd() })
  if (result.error) throw result.error
  return result.status ?? 1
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

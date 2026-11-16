import { resolve, join } from 'node:path'
import { runSourceBuild } from '../packages/test-isolation/src/source-build.ts'
import { withSourceOperation } from '../packages/test-isolation/src/source-cache.ts'

const root = resolve(import.meta.dirname, '..')
const controller = new AbortController()
const interrupt = () => { controller.abort() }
process.once('SIGINT', interrupt)
process.once('SIGTERM', interrupt)
try {
  process.exitCode = await withSourceOperation(join(root, '.cache'), () => runSourceBuild({
    worktree: root, buildWork: join(root, '.cache/dsh-build'), args: process.argv.slice(2),
    signal: controller.signal, nodeHeaders: true,
  }))
} finally {
  process.removeListener('SIGINT', interrupt)
  process.removeListener('SIGTERM', interrupt)
}

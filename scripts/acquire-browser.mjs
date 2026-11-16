import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const root = resolve(import.meta.dirname, '..')
const home = mkdtempSync(join(tmpdir(), 'exodus-browser-home-'))
try {
  const result = spawnSync(process.execPath, [join(root, 'node_modules/playwright/cli.js'), 'install', 'chromium'], {
    cwd: root, stdio: 'inherit', env: {
      HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      PLAYWRIGHT_BROWSERS_PATH: join(root, '.cache/browser'),
    },
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`browser acquisition exited ${result.status}`)
} finally {
  rmSync(home, { recursive: true, force: true })
}

import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
let failed = false
function fail(message) {
  failed = true
  console.error(message)
}

if (!String(pkg.scripts?.test ?? '').includes('packages/test-isolation/src/run.ts')) {
  fail('package.json test script must go through packages/test-isolation/src/run.ts')
}

const banned = [
  /homedir\(\)\s*,\s*['"]\.codex['"]/,
  /homedir\(\)\s*,\s*['"]\.claude['"]/,
  /~\/\.codex/,
  /~\/\.claude/,
  /api\.openai\.com/,
  /api\.anthropic\.com/,
  /api\.deepseek\.com/,
  /1\.1\.1\.1/,
  /8\.8\.8\.8/,
  /dotenv/,
]

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) walk(abs, out)
    else if (/\.(tsx?|mjs|js)$/.test(entry.name)) out.push(abs)
  }
}

const files = []
walk(join(root, 'packages'), files)
walk(join(root, 'scripts'), files)
for (const abs of files) {
  const rel = relative(root, abs)
  const text = readFileSync(abs, 'utf8')
  if (rel === 'packages/test-isolation/src/probes.ts') continue
  if (rel === 'packages/test-isolation/src/verify-launcher.ts') continue
  if (rel === 'packages/test-isolation/tests/sandbox.spec.ts') continue
  if (rel === 'scripts/check-isolation-policy.mjs') continue
  for (const pattern of banned) {
    if (pattern.test(text)) fail(`${rel} matches isolation ban ${pattern}`)
  }
}

if (failed) process.exit(1)
console.log('isolation policy checks passed')

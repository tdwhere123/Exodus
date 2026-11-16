import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

function gitCheckIgnore(path) {
  try {
    execFileSync('git', ['check-ignore', '-q', '--no-index', path], { cwd: root, stdio: 'ignore' })
    return true
  } catch (error) {
    const status = error.status
    if (status === 1) return false
    throw error
  }
}

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) walk(abs, out)
    else out.push(abs)
  }
}

const mustStayTracked = [
  '.do-it/specs/README.md',
  '.do-it/plans/README.md',
  '.do-it/ui-ux/README.md',
]
const mustBeIgnored = [
  '.worktrees/',
  '.codegraph/',
  'dist/',
  'data/',
  'var/',
  '.do-it/worklog/',
  '.do-it/tmp/',
  '.do-it/generated/',
]

let failed = false
function fail(message) {
  failed = true
  console.error(message)
}

for (const path of mustStayTracked) {
  if (gitCheckIgnore(path)) fail(`must not ignore ${path}`)
}
for (const path of mustBeIgnored) {
  if (!gitCheckIgnore(path)) fail(`must ignore ${path}`)
}

if (!existsSync(join(root, 'pins.json'))) fail('missing pins.json')
if (!existsSync(join(root, 'NOTICE'))) fail('missing NOTICE')
if (!existsSync(join(root, 'docs/handbook/README.md'))) fail('missing docs/handbook/README.md')

const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
if (packageJson.engines?.node !== '>=24.9.0') fail('root engines.node must be >=24.9.0')
if (packageJson.packageManager !== 'pnpm@12.3.4') fail('root packageManager must be pnpm@12.3.4')

const files = []
if (existsSync(join(root, 'packages'))) walk(join(root, 'packages'), files)
for (const abs of files) {
  const rel = relative(root, abs)
  if (/(^|\/)E0[0-8][-_/]/i.test(rel) || /E0[0-8]/.test(rel.split('/').pop() ?? '')) {
    fail(`card id in source path: ${rel}`)
  }
  if (/\.(?:tsx?|mjs|js)$/.test(abs)) {
    const text = readFileSync(abs, 'utf8')
    if (text.includes('.do-it/') && !rel.startsWith('docs/')) {
      fail(`product source must not depend on .do-it: ${rel}`)
    }
  }
}

if (failed) process.exit(1)
console.log('structure checks passed')

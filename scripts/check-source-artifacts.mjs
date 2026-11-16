import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const artifacts = JSON.parse(readFileSync(join(root, 'source-artifacts.json'), 'utf8'))
for (const artifact of artifacts) {
  const bytes = readFileSync(join(root, '.cache/dsh-artifacts', artifact.filename))
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`
  if (integrity !== artifact.integrity) throw new Error(`source artifact integrity mismatch: ${artifact.name}`)
}
const lock = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')
for (const match of lock.matchAll(/^  '(@deepseek-ai\/(?:dsh-[^@']+|(?:cordis|cosmokit|schemastery|node-addon-system)[^@']*)@[^']+)'(?=:)/gm)) {
  const resolution = match[1].slice(match[1].indexOf('@', 1) + 1)
  if (!resolution.startsWith('file:.cache/dsh-artifacts/')) throw new Error(`mixed source/registry DSH package: ${match[1]}`)
}
console.log(`Verified ${artifacts.length} exact-source artifacts and no registry DSH family resolutions.`)

import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { withSourceOperation } from '../packages/test-isolation/src/source-cache.ts'
import { ingestSourceArtifacts } from '../packages/test-isolation/src/source-artifact-ingestion.ts'

const root = resolve(import.meta.dirname, '..')
const parent = join(root, '.cache')
await withSourceOperation(parent, async () => {
  // Only checked-in pins choose paths. Never read build-produced selection or
  // package metadata outside confinement, including when recording new hashes.
  const pins = JSON.parse(readFileSync(join(root, 'source-artifacts.json'), 'utf8'))
  const record = process.argv.includes('--record')
  const artifacts = ingestSourceArtifacts(join(parent, 'dsh-build'), join(parent, 'dsh-artifacts'), pins, record)
  if (record) {
    writeFileSync(join(root, 'source-artifacts.json'), `${JSON.stringify(artifacts, null, 2)}\n`)
    const workspace = 'packages:\n  - packages/*\n\nallowBuilds:\n  koffi: false\n  esbuild: false\n\n# One coherent source tree; never resolve a DSH family member from npm.\noverrides:\n'
      + artifacts.map(item => `  '${item.name}': 'file:.cache/dsh-artifacts/${item.filename}'`).join('\n') + '\n'
    writeFileSync(join(root, 'pnpm-workspace.yaml'), workspace)
  }
  console.log(`Verified and published ${artifacts.length} coherent source artifacts.`)
})

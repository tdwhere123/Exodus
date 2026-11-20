import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'

const directory = 'packages/native-client'
const pkg = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
const external = pkg.dsh?.client?.external ?? ['react', 'react/jsx-runtime']
const isPreview = process.argv.includes('--preview') || process.env.EXODUS_PREVIEW === '1'

function collectSelectedFontFaces(cssText, targetFiles) {
  const blocks = []
  for (const match of cssText.matchAll(/@font-face\s*\{[^}]*\}/g)) {
    const block = match[0]
    if (targetFiles.some(file => block.includes(file))) blocks.push(block)
  }
  return blocks.join('\n\n')
}

function packageFontCss({ pkgDir, cssFile, subdir, onlyFiles, outDir }) {
  const raw = readFileSync(join(pkgDir, cssFile), 'utf8')
  const selected = onlyFiles === undefined ? raw : collectSelectedFontFaces(raw, onlyFiles)
  const targetDir = join(outDir, subdir)
  mkdirSync(targetDir, { recursive: true })
  const copied = new Set()
  const rewritten = selected.replace(/url\((['"]?)\.\/files\/([^)'"]+\.woff2)\1\)/g, (_m, _q, file) => {
    if (!copied.has(file)) {
      copyFileSync(join(pkgDir, 'files', file), join(targetDir, file))
      copied.add(file)
    }
    return `url(./${subdir}/${file})`
  })
  if (copied.size === 0) throw new Error(`no woff2 font files collected from ${pkgDir}/${cssFile}`)
  if (/https?:\/\//i.test(rewritten)) throw new Error(`external font URL found in ${pkgDir}/${cssFile}`)
  return rewritten.trim()
}

function buildFontsBundle() {
  const nm = join(directory, 'node_modules')
  const fontsOut = join(directory, 'lib', 'fonts')
  rmSync(fontsOut, { recursive: true, force: true })
  mkdirSync(fontsOut, { recursive: true })
  const sections = [
    packageFontCss({
      pkgDir: join(nm, '@fontsource-variable', 'inter'),
      cssFile: 'wght.css',
      subdir: 'inter',
      onlyFiles: ['inter-latin-wght-normal.woff2', 'inter-latin-ext-wght-normal.woff2'],
      outDir: fontsOut,
    }),
    packageFontCss({
      pkgDir: join(nm, '@fontsource-variable', 'jetbrains-mono'),
      cssFile: 'wght.css',
      subdir: 'jetbrains-mono',
      onlyFiles: ['jetbrains-mono-latin-wght-normal.woff2', 'jetbrains-mono-latin-ext-wght-normal.woff2'],
      outDir: fontsOut,
    }),
    packageFontCss({
      pkgDir: join(nm, '@fontsource-variable', 'noto-sans-sc'),
      cssFile: 'wght.css',
      subdir: 'noto-sans-sc',
      outDir: fontsOut,
    }),
    packageFontCss({
      pkgDir: join(nm, 'lxgw-wenkai-webfont'),
      cssFile: 'lxgwwenkai-regular.css',
      subdir: 'lxgw-wenkai',
      outDir: fontsOut,
    }),
  ]
  writeFileSync(join(fontsOut, 'fonts.css'), `${sections.join('\n\n')}\n`, 'utf8')
}

await build({
  entryPoints: [`${directory}/src/index.ts`],
  outfile: `${directory}/lib/index.js`,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node24',
})
const previewStubPlugin = {
  name: 'exodus-strip-preview',
  setup(pluginBuild) {
    if (isPreview) return
    pluginBuild.onResolve({ filter: /\/preview\/state-gallery\.tsx$/ }, () => ({
      path: 'exodus-preview-stub',
      namespace: 'exodus-preview-stub',
    }))
    pluginBuild.onLoad({ filter: /.*/, namespace: 'exodus-preview-stub' }, () => ({
      contents: 'export function StateGallery() { return null }',
      loader: 'js',
    }))
  },
}

const clientBanner = {
  js: "window.__ModuleLoader__.load({id:'@exodus/native-client',factory:require=>{var module={exports:{}};var exports=module.exports;",
}
const clientFooter = { js: 'return module.exports;}});' }

async function buildClientBundle(outfile, previewEnabled) {
  await build({
    entryPoints: [`${directory}/src/client/index.tsx`],
    outfile,
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    loader: { '.css': 'text' },
    define: { __EXODUS_PREVIEW__: JSON.stringify(previewEnabled) },
    plugins: previewEnabled ? [] : [previewStubPlugin],
    external,
    sourcemap: true,
    banner: clientBanner,
    footer: clientFooter,
  })
}

await buildClientBundle(`${directory}/lib/client.js`, isPreview)
if (!isPreview) {
  await buildClientBundle(`${directory}/lib/client-preview.js`, true)
}
buildFontsBundle()
console.log(`Built native Client Loader exports (preview=${String(isPreview)}) and offline OFL fonts.`)

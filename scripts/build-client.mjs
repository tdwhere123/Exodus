import { build } from 'esbuild'

const directory = 'packages/native-client'
await build({
  entryPoints: [`${directory}/src/index.ts`], outfile: `${directory}/lib/index.js`,
  bundle: true, format: 'esm', platform: 'node', target: 'node24',
})
await build({
  entryPoints: [`${directory}/src/client/index.tsx`], outfile: `${directory}/lib/client.js`,
  bundle: true, format: 'cjs', platform: 'browser', target: 'es2022',
  jsx: 'automatic', external: ['react', 'react/jsx-runtime'], sourcemap: true,
  banner: { js: "window.__ModuleLoader__.load({id:'@exodus/native-client',factory:require=>{var module={exports:{}};var exports=module.exports;" },
  footer: { js: 'return module.exports;}});' },
})
console.log('Built native Client Loader exports.')

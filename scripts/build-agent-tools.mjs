import { build } from 'esbuild'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'build/tools')
await mkdir(out, { recursive: true })
for (const name of (await readdir(path.join(root, 'packages/tools'))).sort()) {
  const metadata = JSON.parse(await readFile(path.join(root, 'packages/tools', name, 'plugin.json'), 'utf8'))
  await build({ entryPoints: [path.join(root, 'packages/tools', name, 'src/index.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node22', minify: true,
    outfile: path.join(out, name + '.tool.js'), banner: { js: '/*! juliuTool:' + JSON.stringify(metadata) + ' */' } })
  console.log('Built tool:', name)
}

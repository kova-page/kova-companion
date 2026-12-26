#!/usr/bin/env node
const esbuild = require('esbuild')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const srcDir = path.join(root, 'src')
const outDir = path.join(root, 'out')
const argv = process.argv.slice(2)
const watch = argv.includes('--watch')
const testOnly = argv.includes('--test')
const prod = argv.includes('--prod')

function copyDir(from, to) {
  if (!fs.existsSync(from)) return
  fs.mkdirSync(to, { recursive: true })
  fs.cpSync(from, to, { recursive: true })
}

function copyStatic() {
  fs.mkdirSync(path.join(outDir, 'renderer'), { recursive: true })
  fs.copyFileSync(path.join(srcDir, 'renderer', 'index.html'), path.join(outDir, 'renderer', 'index.html'))
  fs.copyFileSync(path.join(srcDir, 'renderer', 'styles.css'), path.join(outDir, 'renderer', 'styles.css'))
  copyDir(path.join(srcDir, 'renderer', 'fonts'), path.join(outDir, 'renderer', 'fonts'))
  copyDir(path.join(srcDir, 'assets'), path.join(outDir, 'assets'))
}

async function buildTests() {
  const coreEntries = fs
    .readdirSync(path.join(srcDir, 'core'))
    .filter((f) => f.endsWith('.ts'))
    .map((f) => path.join(srcDir, 'core', f))
  const sharedEntries = fs
    .readdirSync(path.join(srcDir, 'shared'))
    .filter((f) => f.endsWith('.ts'))
    .map((f) => path.join(srcDir, 'shared', f))

  await esbuild.build({
    entryPoints: [path.join(srcDir, 'main.ts'), ...coreEntries, ...sharedEntries],
    outbase: srcDir,
    outdir: path.join(outDir, 'test'),
    bundle: false,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    sourcemap: 'inline',
  })
}

async function buildApp() {
  if (prod) fs.rmSync(outDir, { recursive: true, force: true })
  const common = {
    bundle: true,
    sourcemap: prod ? false : 'inline',
    minify: prod,
    logLevel: 'info',
  }

  const targets = [
    {
      entryPoints: [path.join(srcDir, 'index.ts')],
      outfile: path.join(outDir, 'index.js'),
      bundle: false,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      logLevel: 'info',
    },
    {
      ...common,
      entryPoints: [path.join(srcDir, 'main.ts')],
      outfile: path.join(outDir, 'main.js'),
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      external: ['electron', 'electron-updater', 'v8-compile-cache'],
    },
    {
      ...common,
      entryPoints: [path.join(srcDir, 'preload.ts')],
      outfile: path.join(outDir, 'preload.js'),
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      external: ['electron'],
    },
    {
      ...common,
      entryPoints: [path.join(srcDir, 'renderer', 'renderer.ts')],
      outfile: path.join(outDir, 'renderer', 'renderer.js'),
      platform: 'browser',
      format: 'iife',
      target: 'chrome134',
    },
  ]

  copyStatic()

  if (watch) {
    const contexts = await Promise.all(targets.map((cfg) => esbuild.context(cfg)))
    await Promise.all(contexts.map((ctx) => ctx.watch()))
    for (const file of [path.join(srcDir, 'renderer', 'index.html'), path.join(srcDir, 'renderer', 'styles.css')]) {
      fs.watch(file, () => {
        try {
          copyStatic()
        } catch {}
      })
    }
    console.log('Watching for changes...')
  } else {
    await Promise.all(targets.map((cfg) => esbuild.build(cfg)))
  }
}

;(async () => {
  if (testOnly) await buildTests()
  else await buildApp()
})().catch((err) => {
  console.error(err)
  process.exit(1)
})

#!/usr/bin/env node
const { execFileSync, execSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const argv = process.argv.slice(2)
const dryRun = argv.includes('--dry-run')

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { cwd: root, encoding: 'utf8', ...opts })
const runShell = (cmdline, opts = {}) => execSync(cmdline, { cwd: root, encoding: 'utf8', ...opts })
const tryRun = (cmd, args) => {
  try {
    return { ok: true, out: run(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] }).trim() }
  } catch (err) {
    return { ok: false, out: String(err.stdout || '').trim() }
  }
}
const step = (msg) => console.log(`\n\x1b[1m${msg}\x1b[0m`)
const info = (msg) => console.log(`  ${msg}`)
const die = (msg) => {
  console.error(`\n\x1b[31mrelease aborted:\x1b[0m ${msg}\n`)
  process.exit(1)
}

const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const tag = `v${version}`
console.log(`\nReleasing ${version} (tag ${tag})${dryRun ? '  [DRY RUN]' : ''}`)

step('Checking the working tree')
const dirty = run('git', ['status', '--porcelain']).trim()
if (dirty) die(`working tree is dirty - commit or stash first:\n${dirty}`)
info('clean')

step('Checking the branch')
const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
if (branch !== 'main') die(`on "${branch}" - releases are cut from main.`)
run('git', ['fetch', 'origin', '--quiet'])
const behind = tryRun('git', ['rev-list', '--count', 'HEAD..@{u}']).out
if (behind && behind !== '0') die(`main is ${behind} commit(s) behind origin - pull, then re-tag on top.`)
info('main, up to date with origin')

step('Checking the tag')
if (!tryRun('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`]).ok)
  die(`tag ${tag} does not exist. Run "npm version patch" (or minor/major) first.`)
const tagSha = tryRun('git', ['rev-list', '-n1', tag]).out
const headSha = tryRun('git', ['rev-parse', 'HEAD']).out
if (tagSha !== headSha)
  die(`tag ${tag} points at ${tagSha.slice(0, 8)} but HEAD is ${headSha.slice(0, 8)} - check out the tagged commit, or re-tag.`)
info(`${tag} -> ${tagSha.slice(0, 8)} (= HEAD)`)

step('Checking gh auth')
if (!tryRun('gh', ['--version']).ok) die('the GitHub CLI ("gh") is required - https://cli.github.com')
const token = tryRun('gh', ['auth', 'token'])
if (!token.ok || !token.out) die('gh is not authenticated - run "gh auth login"')
info('authenticated, token available for electron-builder')

step('Checking typecheck, lint, build and tests')
for (const script of ['typecheck', 'lint', 'build:prod', 'core:test']) {
  try {
    runShell(`npm run ${script}`, { stdio: ['ignore', 'ignore', 'inherit'] })
  } catch {
    die(`npm run ${script} failed - run it on its own to see why`)
  }
  info(`${script} passed`)
}

step('Fetching the bundled ffmpeg')
try {
  info(require('./fetch-ffmpeg').fetchFfmpeg({ check: dryRun }))
} catch (e) {
  die(e.message)
}

step('Pushing the commit and tag')
if (dryRun) info('would run: git push origin HEAD --follow-tags')
else {
  run('git', ['push', 'origin', 'HEAD', '--follow-tags'], { stdio: 'inherit' })
  info('pushed')
}

step('Ensuring the GitHub release exists')
const existing = tryRun('gh', ['release', 'view', tag, '--json', 'isDraft'])
if (existing.ok) {
  const isDraft = JSON.parse(existing.out).isDraft
  info(`${tag} already exists${isDraft ? ' as a draft' : ' and is LIVE'} - electron-builder will upload into it`)
} else {
  const notesFile = path.join(root, 'release-notes', `${version}.md`)
  const hasNotes = fs.existsSync(notesFile)
  const args = ['release', 'create', tag, '--title', version, '--draft', '--verify-tag']
  if (hasNotes) args.push('--notes-file', notesFile)
  else args.push('--generate-notes')
  info(hasNotes ? `notes from release-notes/${version}.md` : 'notes auto-generated from commits')
  if (dryRun) info(`would run: gh ${args.join(' ')}`)
  else {
    run('gh', args, { stdio: 'inherit' })
    info(`created ${tag} as a draft`)
  }
}

step('Building and uploading')
if (dryRun) {
  info('would run: npm run build:prod && electron-builder --win --publish always (with GH_TOKEN from gh)')
  console.log('\n\x1b[32mdry run complete - every check passed\x1b[0m\n')
  process.exit(0)
}
runShell('npx electron-builder --win --publish always', {
  stdio: 'inherit',
  env: { ...process.env, GH_TOKEN: token.out },
})

step('Verifying the published assets')
const assets = JSON.parse(tryRun('gh', ['release', 'view', tag, '--json', 'assets']).out || '{"assets":[]}')
const names = assets.assets.map((a) => a.name)
for (const n of names) info(n)
const missing = ['latest.yml', '.exe', '.exe.blockmap'].filter(
  (want) => !names.some((n) => (want.startsWith('.') ? n.endsWith(want) : n === want))
)
if (missing.length)
  die(`release ${tag} is missing ${missing.join(', ')} - auto-update would be broken. Re-run "npm run release" to finish the upload.`)

const latestYml = tryRun('gh', ['release', 'download', tag, '--pattern', 'latest.yml', '--output', '-'])
if (!latestYml.ok) die(`couldn't download latest.yml from ${tag} to check it`)
const ymlVersion = latestYml.out.match(/^version:\s*(\S+)/m)?.[1]
const ymlPath = latestYml.out.match(/^path:\s*(\S+)/m)?.[1]
if (ymlVersion !== version) die(`latest.yml says version ${ymlVersion}, not ${version} - auto-update would offer the wrong build.`)
if (!names.includes(ymlPath)) die(`latest.yml points at ${ymlPath}, which isn't among the uploaded assets.`)
info(`latest.yml -> ${ymlVersion}, ${ymlPath}`)

step('Publishing the release')
if (JSON.parse(tryRun('gh', ['release', 'view', tag, '--json', 'isDraft']).out || '{}').isDraft) {
  run('gh', ['release', 'edit', tag, '--draft=false', '--latest'], { stdio: 'inherit' })
  info('live - installed copies will pick it up on their next update check')
} else info('already live')
console.log(`\n\x1b[32m${version} released\x1b[0m  https://github.com/kova-page/kova-companion/releases/tag/${tag}\n`)

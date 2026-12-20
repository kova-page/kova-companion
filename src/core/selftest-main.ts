import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Module from 'node:module'
import k from './kovaaks'
import type { ActiveSnapshot, ApplyResult, Preset, PresetPicks } from '../shared/types'

const MAIN = path.join(__dirname, '..', 'main.js')
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kova-main-'))
process.env.APPDATA = path.join(TMP, 'appdata')
process.env.LOCALAPPDATA = path.join(TMP, 'localappdata')

interface TestEnv {
  root: string
  install: string
  userData: string
  running: boolean
  openDialog: { canceled: boolean; filePaths: string[] } | null
}

let env: TestEnv | null = null
k.findInstall = () => env!.install
k.isGameRunning = () => env!.running

const BOM = '\uFEFF'
const WEAPON_INI =
  BOM +
  'TracerVisible=true\nCrosshairFile=dot.png\nCrosshairColor=FFFFFFFF\nCrosshairScale=1.0\n' +
  'BodyHitSound=hit\nHeadHitSound=crit\nShootSound=shot\nEnableMissSound=false\nMissSound=miss\n' +
  'MissPitchShiftPerDeg=0.0\nOverrideSens=false\nHorizontalSens=40.0\nVerticalSens=40.0\n' +
  'SensScale=cm/360\nOverrideSensScaleString=cm/360\nZoomSensMultiplier=1.0\n\n' +
  '[pistol]\nUseDefaults=false\nCrosshairFile=section.png\nHorizontalSens=999.0\n'

const PRIMARY_JSON = JSON.stringify(
  {
    stringSettings: {
      'EStringSettingId::CurrentThemeName': 'Default',
      'EStringSettingId::WallMaterial': 'GRID',
      'EStringSettingId::FloorMaterial': 'GRID',
      'EStringSettingId::KillConfirmedSound': 'Pop1',
      'EStringSettingId::SensScaleString': 'cm/360',
      'EStringSettingId::PlayerName': 'tester',
    },
    floatSettings: {
      'EFloatSettingId::XSens': 40,
      'EFloatSettingId::YSens': 40,
      'EFloatSettingId::WallRoughness': 0.5,
      'EFloatSettingId::FOV': 103,
    },
    integerSettings: {
      'EIntegerSettingId::DPI': 800,
      'EIntegerSettingId::SkyPreset': 0,
      'EIntegerSettingId::WallMat': 3,
      'EIntegerSettingId::FloorMat': 3,
    },
    booleanSettings: { 'EBooleanSettingId::SolidSkyColor': false },
    vectorSettings: { 'EVectorSettingId::WallColor': { x: 0.5, y: 0.5, z: 0.5 } },
    colorSettings: { 'EColorSettingId::SkyColor': { r: 127, g: 127, b: 127, a: 255 } },
    keyBindings: { Fire: 'LeftMouseButton' },
  },
  null,
  '\t'
)

const theme = (themeName: string, wall: string, rough: number, tint: number, sky: number, solid: boolean) =>
  JSON.stringify(
    {
      themeName,
      wallMaterial: wall,
      wallRoughness: rough,
      wallTint: { x: tint, y: tint, z: tint },
      floorMaterial: wall,
      skyPresetId: sky,
      solidSkyColor: solid,
      skyColor: { b: 20 + sky, g: 10 + sky, r: 10 + sky, a: 255 },
      teamGlowUpHead: 1,
    },
    null,
    '\t'
  )

const THEMES: Record<string, string> = {
  'Default.json': theme('Default', 'GRID', 0.5, 0.5, 0, false),
  'Midnight.json': theme('Midnight', 'BLACK', 1, 0.04, 1, true),
  'Daylight.json': theme('Daylight', 'WHITE WOOD BOARD', 0.2, 0.9, 2, false),
  '!KovaPreset.json': theme('!KovaPreset - Old', 'GRID', 0.5, 0.5, 0, false),
}

const UI_JSON =
  '{"windowPositionSettings":[{"windowName":"FPS","position":{"x":10,"y":20}}],"windowScaleSettings":[{"windowName":"FPS","scale":1}]}'
const UI_A = '{"windowPositionSettings":[{"windowName":"FPS","position":{"x":111,"y":20}}]}'
const UI_B = '{"windowPositionSettings":[{"windowName":"FPS","position":{"x":222,"y":20}}]}'

const SEAM =
  '\n;module.exports.__test = { flushPending, doApplyPreset, readActiveMerged, deactivatePresets,' +
  ' setGameRunning: (v) => { gameRunningCache = v } }\n'

interface MainTestHooks {
  flushPending(opts?: { knownClosed?: boolean }): boolean
  doApplyPreset(preset: Preset): ApplyResult
  readActiveMerged(install: string): { active: ActiveSnapshot; pending: boolean }
  deactivatePresets(): { ok: boolean; queued?: boolean; error?: string }
  setGameRunning(v: boolean): void
}

interface NodeModuleInternal {
  _nodeModulePaths(from: string): string[]
  _load(request: string, parent: unknown, isMain: boolean): unknown
  _compile(code: string, filename: string): void
}

function boot(tag: string) {
  const root = fs.mkdtempSync(path.join(TMP, `${tag}-`))
  const install = path.join(root, 'FPSAimTrainer')
  const sg = path.join(install, 'Saved', 'SaveGames')
  fs.mkdirSync(path.join(sg, 'Themes'), { recursive: true })
  fs.writeFileSync(path.join(sg, 'weaponsettings.ini'), WEAPON_INI)
  fs.writeFileSync(path.join(sg, 'PrimaryUserSettings.json'), PRIMARY_JSON)
  fs.writeFileSync(path.join(sg, 'UI.json'), UI_JSON)
  for (const [f, s] of Object.entries(THEMES)) fs.writeFileSync(path.join(sg, 'Themes', f), s)
  const userData = path.join(root, 'userData')
  fs.mkdirSync(userData)

  const handlers: Record<string, (_e: unknown, ...args: unknown[]) => unknown> = {}
  const noop = () => {}
  const electron = {
    app: {
      getPath: (name: string) => (name === 'userData' ? userData : path.join(root, `electron-${name}`)),
      setPath: noop,
      requestSingleInstanceLock: () => true,
      exit: noop,
      quit: noop,
      on: noop,
      whenReady: () => new Promise(noop),
      getVersion: () => '0.0.0-test',
      isPackaged: false,
      commandLine: { appendSwitch: noop },
    },
    ipcMain: { handle: (ch: string, fn: (_e: unknown, ...args: unknown[]) => unknown) => (handlers[ch] = fn), on: noop },
    globalShortcut: { register: () => true, unregisterAll: noop, isRegistered: () => true },
    shell: { openExternal: noop, showItemInFolder: noop },
    dialog: {
      showOpenDialog: async () => env!.openDialog || { canceled: true, filePaths: [] },
      showSaveDialog: async () => ({ canceled: true }),
    },
    safeStorage: { isEncryptionAvailable: () => false },
    BrowserWindow: function () {},
    Tray: function () {},
    Notification: Object.assign(function () {}, { isSupported: () => false }),
    Menu: { buildFromTemplate: (t: unknown) => t },
  }

  env = { root, install, userData, running: false, openDialog: null }
  const Mod = Module as unknown as {
    new (id: string, parent: unknown): NodeModuleInternal & { filename: string; paths: string[]; exports: { __test: MainTestHooks } }
    _nodeModulePaths(from: string): string[]
    _load(request: string, parent: unknown, isMain: boolean): unknown
  }
  const m = new Mod(MAIN, module)
  m.filename = MAIN
  m.paths = Mod._nodeModulePaths(path.dirname(MAIN))
  const origLoad = Mod._load
  Mod._load = function (req: string, parent: unknown, isMain: boolean) {
    return req === 'electron' ? electron : origLoad.call(this, req, parent, isMain)
  }
  try {
    m._compile(fs.readFileSync(MAIN, 'utf8') + SEAM, MAIN)
  } finally {
    Mod._load = origLoad
  }
  const t = m.exports.__test

  const file = (name: string) => path.join(sg, name)
  const read = (name: string) => fs.readFileSync(file(name), 'utf8')
  const json = (s: string) => JSON.parse(s.replace(/^\uFEFF/, '')) as Record<string, unknown>

  return {
    ...env,
    t,
    invoke: <T = unknown>(ch: string, ...args: unknown[]): T => handlers[ch]({}, ...args) as T,
    setRunning(v: boolean) {
      env!.running = v
      t.setGameRunning(v)
    },
    read,
    weapon: () => k.readWeapon(install),
    primary: () => k.readPrimary(install),
    primaryRaw: () => json(read('PrimaryUserSettings.json')),
    selected: () => k.readPrimary(install).stringSettings?.CurrentThemeName,
    proxy: () => json(read('Themes/!KovaPreset.json')),
    pending(): Record<string, unknown> | null {
      try {
        return JSON.parse(fs.readFileSync(path.join(userData, 'pending.json'), 'utf8')) as Record<string, unknown>
      } catch {
        return null
      }
    },
    baseline: (n: string) => fs.readFileSync(path.join(userData, 'baseline', `${n}.bak`), 'utf8'),
    hasBaseline: () => fs.existsSync(path.join(userData, 'baseline', 'weapon.bak')),
    build(picks: PresetPicks): Preset {
      const presets = this.invoke<Preset[]>('presets:build', picks)
      return presets.find((p) => p.name === picks.name)!
    },
  }
}

const tests: [string, () => void | Promise<void>][] = []
const test = (name: string, fn: () => void | Promise<void>) => tests.push([name, fn])

test('apply closed: weapon, primary and proxy written, name == selection', () => {
  const h = boot('t1')
  const A = h.build({ name: 'A', theme: 'Daylight', crosshair: 'cross2.png', sens: 35 })
  const r = h.t.doApplyPreset(A)
  assert.equal(r.running, false)
  assert.equal(r.theme, 'applied')
  assert.equal(r.weaponChanged, true)
  assert.deepEqual(r.launchOnly, [{ field: 'sens', value: 35 }])

  const ini = h.read('weaponsettings.ini')
  assert.ok(ini.startsWith(BOM))
  assert.match(ini, /^CrosshairFile=cross2\.png$/m)
  assert.ok(ini.endsWith('[pistol]\nUseDefaults=false\nCrosshairFile=section.png\nHorizontalSens=999.0\n'))

  const want = '!KovaPreset - Daylight'
  assert.equal(h.selected(), want)
  assert.equal(h.proxy().themeName, want)
  assert.equal(h.proxy().wallMaterial, 'WHITE WOOD BOARD')
  assert.deepEqual(h.proxy().wallTint, { x: 0.9, y: 0.9, z: 0.9 })
  const p = h.primary()
  assert.equal(p.stringSettings?.WallMaterial, 'WHITE WOOD BOARD')
  assert.equal(p.floatSettings?.XSens, 35)
  assert.deepEqual(p.colorSettings?.SkyColor, { b: 22, g: 12, r: 12, a: 255 })
  const raw = h.primaryRaw() as { stringSettings: Record<string, string>; keyBindings: Record<string, string> }
  assert.equal(raw.stringSettings['EStringSettingId::PlayerName'], 'tester')
  assert.deepEqual(raw.keyBindings, { Fire: 'LeftMouseButton' })
  assert.equal(h.pending(), null)
  assert.equal(h.baseline('primary'), PRIMARY_JSON)
})

test('apply running: settings file untouched, queued with proxyName, flushed consistent', () => {
  const h = boot('t2')
  const A = h.build({ name: 'A', theme: 'Midnight' })
  const B = h.build({ name: 'B', theme: 'Daylight', crosshair: 'cross2.png' })
  h.t.doApplyPreset(A)
  const launchName = '!KovaPreset - Midnight'
  assert.equal(h.proxy().themeName, launchName)

  h.setRunning(true)
  const primaryBefore = h.read('PrimaryUserSettings.json')
  const r = h.t.doApplyPreset(B)
  assert.equal(r.running, true)
  assert.equal(r.theme, 'live')
  assert.equal(r.queued, true)
  assert.equal(h.read('PrimaryUserSettings.json'), primaryBefore)
  assert.equal(h.weapon().CrosshairFile, 'cross2.png')
  assert.equal(h.proxy().themeName, launchName)
  assert.equal(h.proxy().wallMaterial, 'WHITE WOOD BOARD')
  const q = h.pending() as { primary: { proxyName?: string; stringSettings: Record<string, string> }; weapon: Record<string, string> }
  assert.equal(q.primary.proxyName, '!KovaPreset - Daylight')
  assert.equal(q.primary.stringSettings.CurrentThemeName, '!KovaPreset - Daylight')
  assert.equal(q.weapon.CrosshairFile, 'cross2.png')

  h.setRunning(false)
  fs.writeFileSync(path.join(h.install, 'Saved', 'SaveGames', 'weaponsettings.ini'), WEAPON_INI)
  assert.equal(h.t.flushPending(), true)
  assert.equal(h.selected(), '!KovaPreset - Daylight')
  assert.equal(h.proxy().themeName, h.selected())
  assert.equal(h.primary().stringSettings?.WallMaterial, 'WHITE WOOD BOARD')
  assert.equal(h.weapon().CrosshairFile, 'cross2.png')
  assert.equal(h.pending(), null)

  const h2 = boot('t2b')
  const B2 = h2.build({ name: 'B', theme: 'Daylight' })
  h2.setRunning(true)
  assert.equal(h2.t.doApplyPreset(B2).theme, 'arming')
  assert.equal(h2.selected(), 'Default')
  assert.equal(h2.proxy().themeName, '!KovaPreset - Old')
  h2.setRunning(false)
  h2.t.flushPending()
  assert.equal(h2.selected(), '!KovaPreset - Daylight')
  assert.equal(h2.proxy().themeName, '!KovaPreset - Daylight')
})

test('second mid-session apply with the same theme keeps the queued proxyName', () => {
  const h = boot('t3')
  const A = h.build({ name: 'A', theme: 'Midnight' })
  const B = h.build({ name: 'B', theme: 'Daylight' })
  const C = h.build({ name: 'C', theme: 'Daylight', crosshair: 'cross3.png' })
  h.t.doApplyPreset(A)
  h.setRunning(true)
  h.t.doApplyPreset(B)
  assert.equal((h.pending() as { primary: { proxyName?: string } }).primary.proxyName, '!KovaPreset - Daylight')
  const r = h.t.doApplyPreset(C)
  assert.equal(r.theme, 'nochange')
  const q = h.pending() as { primary: { proxyName?: string; stringSettings: Record<string, string> }; weapon: Record<string, string> }
  assert.equal(q.primary.proxyName, '!KovaPreset - Daylight')
  assert.equal(q.primary.stringSettings.CurrentThemeName, '!KovaPreset - Daylight')
  assert.equal(q.weapon.CrosshairFile, 'cross3.png')
  h.setRunning(false)
  h.t.flushPending()
  assert.equal(h.selected(), '!KovaPreset - Daylight')
  assert.equal(h.proxy().themeName, '!KovaPreset - Daylight')
})

test('restore while running, then apply: baseline stays the original setup', () => {
  const h = boot('t4')
  const A = h.build({ name: 'A', theme: 'Daylight', crosshair: 'cross2.png', sens: 35 })
  const B = h.build({ name: 'B', theme: 'Midnight', sens: 7.7 })
  const proxyOrig = THEMES['!KovaPreset.json']
  h.t.doApplyPreset(A)
  assert.equal(h.proxy().themeName, '!KovaPreset - Daylight')

  h.setRunning(true)
  const r = h.t.deactivatePresets()
  assert.deepEqual(r, { ok: true, queued: true })
  assert.equal(h.read('weaponsettings.ini'), WEAPON_INI)
  assert.equal(h.proxy().themeName, '!KovaPreset - Daylight')
  assert.equal(h.selected(), '!KovaPreset - Daylight')
  assert.equal(h.pending()?.primaryRaw, PRIMARY_JSON)
  assert.equal(h.hasBaseline(), false)

  h.t.doApplyPreset(B)
  assert.equal(h.baseline('primary'), PRIMARY_JSON)
  assert.equal(h.baseline('weapon'), WEAPON_INI)
  assert.equal(h.baseline('proxy'), proxyOrig)
  assert.equal(h.baseline('ui'), UI_JSON)
  assert.equal(h.proxy().themeName, '!KovaPreset - Daylight')
  assert.equal(h.proxy().wallMaterial, 'BLACK')

  h.setRunning(false)
  h.t.flushPending()
  assert.equal(h.selected(), '!KovaPreset - Midnight')
  assert.equal(h.proxy().themeName, '!KovaPreset - Midnight')
  assert.equal(h.primary().floatSettings?.XSens, 7.7)

  assert.deepEqual(h.t.deactivatePresets(), { ok: true, queued: false })
  assert.equal(h.read('weaponsettings.ini'), WEAPON_INI)
  assert.equal(h.read('PrimaryUserSettings.json'), PRIMARY_JSON)
  assert.equal(h.read('Themes/!KovaPreset.json'), proxyOrig)
  assert.equal(h.read('UI.json'), UI_JSON)
  assert.equal(h.pending(), null)
})

test('sens-only preset leaves the proxy and the theme selection alone', () => {
  const h = boot('t5')
  const A = h.build({ name: 'A', theme: 'Daylight' })
  h.t.doApplyPreset(A)
  const proxyBefore = h.read('Themes/!KovaPreset.json')
  const sensOnly: Preset = { id: 'x', name: 'sens only', weapon: {}, primary: { floatSettings: { XSens: 3.3, YSens: 3.3 } } }

  const r = h.t.doApplyPreset(structuredClone(sensOnly))
  assert.equal(r.theme, 'nochange')
  assert.equal(h.read('Themes/!KovaPreset.json'), proxyBefore)
  assert.equal(h.selected(), '!KovaPreset - Daylight')
  assert.equal(h.primary().floatSettings?.XSens, 3.3)
  assert.equal(h.primary().stringSettings?.WallMaterial, 'WHITE WOOD BOARD')

  h.setRunning(true)
  h.t.doApplyPreset({ ...structuredClone(sensOnly), primary: { floatSettings: { XSens: 4.4, YSens: 4.4 } } })
  assert.equal(h.read('Themes/!KovaPreset.json'), proxyBefore)
  const q = h.pending() as { primary: { proxyName?: string; stringSettings?: Record<string, string> } }
  assert.equal(q.primary.proxyName, undefined)
  assert.equal(q.primary.stringSettings?.CurrentThemeName, undefined)
  h.setRunning(false)
  h.t.flushPending()
  assert.equal(h.read('Themes/!KovaPreset.json'), proxyBefore)
  assert.equal(h.selected(), '!KovaPreset - Daylight')
  assert.equal(h.primary().floatSettings?.XSens, 4.4)

  const skyOnly: Preset = { id: 'y', name: 'sky only', weapon: {}, primary: { colorSettings: { SkyColor: { r: 1, g: 2, b: 3, a: 255 } } } }
  h.t.doApplyPreset(skyOnly)
  assert.equal(h.read('Themes/!KovaPreset.json'), proxyBefore)
  assert.equal(h.selected(), '!KovaPreset - Daylight')
})

test('a sens-only apply mid-session keeps the theme switch the previous apply queued', () => {
  const h = boot('t5b')
  const A = h.build({ name: 'A', theme: 'Daylight' })
  h.setRunning(true)
  h.t.doApplyPreset(A)
  const armed = (h.pending() as { primary: { proxyName?: string; stringSettings: Record<string, string> } }).primary
  assert.equal(typeof armed.proxyName, 'string')

  const r = h.t.doApplyPreset({ id: 'x', name: 'sens only', weapon: {}, primary: { floatSettings: { XSens: 5.5, YSens: 5.5 } } })
  assert.equal(r.theme, 'nochange')
  const q = h.pending() as { primary: { proxyName?: string; stringSettings: Record<string, string> }; presetId: string }
  assert.equal(q.primary.proxyName, armed.proxyName)
  assert.equal(q.primary.stringSettings.CurrentThemeName, armed.stringSettings.CurrentThemeName)
  assert.equal(q.presetId, 'x')

  h.setRunning(false)
  h.t.flushPending()
  assert.equal(h.selected(), armed.proxyName)
  assert.equal(h.primary().floatSettings?.XSens, 5.5)
})

test('capture while a queued primary carries proxyName saves no proxyName junk', () => {
  const h = boot('t6')
  const A = h.build({ name: 'A', theme: 'Midnight' })
  const B = h.build({ name: 'B', theme: 'Daylight' })
  h.t.doApplyPreset(A)
  h.setRunning(true)
  h.t.doApplyPreset(B)
  assert.equal(typeof (h.pending() as { primary: { proxyName?: string } }).primary.proxyName, 'string')

  const { active, pending } = h.t.readActiveMerged(h.install)
  assert.equal(pending, true)
  assert.ok(!('proxyName' in active.primary))
  assert.equal(active.primary.stringSettings?.CurrentThemeName, '!KovaPreset - Daylight')
  assert.ok(!('proxyName' in h.invoke<{ active: ActiveSnapshot }>('state').active.primary))

  const D = h.invoke<Preset[]>('presets:capture', 'D').find((p) => p.name === 'D')!
  assert.ok(!('proxyName' in D.primary))
  for (const [section, v] of Object.entries(D.primary)) assert.equal(typeof v, 'object', `${section} is a section`)
  const stored = (JSON.parse(fs.readFileSync(path.join(h.userData, 'presets.json'), 'utf8')) as { presets: Preset[] }).presets
  assert.ok(!('proxyName' in stored.find((p) => p.name === 'D')!.primary))
})

test('hud:save closed drops a stale queued layout', () => {
  const h = boot('t7')
  const B = h.build({ name: 'B', theme: 'Daylight' })
  h.setRunning(true)
  h.t.doApplyPreset(B)
  assert.deepEqual(h.invoke('hud:save', UI_A), { status: 'queued' })
  assert.equal(h.read('UI.json'), UI_JSON)
  assert.equal(h.pending()?.ui, UI_A)
  assert.ok(h.pending()?.primary)

  h.setRunning(false)
  assert.deepEqual(h.invoke('hud:save', UI_B), { status: 'applied' })
  assert.equal(h.read('UI.json'), UI_B)
  const q = h.pending()
  assert.ok(q && !('ui' in q))
  assert.ok(q?.primary)
  h.t.flushPending()
  assert.equal(h.read('UI.json'), UI_B)

  h.setRunning(true)
  h.invoke('hud:save', UI_A)
  h.setRunning(false)
  h.invoke('hud:save', UI_B)
  assert.equal(h.pending(), null)
  assert.deepEqual(h.invoke('hud:save', '[]'), { status: 'invalid' })
})

test('presets:import sanitizes hostile presets', async () => {
  const h = boot('t8')
  const file = path.join(h.root, 'hostile.kovapreset.json')
  fs.writeFileSync(
    file,
    JSON.stringify({
      kovapreset: 1,
      presets: [
        {
          id: 'stolen-id',
          name: 'evil',
          hotkey: 'Ctrl+A',
          weapon: { CrosshairFile: '..\\..\\evil.png', BodyHitSound: 'C:\\x', CrosshairScale: '1.5', Junk: 'x' },
          primary: {
            proxyName: '!KovaPreset - x',
            stringSettings: { CurrentThemeName: 'a/../b', KillConfirmedSound: 'Pop2', SpawnSound: 'a\nb' },
            floatSettings: { XSens: 'NaN', YSens: 12 },
            integerSettings: { DPI: -1 },
            vectorSettings: { WallColor: { x: 1e9, y: 0, z: 0 } },
            colorSettings: { SkyColor: { r: 300, g: 2, b: 3, a: 255 } },
            junkSettings: { a: 1 },
          },
        },
        { name: 'nothing usable', weapon: { Junk: 1 } },
      ],
    })
  )
  env!.openDialog = { canceled: false, filePaths: [file] }
  const r = await h.invoke<Promise<{ ok: boolean; count: number; presets: Preset[] }>>('presets:import')
  assert.equal(r.ok, true)
  assert.equal(r.count, 1)
  const p = r.presets.find((x) => x.name === 'evil')!
  assert.notEqual(p.id, 'stolen-id')
  assert.equal(p.hotkey, undefined)
  assert.deepEqual(p.weapon, { CrosshairScale: '1.5' })
  assert.deepEqual(p.primary, {
    stringSettings: { KillConfirmedSound: 'Pop2' },
    floatSettings: { YSens: 12 },
  })

  h.t.doApplyPreset(p)
  assert.ok(!h.read('weaponsettings.ini').includes('evil'))
  assert.equal(h.weapon().CrosshairScale, '1.5')
  assert.equal(h.selected(), 'Default')
  assert.equal(h.read('Themes/!KovaPreset.json'), THEMES['!KovaPreset.json'])

  env!.openDialog = null
  assert.deepEqual(await h.invoke('presets:import'), { ok: false, canceled: true })
})

;(async () => {
  let failed = 0
  for (const [name, fn] of tests) {
    try {
      await fn()
      console.log(`main: ${name}: ok`)
    } catch (e) {
      failed++
      const err = e as Error
      console.error(`main: ${name}: FAILED\n${err.stack || err}`)
    }
  }
  fs.rmSync(TMP, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
})()

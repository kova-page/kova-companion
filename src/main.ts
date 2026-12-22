import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  dialog,
  globalShortcut,
  ipcMain,
  powerMonitor,
  safeStorage,
  screen,
  session,
  shell,
  type MenuItemConstructorOptions,
} from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import k from './core/kovaaks'
import * as companion from './core/companion'
import * as progress from './core/progress'
import * as history from './core/history'
import * as clipper from './core/clipper'
import * as store from './core/presets'
import * as logger from './core/log'
import type {
  ActiveSnapshot,
  ApplyMode,
  ApplyResult,
  AppSettings,
  BenchmarkMeta,
  BenchmarkScenario,
  ChallengeTeam,
  ClipMode,
  ClipRecord,
  ClipSettings,
  FollowUpResult,
  InstallOptions,
  KovaState,
  KovaUser,
  LaunchOnlyField,
  ObsStatus,
  Preset,
  PresetPicks,
  PrimarySettings,
  SnipeEntry,
  ThemeApplyStatus,
  TournamentCurrent,
  TournamentPast,
  WeaponSettings,
} from './shared/types'

const log = logger.log
const STEAM_APP_ID = '824270'

interface PendingPayload {
  weapon?: WeaponSettings
  weaponRaw?: string
  primary?: PrimarySettings | null
  primaryRaw?: string
  proxyRaw?: string
  ui?: string
  presetId?: string | null
}

interface BenchmarkPayload extends BenchmarkMeta {
  scenarios: BenchmarkScenario[]
  scoresUnavailable?: boolean
}

interface TournamentsPayload {
  current: TournamentCurrent[]
  past: TournamentPast[]
}

interface ChallengePayload {
  teams: ChallengeTeam[]
}

interface PendingClipJob {
  run: progress.StatsRun
  reason: clipper.ClipReason
  savedAt: number
}

// Migrate legacy userData dir before single-instance lock
{
  const dataDir = path.join(app.getPath('appData'), 'kova-companion')
  const legacyDir = path.join(app.getPath('appData'), 'kovapreset')
  if (!fs.existsSync(dataDir) && fs.existsSync(legacyDir)) {
    try {
      fs.renameSync(legacyDir, dataDir)
    } catch {}
  }
  app.setPath('userData', !fs.existsSync(dataDir) && fs.existsSync(legacyDir) ? legacyDir : dataDir)
}

if (!app.requestSingleInstanceLock()) {
  app.exit(0)
} else {
  app.on('second-instance', () => showWindow())
}

const CHROMIUM_MEMORY_FEATURES = [
  'VizBufferQueueDiscardOnVisibilityChange',
  'ClearCanvasResourcesInBackground',
  'V8FlushCodeBasedOnTabVisibility',
  'V8FlushBytecode',
  'V8FlushBaselineCode',
  'TrimImperceptibleProcess',
  'ForwardMemoryPressureToBlinkIsolates',
  'ReleaseResourceDecodedDataOnMemoryPressure',
  'ReleaseResourceStrongReferencesOnMemoryPressure',
]

app.commandLine.appendSwitch('enable-low-end-device-mode')
app.commandLine.appendSwitch('aggressive-cache-discard')
app.commandLine.appendSwitch('disable-back-forward-cache')
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('disable-gpu-early-init')
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
app.commandLine.appendSwitch('disk-cache-size', '1048576')
app.commandLine.appendSwitch('skia-font-cache-limit-mb', '1')
app.commandLine.appendSwitch('skia-resource-cache-limit-mb', '16')
app.commandLine.appendSwitch('force-gpu-mem-discardable-limit-mb', '16')
app.commandLine.appendSwitch('gpu-program-cache-size-kb', '512')
app.commandLine.appendSwitch('renderer-process-limit', '1')
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=128 --optimize-for-size')
app.commandLine.appendSwitch('enable-features', CHROMIUM_MEMORY_FEATURES.join(','))

let win: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false

let installCache: string | null = null
let installMissAt = 0
const INSTALL_RETRY_MS = 60_000

function findInstall(rescan?: boolean): string | null {
  if (rescan) installCache = null
  if (!installCache && (rescan || Date.now() - installMissAt > INSTALL_RETRY_MS)) {
    installCache = k.findInstall()
    installMissAt = installCache ? 0 : Date.now()
  }
  return installCache
}

let gameRunningCache = !!k.isGameRunning()
const gameRunning = (): boolean => gameRunningCache

function gameRunningNow(): boolean {
  const running = k.isGameRunning()
  if (running !== null) noteGameRunning(running)
  return gameRunningCache
}

let gameStartedAt: number | null = null
function noteGameRunning(running: boolean, clean = true): void {
  const was = gameRunningCache
  gameRunningCache = running
  if (running && gameStartedAt == null) gameStartedAt = Date.now()
  if (running && !was) kovaLiveStart()
  updateTrayIcon()
  const closed = was && !running && clean && !restartInFlight
  if (closed) kovaLiveStop()
  if (closed) {
    onGameClosed(gameStartedAt).catch((e: unknown) => log('recap failed', (e as Error)?.message))
    gameStartedAt = null
  }
}

let lastWatchTry = 0
function pollGameRunning(): void {
  execFile('tasklist', k.TASKLIST_ARGS, { windowsHide: true }, (err, out) => {
    noteGameRunning(!err && k.tasklistSaysRunning(out), !err)
    if (gameRunningCache && Date.now() - lastWatchTry > 60_000 && ((kovaToken && !kovaWatcher) || !statsWatcher)) {
      lastWatchTry = Date.now()
      if (kovaToken && !kovaWatcher) startKovaSync()
      if (!statsWatcher) startStatsWatch()
    }
  })
}

let optionsCache: { install: string; at: number; value: InstallOptions } | null = null
const OPTIONS_TTL_MS = 30_000
function listOptionsCached(install: string, rescan?: boolean): InstallOptions {
  if (rescan || !optionsCache || optionsCache.install !== install || Date.now() - optionsCache.at > OPTIONS_TTL_MS)
    optionsCache = { install, at: Date.now(), value: k.listOptions(install) }
  return optionsCache.value
}

const WIN_DEFAULT_W = 940
const WIN_DEFAULT_H = 680
const WIN_MIN_W = 720
const WIN_MIN_H = 520

function clampBoundsToWorkArea(
  bounds: { x: number; y: number; width: number; height: number },
  wa: { x: number; y: number; width: number; height: number }
): { x: number; y: number; width: number; height: number } {
  const width = Math.min(bounds.width, wa.width)
  const height = Math.min(bounds.height, wa.height)
  const x = Math.max(wa.x, Math.min(bounds.x, wa.x + wa.width - width))
  const y = Math.max(wa.y, Math.min(bounds.y, wa.y + wa.height - height))
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }
}

function fitWindowToDisplay(w: BrowserWindow): void {
  if (w.isDestroyed() || w.isMinimized()) return
  const bounds = w.getBounds()
  const wa = screen.getDisplayMatching(bounds).workArea
  w.setMinimumSize(Math.min(WIN_MIN_W, wa.width), Math.min(WIN_MIN_H, wa.height))
  const next = clampBoundsToWorkArea(bounds, wa)
  if (next.x !== bounds.x || next.y !== bounds.y || next.width !== bounds.width || next.height !== bounds.height)
    w.setBounds(next)
}

function createWindow(): void {
  const wa = screen.getPrimaryDisplay().workAreaSize
  const minWidth = Math.min(WIN_MIN_W, wa.width)
  const minHeight = Math.min(WIN_MIN_H, wa.height)
  win = new BrowserWindow({
    width: Math.max(minWidth, Math.min(WIN_DEFAULT_W, wa.width)),
    height: Math.max(minHeight, Math.min(WIN_DEFAULT_H, wa.height)),
    minWidth,
    minHeight,
    backgroundColor: '#111114',
    title: 'kova companion',
    icon: path.join(__dirname, 'assets', 'app.ico'),
    show: !process.argv.includes('--hidden'),
    frame: false,
    maximizable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: true,
    },
  })
  win.removeMenu()
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error')
      log('renderer error', e.message, `${String(e.sourceId).split(/[\\/]/).pop()}:${e.lineNumber}`)
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const indexFile = path.join(__dirname, 'renderer', 'index.html')
  const indexUrl = pathToFileURL(indexFile).toString()
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== indexUrl) e.preventDefault()
  })
  win.loadFile(indexFile)
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    win?.hide()
    const s = loadSettings()
    if (!s.trayTipShown && tray) {
      tray.displayBalloon({
        title: 'kova companion is still running',
        content: 'Hotkeys stay active. Right-click the tray icon to apply presets or quit.',
      })
      saveSettings({ ...s, trayTipShown: true })
    }
  })
}

function showWindow(): void {
  if (!win || win.isDestroyed()) createWindow()
  else {
    if (win.isMinimized()) win.restore()
    fitWindowToDisplay(win)
    win.show()
    win.focus()
  }
}

function requireInstall(): string {
  const install = findInstall()
  if (!install) throw new Error("KovaaK's install not found. Is it installed via Steam?")
  return install
}

const userData = (): string => app.getPath('userData')
const pendingFile = (): string => path.join(userData(), 'pending.json')

const SETTINGS_DEFAULTS: AppSettings = {
  autoRestart: false,
  trayTipShown: false,
  onboarded: false,
  snipeAlerts: true,
  pbPopups: true,
}
const settingsFile = (): string => path.join(userData(), 'settings.json')
function loadSettings(): AppSettings {
  try {
    return { ...SETTINGS_DEFAULTS, ...(JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) as Partial<AppSettings>) }
  } catch {
    return { ...SETTINGS_DEFAULTS }
  }
}
function saveSettings(s: AppSettings): void {
  k.writeFileAtomic(settingsFile(), JSON.stringify(s, null, 2))
}

const REENTER_HOP_MS = 2500
const windowUnseen = (): boolean => !win || !win.isVisible() || win.isMinimized() || !win.isFocused()

const scenarioLink = (name: string, challenge?: boolean): string =>
  `steam://run/${STEAM_APP_ID}/?action=jump-to-scenario;name=${encodeURIComponent(name)}${challenge ? ';mode=challenge' : ''}`

function reenterTargets(install: string | null): [string | undefined, string | undefined] {
  if (!install) return [undefined, undefined]
  const recent = k.recentScenariosFromStats(install)
  const scenario = k.currentScenario(install) || recent[0]
  return [scenario, recent.find((s) => s !== scenario)]
}

async function doRestartScenario(): Promise<{ ok: boolean; scenario?: string; hopped?: boolean; error?: string }> {
  if (!gameRunning()) return { ok: false, error: "KovaaK's isn't running." }
  const [scenario, parking] = reenterTargets(findInstall())
  if (!scenario) return { ok: false, error: 'No scenario loaded yet - re-enter the scenario by hand.' }
  if (parking) {
    shell.openExternal(scenarioLink(parking, false))
    setTimeout(() => shell.openExternal(scenarioLink(scenario, true)), REENTER_HOP_MS)
  } else {
    shell.openExternal(scenarioLink(scenario, true))
  }
  return { ok: true, scenario, hopped: !!parking }
}

const CLOSE_POLL_MS = 500
const CLOSE_TIMEOUT_MS = 20000

function closeGame(): Promise<void> {
  return new Promise((resolve) => {
    execFile('taskkill', ['/IM', k.GAME_WINDOW_EXE], { windowsHide: true }, () => resolve())
  })
}

function waitForExit(): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now()
    const tick = () => {
      execFile('tasklist', k.TASKLIST_ARGS, { windowsHide: true }, (err, out) => {
        if (err || !k.tasklistSaysRunning(out)) return resolve(true)
        if (Date.now() - started > CLOSE_TIMEOUT_MS) return resolve(false)
        setTimeout(tick, CLOSE_POLL_MS)
      })
    }
    tick()
  })
}

let restartInFlight = false

async function doRestartGame(): Promise<{ ok: boolean; scenario?: string | null; error?: string }> {
  if (restartInFlight) return { ok: false, error: 'A restart is already in progress.' }
  if (!gameRunning()) return { ok: false, error: "KovaaK's isn't running." }
  restartInFlight = true
  try {
    return await restartGameInner()
  } finally {
    restartInFlight = false
  }
}

async function restartGameInner(): Promise<{ ok: boolean; scenario?: string | null; error?: string }> {
  const [scenario] = reenterTargets(findInstall())
  await closeGame()
  if (!(await waitForExit())) {
    log('restart: game did not close within timeout')
    return {
      ok: false,
      error: "KovaaK's didn't close - it may be showing a prompt. Close it and the queued settings apply automatically.",
    }
  }
  gameRunningCache = false
  flushPendingIfPossible()
  log('restart: relaunching', scenario || '(no scenario)')
  if (!scenario) {
    shell.openExternal(`steam://run/${STEAM_APP_ID}`)
    return { ok: true, scenario: null }
  }
  shell.openExternal(scenarioLink(scenario, true))
  return { ok: true, scenario }
}

const APPLY_MODES = new Set<ApplyMode>(['manual', 'reenter', 'restart'])
function applyMode(): ApplyMode {
  const s = loadSettings()
  if (s.applyMode && APPLY_MODES.has(s.applyMode)) return s.applyMode
  return s.autoRestart ? 'reenter' : 'manual'
}

async function runApplyFollowUp(result: ApplyResult): Promise<FollowUpResult> {
  if (!result.running) return { mode: 'manual' }
  const mode = applyMode()
  if (mode === 'restart' && result.queued) {
    const r = await doRestartGame()
    return { mode: 'restart', ok: r.ok, error: r.error, scenario: r.scenario }
  }
  if ((mode === 'reenter' || mode === 'restart') && result.weaponChanged) {
    const r = await doRestartScenario()
    return { mode: 'reenter', ok: r.ok, error: r.error, scenario: r.scenario }
  }
  return { mode: 'manual' }
}

function setPending(pending: PendingPayload): void {
  k.writeFileAtomic(pendingFile(), JSON.stringify(pending))
}
function readPending(): PendingPayload | null {
  try {
    return JSON.parse(fs.readFileSync(pendingFile(), 'utf8')) as PendingPayload
  } catch {
    return null
  }
}
function clearPending(): void {
  try {
    fs.unlinkSync(pendingFile())
  } catch {}
}

let lastFlushError = ''
function flushPendingIfPossible(opts?: { knownClosed?: boolean }): boolean {
  try {
    const r = flushPending(opts)
    lastFlushError = ''
    return r
  } catch (e) {
    const msg = String((e as Error)?.message || e)
    if (msg !== lastFlushError) {
      lastFlushError = msg
      log('flush failed (will retry)', e)
    }
    return false
  }
}

function flushPending({ knownClosed = false }: { knownClosed?: boolean } = {}): boolean {
  if (!fs.existsSync(pendingFile())) return false
  const pending = readPending()
  if (!pending) return false
  if (gameRunning()) return false
  if (!knownClosed && gameRunningNow()) return false
  const install = findInstall()
  if (!install) return false
  const p = k.paths(install)
  if (pending.proxyRaw != null) k.writeFileAtomic(p.proxy, pending.proxyRaw)
  if (pending.primaryRaw != null) {
    k.writeFileAtomic(p.primary, pending.primaryRaw)
  } else if (pending.primary) {
    const name = pending.primary.proxyName
    if (typeof name === 'string' && k.proxyThemeName(name) === name) {
      if (!k.setProxyThemeName(install, name) && k.hasThemeFields(pending.primary))
        k.writeProxyTheme(install, pending.primary, name)
    }
    k.applyPrimary(install, pending.primary)
  }
  if (pending.ui != null) k.applyUi(install, pending.ui)
  if (pending.weaponRaw != null) k.writeFileAtomic(p.weapon, pending.weaponRaw)
  else if (pending.weapon) k.applyWeapon(install, pending.weapon)
  log('pending flushed', Object.keys(pending))
  clearPending()
  if (win && !win.isDestroyed()) win.webContents.send('changed')
  return true
}

const baselineDir = (): string => path.join(userData(), 'baseline')
const hasBaseline = (): boolean => fs.existsSync(path.join(baselineDir(), 'weapon.bak'))

function captureBaselineIfMissing(install: string): void {
  if (hasBaseline()) return
  const p = k.paths(install)
  const files: Record<string, string> = { weapon: p.weapon, primary: p.primary, proxy: p.proxy, ui: p.ui }
  const dir = baselineDir()
  fs.mkdirSync(dir, { recursive: true })
  const queued = readPending() || {}
  const fromQueue: Record<string, string | undefined> = {
    weapon: queued.weaponRaw,
    primary: queued.primaryRaw,
    proxy: queued.proxyRaw,
    ui: queued.ui,
  }
  for (const [name, file] of Object.entries(files)) {
    const bak = path.join(dir, `${name}.bak`)
    if (queued.primaryRaw != null && fromQueue[name] != null) fs.writeFileSync(bak, fromQueue[name]!)
    else if (fs.existsSync(file)) fs.copyFileSync(file, bak)
  }
}

function deactivatePresets(): { ok: boolean; queued?: boolean; error?: string } {
  if (!hasBaseline()) return { ok: false, error: 'Nothing to restore.' }
  const dir = baselineDir()
  const install = requireInstall()
  const p = k.paths(install)
  const running = gameRunningNow()
  const read = (n: string) => {
    const f = path.join(dir, n)
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null
  }
  const weapon = read('weapon.bak')
  if (weapon != null) k.writeFileAtomic(p.weapon, weapon)
  const proxy = read('proxy.bak')
  if (proxy != null && !running) k.writeFileAtomic(p.proxy, proxy)
  const primaryRaw = read('primary.bak')
  const ui = read('ui.bak')
  let queued = false
  if (running) {
    const pending: PendingPayload = {}
    if (weapon != null) pending.weaponRaw = weapon
    if (primaryRaw != null) pending.primaryRaw = primaryRaw
    if (proxy != null) pending.proxyRaw = proxy
    if (ui != null) pending.ui = ui
    setPending(pending)
    queued = primaryRaw != null || ui != null
  } else {
    clearPending()
    if (primaryRaw != null) k.writeFileAtomic(p.primary, primaryRaw)
    if (ui != null) k.applyUi(install, ui)
  }
  fs.rmSync(dir, { recursive: true, force: true })
  log('restored original setup', { running, queued })
  return { ok: true, queued }
}

function doApplyPreset(preset: Preset): ApplyResult {
  const install = requireInstall()
  const running = gameRunningNow()
  if (!running) flushPendingIfPossible({ knownClosed: true })
  captureBaselineIfMissing(install)
  const weaponChanged = k.applyWeapon(install, preset.weapon)

  const activePrimary = k.readPrimary(install)
  const launchOnly: LaunchOnlyField[] = []
  const changedNum = (want: unknown, cur: unknown) => Number.isFinite(Number(want)) && Number(want) !== Number(cur)
  const wantSens = preset.primary?.floatSettings?.XSens
  if (wantSens !== undefined && changedNum(wantSens, activePrimary.floatSettings?.XSens))
    launchOnly.push({ field: 'sens', value: Number(wantSens) })
  const wantDpi = preset.primary?.integerSettings?.DPI
  if (wantDpi !== undefined && changedNum(wantDpi, activePrimary.integerSettings?.DPI))
    launchOnly.push({ field: 'DPI', value: Number(wantDpi) })

  const primaryChanged = k.primaryDiffers(install, preset.primary)
  const themeChanged = k.hasThemeFields(preset.primary) && k.primaryDiffers(install, k.themePart(preset.primary))
  let primaryIntent: PrimarySettings | null = null
  if (preset.primary) {
    primaryIntent = structuredClone(preset.primary)
    delete primaryIntent.proxyName
    if (!primaryIntent.stringSettings) primaryIntent.stringSettings = {}
    if (primaryChanged && k.hasThemeFields(preset.primary)) {
      const wantName = k.proxyThemeName(preset.primary.stringSettings?.CurrentThemeName)
      k.writeProxyTheme(install, preset.primary, running ? k.readProxyName(install) : wantName)
      primaryIntent.stringSettings.CurrentThemeName = wantName
      primaryIntent.proxyName = wantName
    } else {
      delete primaryIntent.stringSettings.CurrentThemeName
    }
  }
  const wantPrimary = primaryChanged ? primaryIntent : null

  let theme: ThemeApplyStatus = 'nochange'
  if (running) {
    const prev = readPending() || {}
    const next: PendingPayload = { weapon: preset.weapon, primary: primaryIntent, presetId: preset.id || null }
    if (prev.ui != null) next.ui = prev.ui
    const prevName = prev.primary?.proxyName
    const keepTheme = !k.hasThemeFields(preset.primary) || (!primaryChanged && k.proxyThemeSelected(install))
    if (keepTheme && typeof prevName === 'string') {
      if (!primaryIntent) {
        primaryIntent = { stringSettings: {} }
        next.primary = primaryIntent
      }
      if (!k.hasThemeFields(preset.primary) && prev.primary && k.hasThemeFields(prev.primary)) {
        overlayPrimary(primaryIntent, k.themePart(prev.primary))
      }
      primaryIntent.proxyName = prevName
      if (!primaryIntent.stringSettings) primaryIntent.stringSettings = {}
      primaryIntent.stringSettings.CurrentThemeName = prevName
    }
    setPending(next)
    if (themeChanged) theme = k.proxyThemeSelected(install) ? 'live' : 'arming'
  } else if (wantPrimary) {
    k.applyPrimary(install, wantPrimary)
    clearPending()
    if (themeChanged) theme = 'applied'
  }

  const queued = running && !!wantPrimary
  const result: ApplyResult = { weaponChanged, theme, running, queued, launchOnly }
  log('apply', preset.name || '(unnamed)', result)
  return result
}

async function applyAndNotify(preset: Preset): Promise<void> {
  try {
    const result = doApplyPreset(preset)
    const followUp = await runApplyFollowUp(result)
    if (win && !win.isDestroyed())
      win.webContents.send('hotkey-applied', { name: preset.name, ...result, followUp })
  } catch {}
}

function registerHotkeys(): void {
  globalShortcut.unregisterAll()
  const presets = store.load(userData())
  for (const preset of presets) {
    if (!preset.hotkey) continue
    try {
      globalShortcut.register(preset.hotkey, () => {
        const fresh = store.load(userData()).find((x) => x.id === preset.id)
        if (fresh) applyAndNotify(fresh)
      })
    } catch {}
  }
}

function overlayPrimary(base: PrimarySettings, overlay: PrimarySettings): void {
  for (const [section, fields] of Object.entries(overlay)) {
    if (!fields || typeof fields !== 'object') continue
    if (!base[section] || typeof base[section] !== 'object') base[section] = {}
    Object.assign(base[section] as Record<string, unknown>, fields)
  }
}

function loadPresetsMigrated(install: string): Preset[] {
  const presets = store.load(userData())
  let changed = false
  for (const p of presets) {
    if (!p.primary || p.primary.stringSettings) continue
    const flat = p.primary as Record<string, unknown>
    const base = structuredClone(k.readPrimary(install))
    const fromTheme =
      typeof flat.CurrentThemeName === 'string' && flat.CurrentThemeName
        ? k.primaryFromTheme(install, flat.CurrentThemeName)
        : null
    if (fromTheme) overlayPrimary(base, fromTheme)
    for (const key of [
      'CurrentThemeName',
      'KillConfirmedSound',
      'SpawnSound',
      'MBSGoodSound',
      'MBSOkaySound',
      'MBSBadSound',
      'MBSChangeNowSound',
    ])
      if (typeof flat[key] === 'string') base.stringSettings![key] = flat[key] as string
    p.primary = base
    changed = true
  }
  let active: { primary: PrimarySettings } | null = null
  for (const p of presets) {
    const h = p.weapon?.HorizontalSens
    if (String(p.weapon?.OverrideSens).toLowerCase() !== 'true' || h == null || h === '') continue
    const sens = Number(h)
    if (!Number.isFinite(sens) || sens <= 0) continue
    if (!active) active = { primary: k.readPrimary(install) }
    p.primary = p.primary || {}
    k.setSensPick(p.weapon, p.primary, sens, k.sensScaleOf(p.primary, active))
    changed = true
  }
  if (changed) store.save(userData(), presets)
  return presets
}

const TRAY_PRESETS = 8

function activePresetId(presets: Preset[]): string | null {
  const pending = readPending()
  if (pending) return pending.presetId ?? null
  const install = findInstall()
  if (!install) return null
  try {
    return (
      presets.slice(0, TRAY_PRESETS).find((p) => !k.weaponDiffers(install, p.weapon) && !k.primaryDiffers(install, p.primary))
        ?.id ?? null
    )
  } catch {
    return null
  }
}

function trayMenu(): Menu {
  const presets = store.load(userData())
  const activeId = activePresetId(presets)
  const status = !findInstall() ? "KovaaK's not found" : gameRunningCache ? "KovaaK's is running" : "KovaaK's is closed"
  const items: MenuItemConstructorOptions[] = presets.slice(0, TRAY_PRESETS).map((p) => ({
    label: p.name.replace(/&/g, '&&'),
    type: 'radio',
    checked: p.id === activeId,
    ...(p.hotkey ? { accelerator: p.hotkey, registerAccelerator: false } : {}),
    click: () => {
      applyAndNotify(p)
    },
  }))
  const logFile = logger.logPath()
  return Menu.buildFromTemplate([
    { label: `kova companion  ·  ${status}`, enabled: false, icon: trayIcon(gameRunningCache) },
    { type: 'separator' },
    ...(items.length
      ? items
      : [
          { label: 'No presets yet', enabled: false },
          { label: 'Capture your setup…', click: showWindow },
        ]),
    ...(presets.length > TRAY_PRESETS
      ? [{ label: `${presets.length - TRAY_PRESETS} more in the app…`, click: showWindow }]
      : []),
    { type: 'separator' },
    ...(updateReady
      ? [{ label: `Restart to update to ${updateReady}`, click: () => void installUpdate() }]
      : []),
    { label: 'Open kova companion', click: showWindow },
    ...(logFile ? [{ label: 'Show log file', click: () => shell.showItemInFolder(logFile) }] : []),
    { type: 'separator' },
    { label: 'Quit kova companion', click: () => app.quit() },
  ])
}

const trayIcon = (running: boolean): string =>
  path.join(__dirname, 'assets', running ? 'tray-awake.png' : 'tray-asleep.png')
let trayAwake: boolean | null = null
function updateTrayIcon(): void {
  if (!tray || trayAwake === !!gameRunningCache) return
  trayAwake = !!gameRunningCache
  tray.setImage(trayIcon(trayAwake))
}

function createTray(): void {
  try {
    trayAwake = !!gameRunningCache
    tray = new Tray(trayIcon(trayAwake))
  } catch (e) {
    log('tray unavailable', e)
    return
  }
  tray.setToolTip('kova companion')
  tray.on('click', showWindow)
  tray.on('right-click', () => tray?.popUpContextMenu(trayMenu()))
}

function readActiveMerged(install: string): { active: ActiveSnapshot; pending: boolean } {
  const active = k.readActive(install)
  const pending = readPending()
  if (pending) {
    if (pending.primary && active.primary)
      for (const [section, fields] of Object.entries(pending.primary))
        if (fields && typeof fields === 'object')
          active.primary[section] = {
            ...((active.primary[section] as Record<string, unknown> | undefined) || {}),
            ...(fields as Record<string, unknown>),
          }
    if (pending.ui != null) active.ui = pending.ui
    if (pending.weapon) active.weapon = { ...active.weapon, ...pending.weapon }
  }
  return { active, pending: !!pending }
}

ipcMain.handle('state', (_e, opts?: { rescan?: boolean }) => {
  const install = findInstall(opts?.rescan)
  if (!install) return { install: null, appVersion: app.getVersion() }
  const { active, pending } = readActiveMerged(install)
  return {
    install,
    appVersion: app.getVersion(),
    gameRunning: gameRunning(),
    active,
    proxyPrimary: k.readProxyPrimary(install),
    updateReady,
    updatedFrom,
    options: listOptionsCached(install, opts?.rescan),
    presets: loadPresetsMigrated(install),
    pending: !!pending,
    resolution: k.readResolution(),
    canRestore: hasBaseline(),
  }
})

ipcMain.handle('presets:capture', (_e, name?: string) => {
  const install = requireInstall()
  const presets = store.load(userData())
  const { active } = readActiveMerged(install)
  presets.push({ id: store.newId(), name: name || 'New preset', weapon: active.weapon, primary: active.primary })
  store.save(userData(), presets)
  return presets
})

function dropStaleMaterialIndices(primary: PrimarySettings): void {
  if (!primary.integerSettings) return
  delete primary.integerSettings.WallMat
  delete primary.integerSettings.FloorMat
}

const validPick = (v: unknown): boolean => v != null && Number.isFinite(Number(v)) && Number(v) > 0

function applyPicks(
  install: string,
  weapon: WeaponSettings,
  primary: PrimarySettings,
  picks: PresetPicks,
  activeForScale: ActiveSnapshot
): void {
  if (picks.crosshair) weapon.CrosshairFile = picks.crosshair
  if (picks.crosshairScale != null && picks.crosshairScale > 0) weapon.CrosshairScale = String(picks.crosshairScale)
  if (picks.crosshairColor) weapon.CrosshairColor = picks.crosshairColor
  if (picks.bodyHit != null) weapon.BodyHitSound = picks.bodyHit
  if (picks.theme) {
    const fromTheme = k.primaryFromTheme(install, picks.theme)
    if (fromTheme) {
      overlayPrimary(primary, fromTheme)
      dropStaleMaterialIndices(primary)
    }
  }
  if (picks.killSound != null) {
    if (!primary.stringSettings) primary.stringSettings = {}
    primary.stringSettings.KillConfirmedSound = picks.killSound
  }
  if (validPick(picks.dpi)) {
    if (!primary.integerSettings) primary.integerSettings = {}
    primary.integerSettings.DPI = Math.round(Number(picks.dpi))
  }
  if (validPick(picks.sens))
    k.setSensPick(weapon, primary, Number(picks.sens), k.sensScaleOf(primary, activeForScale))
}

ipcMain.handle('presets:build', (_e, picks: PresetPicks) => {
  const install = requireInstall()
  const { active } = readActiveMerged(install)
  const weapon = { ...active.weapon }
  const primary = structuredClone(active.primary)
  applyPicks(install, weapon, primary, picks, active)
  const presets = store.load(userData())
  presets.push({ id: store.newId(), name: picks.name || 'New preset', weapon, primary })
  store.save(userData(), presets)
  return presets
})

ipcMain.handle('presets:update', (_e, id: string, picks: PresetPicks) => {
  const install = requireInstall()
  const presets = store.load(userData())
  const p = presets.find((x) => x.id === id)
  if (!p) return presets
  if (picks.name) p.name = String(picks.name).slice(0, 80)
  p.weapon = p.weapon || {}
  p.primary = p.primary || {}
  applyPicks(install, p.weapon, p.primary, picks, readActiveMerged(install).active)
  store.save(userData(), presets)
  return presets
})

ipcMain.handle('presets:delete', (_e, id: string) => {
  const presets = store.load(userData()).filter((p) => p.id !== id)
  store.save(userData(), presets)
  registerHotkeys()
  return presets
})

ipcMain.handle('presets:rename', (_e, id: string, name: string) => {
  const presets = store.load(userData())
  const p = presets.find((x) => x.id === id)
  if (p) p.name = name
  store.save(userData(), presets)
  return presets
})

ipcMain.handle('presets:updateWeapon', (_e, id: string, patch: WeaponSettings) => {
  const presets = store.load(userData())
  const p = presets.find((x) => x.id === id)
  if (p) p.weapon = { ...p.weapon, ...patch }
  store.save(userData(), presets)
  return presets
})

ipcMain.handle('presets:duplicate', (_e, id: string) => {
  const presets = store.load(userData())
  const i = presets.findIndex((x) => x.id === id)
  if (i >= 0) {
    const copy = structuredClone(presets[i])
    copy.id = store.newId()
    copy.name = `${copy.name} copy`
    delete copy.hotkey
    presets.splice(i + 1, 0, copy)
    store.save(userData(), presets)
  }
  return presets
})

ipcMain.handle('presets:reorder', (_e, orderedIds: string[]) => {
  const presets = store.load(userData())
  presets.sort((a, b) => orderedIds.indexOf(a.id) - orderedIds.indexOf(b.id))
  store.save(userData(), presets)
  return presets
})

ipcMain.handle('presets:setHotkey', (_e, id: string, hotkey: string | null) => {
  const presets = store.load(userData())
  const target = presets.find((x) => x.id === id)
  const prevHotkey = target?.hotkey
  let movedFrom: Preset | null = null
  for (const p of presets) {
    if (p.id === id) p.hotkey = hotkey || undefined
    else if (hotkey && p.hotkey === hotkey) {
      p.hotkey = undefined
      movedFrom = p
    }
  }
  store.save(userData(), presets)
  registerHotkeys()
  if (hotkey && !globalShortcut.isRegistered(hotkey)) {
    if (target) target.hotkey = prevHotkey
    if (movedFrom) movedFrom.hotkey = hotkey
    store.save(userData(), presets)
    registerHotkeys()
    log("hotkey couldn't be registered", hotkey)
  }
  return presets
})

ipcMain.handle('preset:apply', async (_e, id: string) => {
  const preset = store.load(userData()).find((p) => p.id === id)
  if (!preset) throw new Error('That preset no longer exists.')
  const result = doApplyPreset(preset)
  return { ...result, followUp: await runApplyFollowUp(result) }
})

ipcMain.handle('presets:deactivate', () => deactivatePresets())
ipcMain.handle('game:restart', () => doRestartScenario())
ipcMain.handle('game:restartFull', () => doRestartGame())
ipcMain.handle('health:check', () => k.checkHealth(findInstall()))

ipcMain.handle('proxy:ensure', () => {
  const install = findInstall()
  if (!install) return { ok: false, error: "KovaaK's install not found." }
  try {
    const p = k.paths(install)
    fs.mkdirSync(p.themes, { recursive: true })
    if (fs.existsSync(p.proxy)) return { ok: true, existed: true }
    k.writeProxyTheme(install, k.readPrimary(install))
    return { ok: true, existed: false }
  } catch {
    return { ok: false, error: 'Could not create the proxy theme file.' }
  }
})

ipcMain.handle('win:minimize', () => win?.minimize())
ipcMain.handle('win:devtools', () => win?.webContents.toggleDevTools())
ipcMain.handle('win:close', () => win?.close())
ipcMain.handle('win:reload', () => win?.webContents.reload())
ipcMain.handle('settings:get', () => ({ ...loadSettings(), applyMode: applyMode(), launchOnStartup: launchOnStartup() }))

const LOGIN_ITEM = { path: `"${process.execPath}"`, args: ['--hidden'] }
function launchOnStartup(): boolean {
  const li = app.getLoginItemSettings(LOGIN_ITEM)
  return process.platform === 'win32' ? li.executableWillLaunchAtLogin : li.openAtLogin
}
ipcMain.handle('startup:set', (_e, on: boolean) => {
  if (app.isPackaged) app.setLoginItemSettings({ ...LOGIN_ITEM, openAtLogin: !!on, enabled: !!on })
  return launchOnStartup()
})

const RENDERER_SETTINGS: Record<string, (v: unknown) => boolean> = {
  onboarded: (v) => typeof v === 'boolean',
  applyMode: (v) => typeof v === 'string' && APPLY_MODES.has(v as ApplyMode),
}
ipcMain.handle('settings:set', (_e, patch?: Record<string, unknown>) => {
  const ok = Object.entries(patch || {}).filter(([key, v]) => RENDERER_SETTINGS[key]?.(v))
  const s: AppSettings = { ...loadSettings(), ...Object.fromEntries(ok) }
  saveSettings(s)
  return s
})

// ---- kova account & setup sync ----
const KOVA_URL = (!app.isPackaged && process.env.KOVA_URL) || 'https://kova.page'
const KOVA_CLIENT_ID = 'kova-companion'
const kovaAuthFile = (): string => path.join(userData(), 'kova-auth.bin')
let kovaToken: string | null = null
let kovaUser: KovaUser | null = null
let kovaSignIn: { userCode: string; url: string; cancel: () => void } | null = null

function loadKovaToken(): string | null {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null
    return safeStorage.decryptString(fs.readFileSync(kovaAuthFile()))
  } catch {
    return null
  }
}
function saveKovaToken(token: string | null): void {
  kovaToken = token
  if (token) k.writeFileAtomic(kovaAuthFile(), safeStorage.encryptString(token))
  else fs.rmSync(kovaAuthFile(), { force: true })
}

async function kovaFetch(
  pathname: string,
  { method = 'GET', body, token = kovaToken, timeout = 10000 }: { method?: string; body?: string; token?: string | null; timeout?: number } = {}
): Promise<Response | null> {
  try {
    return await fetch(`${KOVA_URL}${pathname}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body,
      signal: AbortSignal.timeout(timeout),
    })
  } catch (e) {
    log('kova request failed', pathname, (e as Error)?.message)
    return null
  }
}

const kovaNotify = (): void => win?.webContents.send('kova-changed')
const kovaSyncOn = (): boolean => loadSettings().kovaSync !== false

function kovaForget(): void {
  saveKovaToken(null)
  kovaUser = null
  stopKovaSync()
  if (kovaLiveTimer) clearInterval(kovaLiveTimer)
  kovaLiveTimer = null
  if (kovaLiveOffTimer) clearTimeout(kovaLiveOffTimer)
  kovaLiveOffTimer = null
  if (tourneyTimer) clearTimeout(tourneyTimer)
  if (snipeTimer) clearTimeout(snipeTimer)
  tourneyData = null
  challengeData = null
  progressBench = null
  rankSession = null
  fs.rmSync(snipeLogFile(), { force: true })
  const s = loadSettings()
  delete s.snipeCursor
  saveSettings(s)
  kovaNotify()
}

async function refreshKovaUser(): Promise<void> {
  const tok = kovaToken
  if (!tok) return
  const res = await kovaFetch('/api/companion/me', { token: tok })
  if (kovaToken !== tok) return
  if (res?.status === 401) return kovaForget()
  if (!res?.ok) return
  const me = (await res.json().catch(() => null)) as {
    username?: string
    name?: string
    avatarUrl?: string | null
    rank?: { name?: string; benchmark?: string; color?: string | null; icon?: string | null } | null
  } | null
  if (kovaToken !== tok || !me?.username) return
  const prev = kovaUser
  kovaUser = {
    username: me.username,
    name: me.name || me.username,
    avatarUrl: me.avatarUrl ? new URL(me.avatarUrl, KOVA_URL).href : null,
    rank: me.rank?.name
      ? { name: me.rank.name, benchmark: me.rank.benchmark, color: me.rank.color, icon: me.rank.icon || null }
      : null,
  }
  if (prev?.avatar && prev.avatarUrl === kovaUser.avatarUrl) kovaUser.avatar = prev.avatar
  if (prev?.rank?.iconData && kovaUser.rank && prev.rank.icon === kovaUser.rank.icon)
    kovaUser.rank.iconData = prev.rank.iconData
  kovaNotify()
  if (kovaUser.avatar && (kovaUser.rank?.iconData || !kovaUser.rank?.icon)) return
  const mine = kovaUser
  const [avatar, rankIcon] = await Promise.all([
    mine.avatar ? null : kovaImage(mine.avatarUrl),
    mine.rank?.iconData ? null : rankIconData(mine.rank?.icon),
  ])
  if (kovaUser !== mine || !(avatar || rankIcon)) return
  if (avatar) mine.avatar = avatar
  if (rankIcon && mine.rank) mine.rank.iconData = rankIcon
  kovaNotify()
}

const rankIcons = new Map<string, Promise<string | null>>()
function rankIconData(icon: string | null | undefined): Promise<string | null> {
  if (!icon) return Promise.resolve(null)
  const url = new URL(icon, KOVA_URL).href
  if (!rankIcons.has(url))
    rankIcons.set(
      url,
      kovaImage(url).then((data) => {
        if (!data) rankIcons.delete(url)
        return data
      })
    )
  return rankIcons.get(url)!
}

const IMAGE_MAX = 1024 * 1024
async function kovaImage(url: string | null | undefined): Promise<string | null> {
  if (!url) return null
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' && u.origin !== new URL(KOVA_URL).origin) return null
    const res = await fetch(u, { signal: AbortSignal.timeout(10000) })
    const type = (res.headers.get('content-type') || '').split(';')[0].trim()
    if (!res.ok || !/^image\/(png|jpeg|webp|gif)$/.test(type)) {
      log('kova image skipped', res.status, type || 'no type')
      return null
    }
    if (Number(res.headers.get('content-length')) > IMAGE_MAX) return null
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > IMAGE_MAX) return null
    return `data:${type};base64,${buf.toString('base64')}`
  } catch (e) {
    log('kova image failed', (e as Error)?.message)
    return null
  }
}

let kovaWatcher: fs.FSWatcher | null = null
let kovaTimer: ReturnType<typeof setTimeout> | null = null
let kovaLastSent = ''
let kovaPosting: Promise<void> = Promise.resolve()
const KOVA_RETRY_MS = 60_000
const KOVA_WATCHED = /^(weaponsettings\.ini|PrimaryUserSettings\.json|Themes[\\/].*)$/i

const KOVA_LIVE_MS = 5 * 60 * 1000
const KOVA_LIVE_OFF_DELAY_MS = 90 * 1000
let kovaLiveTimer: ReturnType<typeof setInterval> | null = null
let kovaLiveOffTimer: ReturnType<typeof setTimeout> | null = null

function postKovaLive(running: boolean): Promise<void> {
  const tok = kovaToken
  if (!tok) return Promise.resolve()
  return kovaFetch('/api/companion/live', { method: 'POST', body: JSON.stringify({ running }), token: tok })
    .then((r) => {
      if (kovaToken !== tok) return
      if (r?.status === 401) kovaForget()
    })
    .catch(() => {})
}
function kovaLiveStart(): void {
  if (kovaLiveOffTimer) clearTimeout(kovaLiveOffTimer)
  kovaLiveOffTimer = null
  if (kovaLiveTimer || !kovaToken || !kovaSyncOn()) return
  postKovaLive(true)
  kovaLiveTimer = setInterval(() => void postKovaLive(true), KOVA_LIVE_MS)
}
function kovaLiveStop({ now = false }: { now?: boolean } = {}): Promise<void> {
  const wasLive = !!kovaLiveTimer || !!kovaLiveOffTimer
  if (kovaLiveTimer) clearInterval(kovaLiveTimer)
  kovaLiveTimer = null
  if (kovaLiveOffTimer) clearTimeout(kovaLiveOffTimer)
  kovaLiveOffTimer = null
  if (!wasLive) return Promise.resolve()
  if (now) return postKovaLive(false)
  kovaLiveOffTimer = setTimeout(() => {
    kovaLiveOffTimer = null
    postKovaLive(false)
  }, KOVA_LIVE_OFF_DELAY_MS)
  return Promise.resolve()
}

function stopKovaSync(): void {
  if (kovaTimer) clearTimeout(kovaTimer)
  kovaWatcher?.close()
  kovaWatcher = null
  kovaLastSent = ''
}
const scheduleKovaPush = (ms: number): void => {
  if (kovaTimer) clearTimeout(kovaTimer)
  kovaTimer = setTimeout(pushKovaSetup, ms)
}
function pushKovaSetup(): Promise<void> {
  kovaPosting = kovaPosting.then(postKovaSetup, postKovaSetup)
  return kovaPosting
}
async function postKovaSetup(): Promise<void> {
  const install = findInstall()
  const tok = kovaToken
  if (!install || !tok || !kovaSyncOn()) return
  let body: string
  try {
    body = JSON.stringify(companion.setupPayload(install, readPending()?.primary?.proxyName))
  } catch {
    return
  }
  if (body === kovaLastSent) return
  const res = await kovaFetch('/api/companion/setup', { method: 'POST', body, token: tok })
  if (kovaToken !== tok) return
  if (res?.status === 401) return kovaForget()
  if (res?.ok) kovaLastSent = body
  else if (kovaWatcher) scheduleKovaPush(KOVA_RETRY_MS)
}
function startKovaSync(): void {
  stopKovaSync()
  const install = findInstall()
  if (!install || !kovaToken || !kovaSyncOn()) return
  try {
    kovaWatcher = fs.watch(k.paths(install).saveGames, { recursive: true }, (_type, name) => {
      if (name && !KOVA_WATCHED.test(String(name))) return
      scheduleKovaPush(1500)
    })
    kovaWatcher.on('error', () => {})
  } catch {
    kovaWatcher = null
  }
  pushKovaSetup()
}

async function startKovaSignIn(): Promise<{ ok: boolean; userCode?: string; error?: string }> {
  kovaSignIn?.cancel()
  const res = await kovaFetch('/api/auth/device/code', {
    method: 'POST',
    token: null,
    body: JSON.stringify({ client_id: KOVA_CLIENT_ID }),
  })
  const grant = res?.ok
    ? ((await res.json().catch(() => null)) as {
        user_code?: string
        device_code?: string
        interval?: number
        expires_in?: number
        verification_uri?: string
        verification_uri_complete?: string
      } | null)
    : null
  if (!grant?.user_code) return { ok: false, error: "Couldn't reach kova. Check your connection and try again." }
  let interval = Math.max(5, Number(grant.interval) || 5) * 1000
  const expires = Date.now() + (grant.expires_in || 600) * 1000
  let timer: ReturnType<typeof setTimeout> | null = null
  const pending = {
    userCode: grant.user_code,
    url:
      [grant.verification_uri_complete, grant.verification_uri].find((u): u is string => {
        if (!u) return false
        try {
          return new URL(u).origin === new URL(KOVA_URL).origin
        } catch {
          return false
        }
      }) || `${KOVA_URL}/login/companion`,
    cancel: () => {
      if (timer) clearTimeout(timer)
      if (kovaSignIn === pending) kovaSignIn = null
    },
  }
  kovaSignIn = pending
  const poll = async () => {
    if (kovaSignIn !== pending) return
    if (Date.now() > expires) {
      pending.cancel()
      return kovaNotify()
    }
    const r = await kovaFetch('/api/auth/device/token', {
      method: 'POST',
      token: null,
      body: JSON.stringify({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: grant.device_code,
        client_id: KOVA_CLIENT_ID,
      }),
    })
    if (kovaSignIn !== pending) return
    const data = r ? ((await r.json().catch(() => ({}))) as { access_token?: string; error?: string }) : {}
    if (r?.ok && data.access_token) {
      pending.cancel()
      saveKovaToken(data.access_token)
      await refreshKovaUser().catch(() => {})
      loadProgress().catch(() => {})
      startKovaSync()
      loadTournaments().catch(() => {}).finally(scheduleTournaments)
      if (gameRunningCache) kovaLiveStart()
      scheduleSnipes(10 * 1000)
      return kovaNotify()
    }
    const transient = r && (r.status >= 500 || r.status === 429)
    if (data.error === 'slow_down') interval += 5000
    else if (r && !transient && data.error !== 'authorization_pending') {
      pending.cancel()
      return kovaNotify()
    }
    timer = setTimeout(poll, interval)
  }
  timer = setTimeout(poll, interval)
  shell.openExternal(pending.url)
  return { ok: true, userCode: pending.userCode }
}

const kovaState = (): KovaState => ({
  signedIn: !!kovaToken,
  user: kovaUser,
  sync: kovaSyncOn(),
  snipes: loadSettings().snipeAlerts,
  pbPopups: loadSettings().pbPopups,
  signingIn: kovaSignIn ? kovaSignIn.userCode : null,
})

ipcMain.handle('kova:get', () => kovaState())
ipcMain.handle('kova:signIn', async () => {
  if (!safeStorage.isEncryptionAvailable())
    return { ok: false, error: "This PC can't store the sign-in securely, so kova sign-in is off." }
  return startKovaSignIn()
})
ipcMain.handle('kova:cancelSignIn', () => {
  kovaSignIn?.cancel()
  return kovaState()
})
ipcMain.handle('kova:signOut', async () => {
  await kovaLiveStop({ now: true })
  if (kovaToken) await kovaFetch('/api/auth/sign-out', { method: 'POST', body: '{}' })
  kovaForget()
  return kovaState()
})
ipcMain.handle('kova:setPbPopups', (_e, on: boolean) => {
  saveSettings({ ...loadSettings(), pbPopups: !!on })
  return kovaState()
})
ipcMain.handle('kova:setSnipes', (_e, on: boolean) => {
  const s = { ...loadSettings(), snipeAlerts: !!on }
  if (on) delete s.snipeCursor
  saveSettings(s)
  scheduleSnipes(on ? 1000 : undefined)
  return kovaState()
})
ipcMain.handle('kova:setSync', (_e, on: boolean) => {
  saveSettings({ ...loadSettings(), kovaSync: !!on })
  if (on) {
    startKovaSync()
    if (gameRunningCache) kovaLiveStart()
  } else {
    stopKovaSync()
    kovaLiveStop({ now: true })
  }
  return kovaState()
})
ipcMain.handle('kova:open', (_e, where: string) => {
  const target =
    where === 'overlay' ? '/dashboard/overlay' : where === 'profile' && kovaUser ? `/${kovaUser.username}` : null
  if (target) shell.openExternal(`${KOVA_URL}${target}`)
})

// ---- rank progress ----
let progressBench: BenchmarkPayload | null = null
let statsWatcher: fs.FSWatcher | null = null
const seenStats = new Set<string>()

async function loadProgress({ source, difficulty }: { source?: string; difficulty?: string } = {}) {
  const tok = kovaToken
  if (!tok) return { ok: false as const, reason: 'signed-out' as const }
  const qs = new URLSearchParams()
  if (source) qs.set('source', source)
  if (difficulty) qs.set('difficulty', difficulty)
  const res = await kovaFetch(`/api/companion/benchmark?${qs}`, { token: tok })
  if (kovaToken !== tok) return { ok: false as const, reason: 'signed-out' as const }
  if (res?.status === 401) {
    kovaForget()
    return { ok: false as const, reason: 'signed-out' as const }
  }
  const bench = res?.ok ? ((await res.json().catch(() => null)) as BenchmarkPayload | null) : null
  if (kovaToken !== tok) return { ok: false as const, reason: 'signed-out' as const }
  if (!bench?.scenarios) return { ok: false as const, reason: 'offline' as const }
  if (bench.scoresUnavailable && progressBench?.source === bench.source && progressBench.difficulty === bench.difficulty) {
    const had = new Map(progressBench.scenarios.map((s) => [s.name, s.best]))
    for (const s of bench.scenarios) s.best ??= had.get(s.name) ?? null
  }
  progressBench = bench
  refreshKovaUser().catch(() => {})
  const install = findInstall()
  const rows = progress.buildProgress(
    bench.scenarios,
    install ? progress.localRuns(install, bench.scenarios.map((s) => s.name)) : new Map()
  )
  const iconOf = new Map(bench.scenarios.flatMap((s) => (s.thresholds || []).map((t) => [t.rank, t.icon] as const)))
  const art = new Map(await Promise.all([...iconOf].map(async ([rank, icon]) => [rank, await rankIconData(icon)] as const)))
  if (kovaToken !== tok) return { ok: false as const, reason: 'signed-out' as const }
  for (const r of rows) if (r.rank) r.rank.iconData = art.get(r.rank.name) || null
  startStatsWatch()
  return {
    ok: true as const,
    bench: {
      source: bench.source,
      label: bench.label,
      difficulty: bench.difficulty,
      difficulties: bench.difficulties,
      sources: bench.sources,
      connected: bench.connected,
    },
    rows,
    session: progress.pickSession(rows),
    loaded: install ? k.currentScenario(install) : null,
    playing: rankSession ? { names: rankSession.names, idx: rankSession.idx } : null,
  }
}

const RUNS_EACH = 3
let rankSession: { names: string[]; idx: number; left: number } | null = null
function sessionStep(): void {
  if (!rankSession) return
  const name = rankSession.names[rankSession.idx]
  if (!name) {
    rankSession = null
    win?.webContents.send('progress-changed', { sessionDone: true })
    return
  }
  rankSession.left = RUNS_EACH
  shell.openExternal(scenarioLink(name, true))
  win?.webContents.send('progress-changed', {})
}

const remoteBests = new Map<string, number>()
async function kovaaksBestBefore(scenario: string, score: number): Promise<{ best: number | null; beaten: boolean }> {
  const key = scenario.toLowerCase()
  const known = remoteBests.get(key) ?? null
  if (!kovaToken) return { best: known, beaten: false }
  const res = await kovaFetch(`/api/companion/best?scenario=${encodeURIComponent(scenario)}`, { timeout: 3000 }).catch(
    () => null
  )
  const best = res?.ok ? ((await res.json().catch(() => null)) as { best?: unknown } | null)?.best : null
  if (typeof best !== 'number') return { best: known, beaten: false }
  remoteBests.set(key, Math.max(best, score))
  if (Math.abs(best - score) < 0.01) return { best: known, beaten: known == null || score > known }
  return { best, beaten: false }
}

async function onRunFinished(file: string, attempt = 0, sessionStart = gameStartedAt): Promise<void> {
  const install = findInstall()
  if (!install) return
  const run = progress.parseRun(path.join(install, 'stats'), file)
  if (!run) {
    if (attempt < 3)
      setTimeout(
        () => onRunFinished(file, attempt + 1, sessionStart).catch((e: unknown) => log('run failed', (e as Error).message)),
        1500
      )
    return
  }
  const s = progressBench?.scenarios.find((x) => x.name.toLowerCase() === run.scenario.toLowerCase())
  const earlierRuns = (progress.localRuns(install, [run.scenario]).get(run.scenario.toLowerCase()) || []).filter(
    (r) => r.ts < run.ts
  )
  const earlier = earlierRuns.map((r) => r.score)
  const bestThisSession = clipper.sessionBest(earlierRuns, sessionStart)
  const firstThisSession = sessionStart != null && bestThisSession == null
  const asked = s ? { best: s.best, beaten: false } : await kovaaksBestBefore(run.scenario, run.score)
  const bests = [asked.best, ...earlier].filter((v): v is number => v != null)
  const prevBest = bests.length ? Math.max(...bests) : null
  const pbNoGain = asked.beaten && (prevBest == null || run.score > prevBest) && asked.best == null
  const crossed = s ? progress.rankUpFrom(s.thresholds, prevBest, run.score) : null
  if (crossed && s) {
    const info = {
      scenario: s.name,
      rank: crossed.rank,
      color: crossed.color || null,
      score: run.score,
      over: Math.round((run.score - crossed.score) * 10) / 10,
    }
    log('rank-up', info.scenario, info.rank, info.score)
    if (windowUnseen() && Notification.isSupported())
      new Notification({ title: `${info.rank} on ${info.scenario}`, body: `${info.score}, ${info.over} over the line` }).show()
    win?.webContents.send('rank-up', info)
  } else if ((pbNoGain || (prevBest != null && run.score > prevBest)) && loadSettings().pbPopups) {
    const gain = pbNoGain ? null : Math.round((run.score - prevBest!) * 10) / 10
    win?.webContents.send('pb', { scenario: run.scenario, score: run.score, gain })
  }
  clipRun(run, pbNoGain ? null : prevBest, crossed?.rank || null, pbNoGain, firstThisSession, bestThisSession)
  if (rankSession && rankSession.names[rankSession.idx]?.toLowerCase() === run.scenario.toLowerCase()) {
    rankSession.left -= 1
    if (rankSession.left <= 0) {
      rankSession.idx += 1
      sessionStep()
      return
    }
  }
  win?.webContents.send('progress-changed', {})
}

function startStatsWatch(): void {
  if (statsWatcher) return
  const install = findInstall()
  if (!install) return
  const dir = path.join(install, 'stats')
  try {
    for (const f of fs.readdirSync(dir)) seenStats.add(f)
    statsWatcher = fs.watch(dir, (_type, name) => {
      if (!name || seenStats.has(name) || !k.statsFileScenario(name)) return
      seenStats.add(name)
      const sessionStart = gameStartedAt // the game may be closed again before the run is read
      setTimeout(() => onRunFinished(name, 0, sessionStart).catch((e: unknown) => log('run failed', (e as Error).message)), 500)
    })
    statsWatcher.on('error', () => {})
  } catch {
    statsWatcher = null
  }
}

ipcMain.handle('progress:get', (_e, opts?: { source?: string; difficulty?: string }) => loadProgress(opts))
ipcMain.handle('progress:scenario', (_e, name: string, days: number | null) => {
  const s = progressBench?.scenarios.find((x) => x.name === name)
  const install = findInstall()
  if (!s) return { ok: false }
  const runs = install ? progress.localRuns(install, [s.name]) : new Map()
  const mine = runs.get(s.name.toLowerCase()) || []
  return {
    ok: true,
    row: progress.buildProgress([s], runs)[0],
    chart: progress.scenarioChart(mine, s.thresholds, days),
  }
})
ipcMain.handle('progress:play', (_e, name: unknown) => {
  if (typeof name !== 'string' || !progressBench?.scenarios.some((s) => s.name === name)) return
  shell.openExternal(scenarioLink(name, true))
})
ipcMain.handle('progress:startSession', (_e, names: unknown) => {
  const valid = (Array.isArray(names) ? names : []).filter(
    (n): n is string => typeof n === 'string' && !!progressBench?.scenarios.some((s) => s.name === n)
  )
  if (!valid.length) return null
  rankSession = { names: valid, idx: 0, left: RUNS_EACH }
  sessionStep()
  return { names: valid, idx: 0 }
})
ipcMain.handle('progress:stopSession', () => {
  rankSession = null
})

// ---- sessions ----
function historyThresholds() {
  return new Map((progressBench?.scenarios || []).map((s) => [s.name.toLowerCase(), s.thresholds]))
}
async function loadHistory() {
  const install = findInstall()
  if (!install) return { ok: false as const, reason: 'no-install' as const }
  const days = history.buildHistory(await progress.allRuns(install), historyThresholds())
  return { ok: true as const, days, years: history.yearsOf(days) }
}
ipcMain.handle('history:get', () => loadHistory())

async function onGameClosed(startedAt: number | null): Promise<void> {
  rankSession = null
  const install = findInstall()
  if (!install || !startedAt) return
  const all = await progress.allRuns(install)
  const runs = all.filter((r) => r.ts >= startedAt)
  if (!runs.length) return
  const best = new Map<string, number>()
  for (const r of all)
    if (r.ts < startedAt) best.set(r.scenario.toLowerCase(), Math.max(best.get(r.scenario.toLowerCase()) ?? -Infinity, r.score))
  const thresholds = historyThresholds()
  const pbScenarios = new Set<string>()
  const rankUps: { scenario: string; rank: string; color: string | null }[] = []
  for (const r of runs) {
    const key = r.scenario.toLowerCase()
    const prev = best.has(key) ? best.get(key)! : null
    if (prev != null && r.score > prev) pbScenarios.add(key)
    const th = thresholds.get(key)
    const up = th ? progress.rankUpFrom(th, prev, r.score) : null
    if (up) rankUps.push({ scenario: r.scenario, rank: up.rank, color: up.color || null })
    if (prev == null || r.score > prev) best.set(key, r.score)
  }
  const info = { day: history.dayKey(runs[runs.length - 1].ts), runs: runs.length, pbs: pbScenarios.size, rankUps }
  log('session ended', info.runs, 'runs', info.pbs, 'PBs')
  if (windowUnseen() && Notification.isSupported()) {
    const n = new Notification({
      title: `Session done: ${info.runs} runs${info.pbs ? `, ${info.pbs} new PB${info.pbs === 1 ? '' : 's'}` : ''}`,
      body: `${info.rankUps.length ? `${info.rankUps[0].rank} on ${info.rankUps[0].scenario}. ` : ''}Click for the recap.`,
    })
    n.on('click', () => {
      showWindow()
      win?.webContents.send('open-recap', info)
    })
    n.show()
  }
  win?.webContents.send('session-ended', info)
}

// ---- autoclipper ----
const CLIP_DEFAULTS: ClipSettings = {
  on: false,
  host: '127.0.0.1',
  port: 4455,
  mode: 'pb',
  trim: true,
  folder: null,
  skipFirst: false,
  replacePb: false,
}
const clipCfg = (): ClipSettings => ({ ...CLIP_DEFAULTS, ...(loadSettings().clip || {}) })
const clipFolder = (): string => clipCfg().folder || path.join(app.getPath('videos'), 'kova companion')
const obsPassFile = (): string => path.join(userData(), 'obs-pass.bin')
const clipsFile = (): string => path.join(userData(), 'clips.json')
const CLIPS_KEPT = 50
const OBS_RETRY_MS = 15000

function loadObsPass(): string {
  try {
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(fs.readFileSync(obsPassFile())) : ''
  } catch {
    return ''
  }
}
function loadClips(): ClipRecord[] {
  try {
    const list = JSON.parse(fs.readFileSync(clipsFile(), 'utf8')) as unknown
    return Array.isArray(list) ? (list as ClipRecord[]) : []
  } catch {
    return []
  }
}

let obs: clipper.ObsConnection | null = null
let obsRetry: ReturnType<typeof setTimeout> | null = null
let obsState: ObsStatus = { status: 'off', error: null }
let pendingClips: PendingClipJob[] = []
const CLIP_JOB_TTL_MS = 30_000
let obsGen = 0
const clipNotify = (): void => win?.webContents.send('clip-changed')
let lastObsSig = ''

function obsNotify(): void {
  const sig = `${obsState.status}|${obsState.error}`
  if (obsState.status === 'connecting' && lastObsSig.startsWith('error|')) return
  if (sig === lastObsSig) return
  lastObsSig = sig
  clipNotify()
}

function obsStop(): void {
  obsGen += 1
  if (obsRetry) clearTimeout(obsRetry)
  pendingClips = []
  const c = obs
  obs = null
  c?.close()
  obsState = { status: 'off', error: null }
}

async function obsStart(): Promise<void> {
  obsStop()
  const cfg = clipCfg()
  if (!cfg.on) return obsNotify()
  const gen = obsGen
  obsState = { status: 'connecting', error: null }
  obsNotify()
  let conn: clipper.ObsConnection | null = null
  try {
    conn = await clipper.obsConnect(
      { host: cfg.host, port: cfg.port, password: loadObsPass() },
      {
        onEvent: (type, data) => {
          if (type === 'ReplayBufferSaved' && gen === obsGen) {
            while (pendingClips[0] && Date.now() - pendingClips[0].savedAt > CLIP_JOB_TTL_MS) pendingClips.shift()
            const job = pendingClips.shift()
            const replayPath = data.savedReplayPath
            if (job && isVideoFile(replayPath))
              finishClip(job, replayPath).catch((e: unknown) => log('clip failed', (e as Error)?.message))
          }
        },
        onClose: () => {
          if (!conn || obs !== conn || gen !== obsGen) return
          obs = null
          pendingClips = []
          obsState = { status: 'error', error: 'OBS closed' }
          obsNotify()
          if (obsRetry) clearTimeout(obsRetry)
          obsRetry = setTimeout(obsStart, OBS_RETRY_MS)
        },
      }
    )
    if (gen !== obsGen) return conn.close()
    obs = conn
    const noBuffer = () => {
      throw new Error('Turn on the replay buffer in OBS: Settings, Output, Replay Buffer')
    }
    const st = await conn.request('GetReplayBufferStatus').catch(noBuffer)
    if (!st.outputActive) await conn.request('StartReplayBuffer').catch(noBuffer)
    if (obs !== conn || gen !== obsGen) return
    obsState = { status: 'connected', error: null }
  } catch (e) {
    conn?.close()
    if (gen !== obsGen) return
    if (conn && obs !== conn) return
    if (obs === conn) obs = null
    obsState = { status: 'error', error: (e as Error)?.message || "Couldn't reach OBS" }
    if (obsRetry) clearTimeout(obsRetry)
    if (obsState.error !== 'Wrong OBS password') obsRetry = setTimeout(obsStart, OBS_RETRY_MS)
  }
  obsNotify()
}

function clipRun(
  run: progress.StatsRun,
  prevBest: number | null,
  rank: string | null,
  pbNoGain: boolean,
  firstThisSession: boolean,
  bestThisSession: number | null
): void {
  const cfg = clipCfg()
  if (!cfg.on || !obs) return
  if (cfg.skipFirst && firstThisSession) return
  const reason = clipper.clipReason(cfg.mode, run, prevBest, rank, pbNoGain, bestThisSession)
  if (!reason) return
  setTimeout(async () => {
    if (!obs) return
    const job: PendingClipJob = { run, reason, savedAt: Date.now() }
    pendingClips.push(job)
    try {
      await obs.request('SaveReplayBuffer')
    } catch (e) {
      pendingClips = pendingClips.filter((j) => j !== job)
      log('clip: save failed', (e as Error)?.message)
    }
  }, clipper.PAD_END_S * 1000)
}

function ffmpegBin(): string {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  const bundled = app.isPackaged
    ? path.join(process.resourcesPath, 'ffmpeg', exe)
    : path.join(__dirname, '..', 'vendor', 'ffmpeg', exe)
  return fs.existsSync(bundled) ? bundled : 'ffmpeg'
}
let ffmpegOk: boolean | null = null
function hasFfmpeg(): Promise<boolean> {
  if (ffmpegOk !== null) return Promise.resolve(ffmpegOk)
  return new Promise((resolve) =>
    execFile(ffmpegBin(), ['-version'], { windowsHide: true }, (err) => resolve((ffmpegOk = !err)))
  )
}

const VIDEO_EXT = new Set(['.mp4', '.mkv', '.mov', '.flv', '.ts', '.m4v'])
function isVideoFile(file: unknown): file is string {
  try {
    return typeof file === 'string' && VIDEO_EXT.has(path.extname(file).toLowerCase()) && fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function rmQuiet(file: string): void {
  try {
    fs.rmSync(file, { force: true })
  } catch (e) {
    log('clip: could not remove', file, (e as Error)?.message)
  }
}

let clipsQueue: Promise<void> = Promise.resolve()
function enqueueClipOp<T>(fn: () => Promise<T>): Promise<T> {
  const next = clipsQueue.then(fn, fn)
  clipsQueue = next.then(
    () => {},
    () => {}
  )
  return next
}

async function finishClip(job: PendingClipJob, src: string): Promise<void> {
  if (!src || !fs.existsSync(src)) return
  const cfg = clipCfg()
  const dest = clipper.clipPath(clipFolder(), job.run, path.extname(src))
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  let trimmed = false
  const fromEnd = clipper.trimFromEndS(job.run, job.savedAt)
  if (cfg.trim && fromEnd && (await hasFfmpeg())) {
    trimmed = await new Promise<boolean>((resolve) =>
      execFile(ffmpegBin(), clipper.ffmpegArgs(src, dest, fromEnd), { windowsHide: true, timeout: 120_000 }, (err) =>
        resolve(!err)
      )
    )
    if (trimmed) rmQuiet(src)
  }
  if (!trimmed) {
    try {
      fs.renameSync(src, dest)
    } catch {
      await fs.promises.copyFile(src, dest)
      rmQuiet(src)
    }
  }
  const { reason, run } = job
  const why =
    reason.why === 'rankup'
      ? `${reason.rank}, new`
      : reason.why === 'pb'
        ? reason.gain == null
          ? 'PB'
          : `PB +${Math.round(reason.gain * 10) / 10}`
        : reason.why === 'session'
          ? `Session high +${Math.round(reason.gain * 10) / 10}`
          : 'Run'
  const clip: ClipRecord = {
    file: dest,
    scenario: run.scenario,
    score: run.score,
    why,
    kind: reason.why,
    at: Date.now(),
    trimmed,
  }
  const saved = await enqueueClipOp(async () => {
    const existing = loadClips()
    const gone = new Set<string>()
    if (cfg.replacePb && gameStartedAt != null) {
      if (clipper.supersededByBetterPb(existing, clip, gameStartedAt)) {
        if (VIDEO_EXT.has(path.extname(dest).toLowerCase()) && fs.existsSync(dest)) {
          try {
            await shell.trashItem(dest)
          } catch (e) {
            log('clip supersede cleanup failed', dest, (e as Error)?.message)
          }
        }
        log('clip skipped (superseded by better PB)', dest)
        return false
      }
      for (const old of clipper.replacedClips(existing, clip, gameStartedAt)) {
        if (!VIDEO_EXT.has(path.extname(old.file).toLowerCase())) continue
        try {
          if (fs.existsSync(old.file)) await shell.trashItem(old.file)
          gone.add(old.file)
          log('clip replaced', old.file)
        } catch (e) {
          log('clip replace failed', old.file, (e as Error)?.message)
        }
      }
    }
    const kept = existing.filter((c) => !gone.has(c.file))
    const merged = [clip, ...kept].sort((a, b) => b.at - a.at).slice(0, CLIPS_KEPT)
    k.writeFileAtomic(clipsFile(), JSON.stringify(merged, null, 2))
    return true
  })
  if (!saved) return
  log('clip saved', dest)
  if (windowUnseen() && Notification.isSupported())
    new Notification({ title: `Clip saved: ${run.scenario}`, body: `${run.score}, ${why}` }).show()
  win?.webContents.send('clip-saved', clip)
  clipNotify()
}

ipcMain.handle('clip:get', async () => {
  const cfg = clipCfg()
  return {
    on: cfg.on,
    mode: cfg.mode,
    trim: cfg.trim,
    skipFirst: cfg.skipFirst,
    replacePb: cfg.replacePb,
    host: cfg.host,
    port: cfg.port,
    hasPassword: !!loadObsPass(),
    folder: clipFolder(),
    obs: obsState,
    ffmpeg: await hasFfmpeg(),
    clips: loadClips().filter((c) => fs.existsSync(c.file)),
  }
})
const CLIP_MODES: readonly ClipMode[] = ['pb', 'session', 'rankup', 'every']
ipcMain.handle('clip:set', (_e, patch?: Partial<ClipSettings>) => {
  const cur = clipCfg()
  const next = { ...cur }
  if (typeof patch?.on === 'boolean') next.on = patch.on
  if (patch?.mode && CLIP_MODES.includes(patch.mode)) next.mode = patch.mode
  if (typeof patch?.trim === 'boolean') next.trim = patch.trim
  if (typeof patch?.skipFirst === 'boolean') next.skipFirst = patch.skipFirst
  if (typeof patch?.replacePb === 'boolean') next.replacePb = patch.replacePb
  if (typeof patch?.host === 'string' && /^[\w.-]{1,253}$/.test(patch.host)) next.host = patch.host
  if (typeof patch?.port === 'number' && Number.isInteger(patch.port) && patch.port > 0 && patch.port < 65536)
    next.port = patch.port
  saveSettings({ ...loadSettings(), clip: next })
  if (next.on !== cur.on || next.host !== cur.host || next.port !== cur.port) obsStart()
})
ipcMain.handle('clip:setPassword', (_e, pw: unknown) => {
  if (typeof pw !== 'string') return
  if (!pw) fs.rmSync(obsPassFile(), { force: true })
  else if (safeStorage.isEncryptionAvailable()) k.writeFileAtomic(obsPassFile(), safeStorage.encryptString(pw))
  if (clipCfg().on) obsStart()
})
ipcMain.handle('clip:pickFolder', async () => {
  const opts = {
    title: 'Clips folder',
    defaultPath: clipFolder(),
    properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
  }
  const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (res.canceled || !res.filePaths[0]) return null
  saveSettings({ ...loadSettings(), clip: { ...clipCfg(), folder: res.filePaths[0] } })
  return res.filePaths[0]
})
ipcMain.handle('clip:openFolder', () => {
  fs.mkdirSync(clipFolder(), { recursive: true })
  shell.openPath(clipFolder())
})
ipcMain.handle('clip:play', (_e, file: string) => {
  if (loadClips().some((c) => c.file === file) && VIDEO_EXT.has(path.extname(file).toLowerCase())) shell.openPath(file)
})
ipcMain.handle('clip:delete', (_e, file: string) =>
  enqueueClipOp(async () => {
    const clips = loadClips()
    if (!clips.some((c) => c.file === file)) return { ok: false }
    if (fs.existsSync(file)) {
      if (!VIDEO_EXT.has(path.extname(file).toLowerCase())) return { ok: false }
      try {
        await shell.trashItem(file)
      } catch (e) {
        log('clip delete failed', file, (e as Error)?.message)
        return { ok: false, error: "Couldn't move that clip to the Recycle Bin - is it open somewhere?" }
      }
    }
    k.writeFileAtomic(clipsFile(), JSON.stringify(clips.filter((c) => c.file !== file), null, 2))
    log('clip deleted', file)
    clipNotify()
    return { ok: true }
  })
)

// ---- tournaments ----
const TOURNEY_FAST_MS = 60 * 1000
const TOURNEY_SLOW_MS = 15 * 60 * 1000
let tourneyData: TournamentsPayload | null = null
let tourneyTimer: ReturnType<typeof setTimeout> | null = null
const tourneyReminded = new Set<string>(
  Array.isArray(loadSettings().tourneyReminded) ? loadSettings().tourneyReminded! : []
)

function rememberReminded(key: string): void {
  tourneyReminded.add(key)
  saveSettings({ ...loadSettings(), tourneyReminded: [...tourneyReminded] })
}

async function loadTournaments({ announce = true }: { announce?: boolean } = {}) {
  const tok = kovaToken
  if (!tok) return { ok: false as const, reason: 'signed-out' as const }
  const res = await kovaFetch('/api/companion/tournaments', { token: tok })
  if (kovaToken !== tok) return { ok: false as const, reason: 'signed-out' as const }
  if (res?.status === 401) {
    kovaForget()
    return { ok: false as const, reason: 'signed-out' as const }
  }
  const raw = res?.ok ? ((await res.json().catch(() => null)) as Record<string, unknown> | null) : null
  if (kovaToken !== tok) return { ok: false as const, reason: 'signed-out' as const }
  if (!Array.isArray(raw?.current)) return { ok: false as const, reason: 'offline' as const }
  const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : null)
  const current = raw.current
    .filter((t) => obj(t) && (t as Record<string, unknown>).id != null)
    .map((t) => {
      const rec = t as Record<string, unknown>
      return { ...rec, checkIn: obj(rec.checkIn) || {}, match: obj(rec.match) } as unknown as TournamentCurrent
    })
  const past = Array.isArray(raw.past)
    ? (raw.past.filter((t) => obj(t) && (t as Record<string, unknown>).id != null) as TournamentPast[])
    : []
  const data: TournamentsPayload = { current, past }
  tourneyData = data
  remindTournaments(data)
  if (announce) win?.webContents.send('tournaments-changed', { live: data.current.some((t) => t.match?.status === 'LIVE') })
  return { ok: true as const, ...data }
}

function remindTournaments(data: TournamentsPayload): void {
  const live = new Set(data.current.flatMap((t) => [`checkin:${t.id}`, ...(t.match ? [`live:${t.match.id}`] : [])]))
  const kept = [...tourneyReminded].filter((key) => live.has(key))
  if (kept.length !== tourneyReminded.size) {
    tourneyReminded.clear()
    for (const key of kept) tourneyReminded.add(key)
    saveSettings({ ...loadSettings(), tourneyReminded: kept })
  }
  for (const t of data.current) {
    if (t.checkIn.open && !t.checkIn.checkedIn && !tourneyReminded.has(`checkin:${t.id}`)) {
      rememberReminded(`checkin:${t.id}`)
      const starts = t.startsAt
        ? new Date(t.startsAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
        : null
      tourneyNotify('checkin', t, { title: 'Check-in is open', body: `${t.name}${starts ? ` starts at ${starts}` : ''}` })
    }
  }
  for (const t of data.current) {
    const m = t.match
    if (m?.status === 'LIVE' && !tourneyReminded.has(`live:${m.id}`)) {
      rememberReminded(`live:${m.id}`)
      const game = m.game ? ` · Game ${m.game.number}: ${m.game.scenario}` : ''
      tourneyNotify('live', t, { title: 'Your match is live', body: `vs ${m.opponent || 'TBD'}${game}` })
    }
  }
}

function tourneyNotify(kind: 'checkin' | 'live', t: TournamentCurrent, { title, body }: { title: string; body: string }): void {
  log('tournament', kind, t.name)
  if (windowUnseen() && Notification.isSupported()) {
    const n = new Notification({ title, body })
    n.on('click', () => {
      showWindow()
      win?.webContents.send('open-view', 'tournaments')
    })
    n.show()
  }
  win?.webContents.send('tournament-reminder', { kind, id: t.id, matchId: t.match?.id || null, title, body })
}

function scheduleTournaments(): void {
  if (tourneyTimer) clearTimeout(tourneyTimer)
  if (!kovaToken) return
  const busy = tourneyData?.current?.some((t) => t.status !== 'COMPLETED')
  tourneyTimer = setTimeout(async () => {
    await loadTournaments().catch(() => {})
    scheduleTournaments()
  }, busy ? TOURNEY_FAST_MS : TOURNEY_SLOW_MS)
}

ipcMain.handle('tournaments:get', () => loadTournaments({ announce: false }))
ipcMain.handle('tournaments:checkIn', async (_e, id: string) => {
  const tok = kovaToken
  if (!tok) return { ok: false, error: 'Signed out of kova.' }
  if (!tourneyData?.current?.some((t) => t.id === id)) return { ok: false, error: 'Unknown tournament.' }
  const res = await kovaFetch('/api/companion/tournaments/checkin', {
    method: 'POST',
    body: JSON.stringify({ tournamentId: id }),
    token: tok,
  })
  if (kovaToken !== tok) return { ok: false, error: 'Signed out of kova.' }
  if (res?.status === 401) {
    kovaForget()
    return { ok: false, error: 'Signed out of kova.' }
  }
  const data = res ? ((await res.json().catch(() => ({}))) as { error?: string }) : {}
  if (kovaToken !== tok) return { ok: false, error: 'Signed out of kova.' }
  await loadTournaments({ announce: false }).catch(() => {})
  return res?.ok ? { ok: true } : { ok: false, error: data.error || "Couldn't reach kova." }
})
ipcMain.handle('tournaments:play', (_e, matchId: string) => {
  const m = tourneyData?.current?.map((t) => t.match).find((x) => x?.id === matchId)
  if (typeof m?.game?.scenario === 'string' && m.game.scenario) shell.openExternal(scenarioLink(m.game.scenario, true))
})
ipcMain.handle('tournaments:open', (_e, slug: string) => {
  const known = [...(tourneyData?.current || []), ...(tourneyData?.past || [])].some((t) => t.slug === slug)
  if (known && /^[\w-]+$/.test(slug)) shell.openExternal(`${KOVA_URL}/tournaments/${slug}`)
})

// ---- weekly challenge ----
let challengeData: ChallengePayload | null = null

async function loadChallenge() {
  const tok = kovaToken
  if (!tok) return { ok: false as const, reason: 'signed-out' as const }
  const res = await kovaFetch('/api/companion/challenge', { token: tok })
  if (kovaToken !== tok) return { ok: false as const, reason: 'signed-out' as const }
  if (res?.status === 401) {
    kovaForget()
    return { ok: false as const, reason: 'signed-out' as const }
  }
  const raw = res?.ok ? ((await res.json().catch(() => null)) as Record<string, unknown> | null) : null
  if (kovaToken !== tok) return { ok: false as const, reason: 'signed-out' as const }
  if (!Array.isArray(raw?.teams)) return { ok: false as const, reason: 'offline' as const }
  const teams = raw.teams
    .filter((t) => typeof (t as { team?: { slug?: unknown } })?.team?.slug === 'string')
    .map((t) => {
      const rec = t as Record<string, unknown>
      return {
        ...rec,
        standings: Array.isArray(rec.standings) ? rec.standings : [],
        past: Array.isArray(rec.past) ? rec.past : [],
      } as unknown as ChallengeTeam
    })
  const data: ChallengePayload = { teams }
  challengeData = data
  return { ok: true as const, ...data }
}
const challengeTeam = (slug: string) => challengeData?.teams.find((t) => t.team.slug === slug)

ipcMain.handle('challenge:get', () => loadChallenge())
ipcMain.handle('challenge:play', (_e, slug: string) => {
  const t = challengeTeam(slug)
  if (t) shell.openExternal(scenarioLink(t.scenario))
})
ipcMain.handle('challenge:open', (_e, slug: string) => {
  if (challengeTeam(slug) && /^[\w-]+$/.test(slug)) shell.openExternal(`${KOVA_URL}/aimgroup/${slug}`)
})

// ---- snipes ----
const SNIPE_POLL_MS = 5 * 60 * 1000
let snipeTimer: ReturnType<typeof setTimeout> | null = null
const snipeLogFile = (): string => path.join(userData(), 'snipes.json')
function loadSnipeLog(): SnipeEntry[] {
  try {
    const data = JSON.parse(fs.readFileSync(snipeLogFile(), 'utf8')) as unknown
    return Array.isArray(data) ? (data as SnipeEntry[]) : []
  } catch {
    return []
  }
}

async function pollSnipes(): Promise<void> {
  if (!kovaToken) return
  const tok = kovaToken
  const s = loadSettings()
  const baseline = !s.snipeCursor
  let cursor = s.snipeCursor || ''
  const fresh: companion.IncomingSnipe[] = []
  for (let page = 0; page < 10; page++) {
    const qs = new URLSearchParams({ ...(cursor && { after: cursor }), ...(!baseline && { yours: '1' }) })
    const res = await kovaFetch(`/api/companion/snipes${qs.size ? `?${qs}` : ''}`, { token: tok })
    if (kovaToken !== tok) return
    if (res?.status === 401) return kovaForget()
    const data = res?.ok
      ? ((await res.json().catch(() => null)) as { pbs?: companion.IncomingSnipe[]; cursor?: string } | null)
      : null
    if (kovaToken !== tok) return
    if (!Array.isArray(data?.pbs)) return
    fresh.push(...data.pbs)
    if (data.cursor) cursor = data.cursor
    if (data.pbs.length < 100) break
  }
  if (kovaToken !== tok) return
  saveSettings({ ...loadSettings(), snipeCursor: cursor || new Date().toISOString() })
  const install = findInstall()
  if (baseline || !s.snipeAlerts || !install || !fresh.length) return

  const snipes = companion.pickSnipes(fresh, progress.localRuns(install, new Set(fresh.map((p) => p.scenario))))
  if (!snipes.length) return
  const kept = companion.mergeSnipeLog(loadSnipeLog(), snipes)
  try {
    fs.writeFileSync(snipeLogFile(), JSON.stringify(kept))
  } catch (e) {
    log('snipe log write failed', (e as Error).message)
  }
  const p = snipes[snipes.length - 1]
  const more = snipes.length - 1
  const title = `${p.name} beat your best`
  const body = `${p.scenario}: ${Math.round(p.score)} vs your ${Math.round(p.mine)}${more ? ` (+${more} more)` : ''}`
  log('snipe', p.username, p.scenario)
  if (windowUnseen() && Notification.isSupported()) {
    const n = new Notification({ title, body })
    n.on('click', () => shell.openExternal(scenarioLink(p.scenario)))
    n.show()
  }
  win?.webContents.send('snipe', { id: p.id, name: p.name, scenario: p.scenario, score: p.score, mine: p.mine, more })
}

function scheduleSnipes(ms = SNIPE_POLL_MS): void {
  if (snipeTimer) clearTimeout(snipeTimer)
  if (!kovaToken || !loadSettings().snipeAlerts) return
  snipeTimer = setTimeout(async () => {
    await pollSnipes().catch((e: unknown) => log('snipes failed', (e as Error).message))
    scheduleSnipes()
  }, ms)
}

ipcMain.handle('snipes:play', (_e, id: string) => {
  const p = loadSnipeLog().find((x) => x.id === id)
  if (p) shell.openExternal(scenarioLink(p.scenario))
})
ipcMain.handle('snipes:list', () => {
  const logged = kovaToken ? loadSnipeLog() : []
  const install = findInstall()
  return {
    signedIn: !!kovaToken,
    alertsOn: loadSettings().snipeAlerts,
    snipes: install
      ? companion.markSnipedBack(logged, progress.localRuns(install, new Set(logged.map((p) => p.scenario))))
      : logged,
  }
})

// ---- preset import/export ----
ipcMain.handle('presets:export', async (_e, id?: string) => {
  const presets = store.load(userData())
  const chosen = id ? presets.filter((p) => p.id === id) : presets
  if (!chosen.length) return { ok: false, error: 'Nothing to export.' }
  const base = id ? (chosen[0].name || 'preset').replace(/[<>:"/\\|?*]+/g, '').trim() : 'kova-presets'
  const opts = {
    defaultPath: `${base || 'preset'}.kovapreset.json`,
    filters: [{ name: 'kova companion preset', extensions: ['json'] }],
  }
  const { canceled, filePath } = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  if (canceled || !filePath) return { ok: false, canceled: true }
  const out = chosen.map(({ id: _id, hotkey: _hk, ...rest }) => rest)
  fs.writeFileSync(filePath, JSON.stringify({ kovapreset: 1, presets: out }, null, 2))
  return { ok: true, count: out.length }
})

ipcMain.handle('presets:import', async () => {
  const opts = {
    filters: [{ name: 'kova companion preset', extensions: ['json'] }],
    properties: ['openFile'] as 'openFile'[],
  }
  const { canceled, filePaths } = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (canceled || !filePaths.length) return { ok: false, canceled: true }
  let data: unknown
  try {
    data = JSON.parse(fs.readFileSync(filePaths[0], 'utf8'))
  } catch {
    return { ok: false, error: "That file isn't valid JSON." }
  }
  const obj = data as { presets?: unknown } | null
  const incoming = Array.isArray(obj?.presets) ? obj.presets : Array.isArray(data) ? data : null
  if (!incoming) return { ok: false, error: "That file doesn't look like a kova companion preset export." }
  const presets = store.load(userData())
  let count = 0
  for (const p of incoming.slice(0, 200)) {
    const clean = k.sanitizePreset(p)
    if (!clean) continue
    const rawName = (p as { name?: unknown })?.name
    presets.push({ id: store.newId(), name: String(rawName || 'Imported preset').slice(0, 80), ...clean })
    count++
  }
  if (!count) return { ok: false, error: 'No presets found in that file.' }
  store.save(userData(), presets)
  return { ok: true, count, presets }
})

ipcMain.handle('hud:save', (_e, uiRaw: unknown) => {
  const install = requireInstall()
  if (!k.validUi(uiRaw)) return { status: 'invalid' }
  captureBaselineIfMissing(install)
  const pending = readPending()
  if (gameRunningNow()) {
    setPending({ ...pending, ui: uiRaw })
    return { status: 'queued' }
  }
  k.applyUi(install, uiRaw)
  if (pending?.ui != null) {
    const rest = { ...pending }
    delete rest.ui
    if (Object.keys(rest).length) setPending(rest)
    else clearPending()
  }
  return { status: 'applied' }
})

// ---- auto-update ----
const UPDATE_POLL_MS = 6 * 60 * 60 * 1000
let updateReady: string | null = null
let updatedFrom: string | null = null

function noteVersion(): void {
  const s = loadSettings()
  const prev = s.lastVersion ?? (s.onboarded ? 'earlier' : null)
  if (prev && prev !== app.getVersion()) updatedFrom = prev
  if (s.lastVersion !== app.getVersion()) {
    s.lastVersion = app.getVersion()
    saveSettings(s)
  }
}

function getAutoUpdater() {
  // oxlint-disable-next-line @typescript-eslint/no-require-imports
  return (require('electron-updater') as typeof import('electron-updater')).autoUpdater
}

function initAutoUpdate(): void {
  if (!app.isPackaged) return
  const autoUpdater = getAutoUpdater()
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('update-downloaded', (info) => {
    updateReady = info.version
    log('update downloaded', info.version)
    if (tray && !tray.isDestroyed()) tray.setToolTip(`kova companion - update ${info.version} ready`)
  })
  autoUpdater.on('error', (e) => log('update error', e?.message))
  const check = () => autoUpdater.checkForUpdates().catch(() => {})
  check()
  setInterval(check, UPDATE_POLL_MS)
}

function installUpdate(): { ok: boolean } {
  if (!updateReady) return { ok: false }
  quitting = true
  getAutoUpdater().quitAndInstall(true, true)
  return { ok: true }
}
ipcMain.handle('update:install', () => installUpdate())
ipcMain.handle('update:notes', () =>
  shell.openExternal(`https://github.com/kova-page/kova-companion/releases/tag/v${app.getVersion()}`)
)

app.whenReady().then(() => {
  logger.init(userData())
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  log('---- app start', app.getVersion(), app.isPackaged ? 'packaged' : 'dev', '----')
  createWindow()
  createTray()
  noteVersion()
  initAutoUpdate()
  flushPendingIfPossible()
  registerHotkeys()
  setInterval(flushPendingIfPossible, 4000)
  setInterval(pollGameRunning, 3000)
  kovaToken = loadKovaToken()
  if (kovaToken) {
    refreshKovaUser()
    startKovaSync()
    loadProgress().catch(() => {})
    loadTournaments().catch(() => {}).finally(scheduleTournaments)
    if (gameRunningCache) kovaLiveStart()
    scheduleSnipes(0)
  }
  startStatsWatch()
  if (clipCfg().on) obsStart()
  powerMonitor.on('resume', () => {
    setTimeout(() => {
      if (kovaToken) {
        refreshKovaUser().catch(() => {})
        loadTournaments().catch(() => {}).finally(scheduleTournaments)
        scheduleSnipes(0)
      }
      if (clipCfg().on && !obs) obsStart()
    }, 5000)
  })
  fs.rmSync(path.join(userData(), 'backups'), { recursive: true, force: true })
  const s = loadSettings()
  if ('launchOnStartup' in s) {
    delete s.launchOnStartup
    saveSettings(s)
  }
  const onDisplayChange = () => {
    if (win && !win.isDestroyed()) fitWindowToDisplay(win)
  }
  screen.on('display-metrics-changed', onDisplayChange)
  screen.on('display-removed', onDisplayChange)
  app.on('activate', showWindow)
})

let liveQuitSent = false
app.on('before-quit', (e) => {
  quitting = true
  if (liveQuitSent || !(kovaLiveTimer || kovaLiveOffTimer)) return
  liveQuitSent = true
  e.preventDefault()
  Promise.race([kovaLiveStop({ now: true }), new Promise((r) => setTimeout(r, 1500))]).finally(() => app.quit())
})

app.on('will-quit', () => globalShortcut.unregisterAll())
app.on('window-all-closed', () => {})

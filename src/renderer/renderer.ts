import type {
  ActiveSnapshot,
  ApplyMode,
  HealthCheck,
  HealthReport,
  Preset,
  PresetPicks,
  PrimarySettings,
  WeaponSettings,
} from '../shared/types'
import {
  $,
  appConfirm,
  appCtx,
  colorToHex,
  emptyState,
  esc,
  fileUrl,
  hexToColor,
  ICON,
  KOVI,
  openModal,
  STATUS_ICON,
  toast,
} from './shared'
import { hud, hudLeave, hudOpen, initHud } from './hud'
import { initKova } from './kova'
import { initProgress, renderProgress } from './progress'
import { initSessions, renderSessions } from './sessions'
import { initClips, renderClips } from './clips'
import { initTournaments, renderTournaments } from './tournaments'
import { initChallenge, renderChallenge } from './challenge'
import { initSnipes, renderSnipes } from './snipes'

let dragReordering = false
let onboarded = false

window.addEventListener('keydown', async (e) => {
  if ((e.ctrlKey && e.key.toLowerCase() === 'r') || e.key === 'F5') {
    e.preventDefault()
    if (
      !$('#hud-view').classList.contains('hidden') &&
      hud.dirty &&
      !(await appConfirm('Reload and discard your HUD changes?', { okLabel: 'Reload', danger: true }))
    )
      return
    window.kova.reload()
  }
  if (e.key === 'F12') window.kova.toggleDevtools()
})

function applyTheme(mode: string): void {
  const root = document.documentElement
  root.classList.toggle('light', mode === 'light')
  root.classList.toggle('dark', mode === 'dark')
  for (const b of document.querySelectorAll<HTMLButtonElement>('#theme-seg button'))
    b.classList.toggle('on', b.dataset.theme === mode)
  localStorage.setItem('theme', mode)
}
document
  .querySelectorAll<HTMLButtonElement>('#theme-seg button')
  .forEach((b) => b.addEventListener('click', () => applyTheme(b.dataset.theme || 'system')))
applyTheme(localStorage.getItem('theme') || 'system')

// ---- popover color picker ----
const cpick = (() => {
  const HEX6 = /^#?([0-9a-f]{6})$/i
  function hexToHsv(hex: string) {
    const m = HEX6.exec(hex || '')
    if (!m) return { h: 0, s: 0.75, v: 0.85 }
    const n = parseInt(m[1], 16)
    const r = ((n >> 16) & 0xff) / 255
    const g = ((n >> 8) & 0xff) / 255
    const b = (n & 0xff) / 255
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const d = max - min
    let h = 0
    if (d) {
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60
      else if (max === g) h = ((b - r) / d + 2) * 60
      else h = ((r - g) / d + 4) * 60
    }
    return { h, s: max === 0 ? 0 : d / max, v: max }
  }
  function hsvToHex(h: number, s: number, v: number): string {
    const f = (n: number) => {
      const k = (n + h / 60) % 6
      return v - v * s * Math.max(0, Math.min(k, 4 - k, 1))
    }
    const toHex = (x: number) => Math.round(x * 255).toString(16).padStart(2, '0')
    return `#${toHex(f(5))}${toHex(f(3))}${toHex(f(1))}`
  }
  let el: HTMLDivElement | undefined
  let svEl: HTMLDivElement
  let dotEl: HTMLSpanElement
  let hueEl: HTMLInputElement
  let hexEl: HTMLInputElement
  let swatchEl: HTMLSpanElement
  let state: { anchor: HTMLElement; value: string; hue: number; onChange: (hex: string) => void } | null = null

  function build(): void {
    el = document.createElement('div')
    el.className = 'color-pop hidden'
    el.innerHTML = `
      <div class="cp-sv"><span class="cp-dot"></span></div>
      <input class="cp-hue" type="range" min="0" max="360" step="1" aria-label="hue" />
      <div class="cp-hexrow"><span class="cp-swatch"></span><input class="cp-hex" maxlength="7" spellcheck="false" aria-label="hex color" /></div>`
    document.body.appendChild(el)
    svEl = el.querySelector<HTMLDivElement>('.cp-sv')!
    dotEl = el.querySelector<HTMLSpanElement>('.cp-dot')!
    hueEl = el.querySelector<HTMLInputElement>('.cp-hue')!
    hexEl = el.querySelector<HTMLInputElement>('.cp-hex')!
    swatchEl = el.querySelector<HTMLSpanElement>('.cp-swatch')!
    const pickSv = (e: PointerEvent) => {
      if (!state) return
      const r = svEl.getBoundingClientRect()
      const s = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
      const v = 1 - Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))
      set(hsvToHex(state.hue, s, v))
    }
    svEl.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      svEl.setPointerCapture(e.pointerId)
      pickSv(e)
    })
    svEl.addEventListener('pointermove', (e) => {
      if (e.buttons) pickSv(e)
    })
    hueEl.addEventListener('input', () => {
      if (!state) return
      state.hue = Number(hueEl.value)
      const { s, v } = hexToHsv(state.value)
      set(hsvToHex(state.hue, s, v))
    })
    hexEl.addEventListener('input', () => {
      if (!state) return
      const raw = hexEl.value.trim()
      if (!HEX6.test(raw)) return
      const norm = (raw.startsWith('#') ? raw : `#${raw}`).toLowerCase()
      const { h, s, v } = hexToHsv(norm)
      if (s > 0 && v > 0) state.hue = h
      set(norm, true)
    })
    document.addEventListener('mousedown', (e) => {
      if (state && el && !el.contains(e.target as Node) && !state.anchor.contains(e.target as Node)) close()
    })
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close()
    })
    document.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
  }
  function set(hexVal: string, fromHexInput?: boolean): void {
    if (!state) return
    state.value = hexVal
    paint(fromHexInput)
    state.onChange(hexVal)
  }
  function paint(skipHexInput?: boolean): void {
    if (!state) return
    const { s, v } = hexToHsv(state.value)
    svEl.style.backgroundColor = `hsl(${state.hue} 100% 50%)`
    dotEl.style.left = `${s * 100}%`
    dotEl.style.top = `${(1 - v) * 100}%`
    dotEl.style.background = state.value
    swatchEl.style.background = state.value
    hueEl.value = String(Math.round(state.hue))
    if (!skipHexInput) hexEl.value = state.value
  }
  function close(): void {
    if (el) el.classList.add('hidden')
    state = null
  }
  function show(anchor: HTMLElement, value: string, onChange: (hex: string) => void): void {
    if (!el) build()
    if (state && state.anchor === anchor) return close()
    state = { anchor, value, hue: hexToHsv(value).h, onChange }
    el!.classList.remove('hidden')
    paint()
    const a = anchor.getBoundingClientRect()
    el!.style.left = `${Math.min(Math.max(8, a.left), window.innerWidth - el!.offsetWidth - 8)}px`
    const below = a.bottom + 8
    el!.style.top =
      below + el!.offsetHeight > window.innerHeight - 8
        ? `${Math.max(8, a.top - el!.offsetHeight - 8)}px`
        : `${below}px`
  }
  return { show, close, isOpen: () => !!state }
})()

// ---- local-file previews ----
function crosshairUrl(file: string): string {
  return appCtx.current?.install ? fileUrl(appCtx.current.install, 'crosshairs', file) : ''
}
function soundUrl(name: string): string {
  const f = appCtx.current?.options?.soundFiles?.[name]
  return f && appCtx.current?.install ? fileUrl(appCtx.current.install, 'sounds', f) : ''
}

const previewAudio = new Audio()
function playSound(name: string): void {
  if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur()
  const url = soundUrl(name)
  if (!url) return toast(`Sound file for "${esc(name)}" not found.`, 'err')
  previewAudio.pause()
  previewAudio.src = url
  previewAudio.currentTime = 0
  previewAudio.play().catch(() => toast('Could not play that sound.', 'err'))
}

const xhairImgCache = new Map<string, HTMLImageElement>()
function withCrosshairImg(file: string, cb: (img: HTMLImageElement) => void): void {
  const url = crosshairUrl(file)
  if (!url) return
  let img = xhairImgCache.get(url)
  if (img && img.complete && img.naturalWidth) return cb(img)
  if (!img) {
    img = new Image()
    xhairImgCache.set(url, img)
    img.src = url
  }
  img.addEventListener('load', () => cb(img!), { once: true })
}

function paintCrosshairImg(canvas: HTMLCanvasElement, img: HTMLImageElement, hex: string, w: number, h: number): void {
  const ctx = canvas.getContext('2d')!
  const x = (canvas.width - w) / 2
  const y = (canvas.height - h) / 2
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, x, y, w, h)
  ctx.globalCompositeOperation = 'multiply'
  ctx.fillStyle = hex
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(img, x, y, w, h)
  ctx.globalCompositeOperation = 'source-over'
}

function drawCrosshair(canvas: HTMLCanvasElement, file: string, colorCC: string | undefined): void {
  withCrosshairImg(file, (img) => {
    const s = Math.min(canvas.width / img.width, canvas.height / img.height, 1)
    paintCrosshairImg(canvas, img, colorToHex(colorCC), img.width * s, img.height * s)
  })
}

function drawCrosshairScaled(canvas: HTMLCanvasElement, file: string, hex: string, scale = 1): void {
  withCrosshairImg(file, (img) => {
    const ref = Math.min(canvas.width, canvas.height) * 0.4
    const base = ref / Math.max(img.width, img.height)
    const s = Math.min(base * scale, canvas.width / img.width, canvas.height / img.height)
    paintCrosshairImg(canvas, img, hex, img.width * s, img.height * s)
  })
}

function showHelp(): void {
  openModal(`
    <div class="modal modal-help" role="dialog" aria-modal="true">
      <h3>How it works</h3>
      <ul>
        <li><b>Presets</b> save your KovaaK's look &amp; sound: crosshair, theme, sounds, sens. Applying writes the game's own settings files.</li>
        <li><b>Going live:</b> crosshair and combat sounds apply on the next scenario load. Theme: in the game's theme menu, switch to any other theme and back to <b>!KovaPreset</b>. Sens, DPI and the rest land when the game quits or starts.</li>
        <li><b>Once:</b> select the theme starting <b>!KovaPreset</b> in-game so themes can swap without a restart.</li>
        <li><b>Re-enter now</b> reloads your scenario via Steam so changes kick in. The run auto-starts, press your reset bind when ready.</li>
        <li><b>Hotkeys</b> (bolt icon) work even in-game, and stay alive in the tray when you close the window.</li>
        <li><b>Restore original</b> reverts everything back to before kova companion.</li>
        <li><b>One rule:</b> while a preset is applied, change these settings here, not in KovaaK's, or the game overwrites them.</li>
      </ul>
      <div class="modal-actions"><button class="m-ok primary">Got it</button></div>
    </div>`)
}

// ---- health check ----
let healthAutoShown = false

function anyOverlayOpen(): boolean {
  return (
    !!document.querySelector('.modal-backdrop') ||
    !$('#builder').classList.contains('hidden') ||
    !!document.querySelector('#hud-view:not(.hidden)')
  )
}

function healthRowsHtml(checks: HealthCheck[]): string {
  return checks
    .map(
      (c) => `
      <li class="h-row h-${c.status}">
        <span class="h-mark">${STATUS_ICON[c.status] || ''}</span>
        <span class="h-body"><b>${esc(c.label)}</b><span class="h-detail">${esc(c.detail)}</span></span>
      </li>`
    )
    .join('')
}

async function runHealth({ autoOpen = false }: { autoOpen?: boolean } = {}): Promise<HealthReport | null> {
  let h: HealthReport
  try {
    h = await window.kova.health()
  } catch {
    return null
  }
  const btn = $('#health')
  btn.classList.toggle('health-fail', h.status === 'fail')
  if (h.status !== 'fail') healthAutoShown = false
  const onlyMissingInstall = h.checks.every((c) => c.status !== 'fail' || c.id === 'install')
  if (autoOpen && onboarded && h.status === 'fail' && !onlyMissingInstall && !healthAutoShown && !anyOverlayOpen()) {
    healthAutoShown = true
    showHealth()
  }
  return h
}

async function showHealth(): Promise<void> {
  if (document.querySelector('.modal-health')) return
  const wrap = openModal(`
    <div class="modal modal-health" role="dialog" aria-modal="true">
      <h3>Health check</h3>
      <ul class="h-list"><li class="muted">Running checks…</li></ul>
      <div class="modal-actions">
        <button class="m-recheck">Re-check</button>
        <button class="m-ok primary">Close</button>
      </div>
    </div>`)
  const listEl = wrap.querySelector('.h-list')!
  const recheck = async () => {
    const h = await runHealth()
    listEl.innerHTML = h ? healthRowsHtml(h.checks) : '<li class="muted">Check failed to run.</li>'
  }
  wrap.querySelector('.m-recheck')!.addEventListener('click', recheck)
  recheck()
}

// ---- first-run wizard ----
function showWizard(): Promise<void> {
  let resolveWizard!: () => void
  const wizardDone = new Promise<void>((r) => (resolveWizard = r))
  const wrap = document.createElement('div')
  wrap.className = 'modal-backdrop'
  const modal = document.createElement('div')
  modal.className = 'modal modal-wizard'
  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-modal', 'true')
  wrap.appendChild(modal)

  const finish = async () => {
    try {
      await window.kova.setSettings({ onboarded: true })
    } catch {}
    onboarded = true
    document.removeEventListener('keydown', onKey, true)
    wrap.remove()
    resolveWizard()
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') e.stopPropagation()
  }

  let step = 0
  const dots = () =>
    `<span class="wiz-dots">${[0, 1, 2].map((i) => `<span class="wiz-dot${i === step ? ' on' : ''}"></span>`).join('')}</span>`

  const steps = [
    () => `
      <div class="wiz-head"><span class="wiz-step-label">Step 1 of 3</span>${dots()}</div>
      <div class="wiz-body">
        <h3>Welcome to kova companion</h3>
        <p>Save your KovaaK's <b>crosshair, theme, sounds and sens</b> as presets, then switch
        between them with one click or a global hotkey - without alt-tabbing out of a run.</p>
        <p>Two quick checks and one 15-second in-game step and you're set.</p>
      </div>
      <div class="wiz-actions"><span></span><button class="wiz-next primary">Get started →</button></div>`,
    () => `
      <div class="wiz-head"><span class="wiz-step-label">Step 2 of 3</span>${dots()}</div>
      <div class="wiz-body">
        <h3>Checking your setup</h3>
        <p>kova companion writes KovaaK's own settings files. Making sure it can find them and write to them:</p>
        <ul class="h-list"><li class="muted">Running checks…</li></ul>
      </div>
      <div class="wiz-actions"><button class="wiz-back">← Back</button><button class="wiz-next primary wiz-spacer">Next →</button></div>`,
    () => `
      <div class="wiz-head"><span class="wiz-step-label">Step 3 of 3</span>${dots()}</div>
      <div class="wiz-body">
        <h3>Arm live theme swapping</h3>
        <p>Themes normally only load when the game starts. kova companion gets around that with one
        proxy theme, <b>!KovaPreset</b>, that you select in-game <b>once</b> - after that, a theme
        preset applied mid-session loads when you switch to any other theme and back to
        <b>!KovaPreset</b>.</p>
        <p><b>Do this:</b> create the proxy below, then in KovaaK's go to
        <b>Settings → Game → Theme</b> and pick the entry starting <b>!KovaPreset</b> (it sorts to
        the top; once a preset is applied it also names the theme it mirrors).</p>
        <p class="wiz-arm-status muted">Not created yet.</p>
      </div>
      <div class="wiz-actions"><button class="wiz-back">← Back</button>
        <span class="wiz-spacer"></span>
        <button class="wiz-arm">Create !KovaPreset</button>
        <button class="wiz-next primary">Finish</button></div>`,
  ]

  const wire = () => {
    modal.querySelector('.wiz-next')?.addEventListener('click', () => {
      if (step >= steps.length - 1) return void finish()
      step++
      paint()
    })
    modal.querySelector('.wiz-back')?.addEventListener('click', () => {
      step--
      paint()
    })
    if (step === 1) {
      const listEl = modal.querySelector('.h-list')!
      runHealth().then((h) => {
        const rows = h ? h.checks.filter((c) => c.id !== 'proxy') : []
        listEl.innerHTML = rows.length ? healthRowsHtml(rows) : '<li class="muted">Check failed to run.</li>'
      })
    }
    if (step === 2) {
      const arm = modal.querySelector<HTMLButtonElement>('.wiz-arm')!
      const status = modal.querySelector('.wiz-arm-status')!
      arm.addEventListener('click', async () => {
        const res = await window.kova.ensureProxy()
        if (res.ok) {
          status.textContent = res.existed
            ? '!KovaPreset already exists - just select it in-game.'
            : "Created. Now select !KovaPreset in KovaaK's theme menu."
          status.classList.remove('muted')
          arm.disabled = true
        } else {
          status.textContent = res.error || 'Could not create it.'
        }
      })
    }
  }
  const paint = () => {
    modal.innerHTML = steps[step]()
    wire()
    modal.querySelector<HTMLElement>('.wiz-next')?.focus()
  }

  document.addEventListener('keydown', onKey, true)
  document.body.appendChild(wrap)
  paint()
  return wizardDone
}

// ---- updates ----
let updateOfferedFor: string | null = null
let notesOpened = false

function maybeOfferUpdate(): void {
  const current = appCtx.current
  const v = current?.updateReady
  const btn = $('#update-btn')
  const notes = !v && !!current?.updatedFrom && !notesOpened
  btn.classList.toggle('hidden', !v && !notes)
  if (notes) {
    btn.textContent = "What's new"
    btn.dataset.tip = `What changed in ${current.appVersion}`
    return
  }
  if (!v) return
  btn.textContent = 'Restart to update'
  btn.dataset.tip = `Version ${v} is downloaded - restart to install it`
  if (document.visibilityState !== 'visible' || updateOfferedFor === v) return
  updateOfferedFor = v
  toast(`Version ${esc(v)} is ready.`, 'update', 60000, {
    label: 'Restart',
    run: () => void window.kova.installUpdate(),
  })
}

$('#update-btn').addEventListener('click', () => {
  if (appCtx.current?.updateReady) return void window.kova.installUpdate()
  notesOpened = true
  maybeOfferUpdate()
  window.kova.updateNotes()
})

let updatedShown = false
function maybeShowUpdated(): void {
  const current = appCtx.current
  if (updatedShown || !current?.updatedFrom || document.visibilityState !== 'visible') return
  updatedShown = true
  toast(`Updated to ${esc(current.appVersion)}.`, 'ok', 12000, {
    label: "What's new",
    run: () => {
      notesOpened = true
      maybeOfferUpdate()
      window.kova.updateNotes()
    },
  })
}
document.addEventListener('visibilitychange', maybeShowUpdated)
document.addEventListener('visibilitychange', maybeOfferUpdate)

// ---- preset helpers ----
type SnapLike = { weapon?: WeaponSettings; primary?: PrimarySettings }

const PROXY_BASE = '!KovaPreset'
const PROXY_SEP = ' - '
const isProxyName = (raw: string): boolean =>
  raw === PROXY_BASE || raw === 'KovaPreset' || String(raw || '').startsWith(PROXY_BASE + PROXY_SEP)
const mirroredName = (raw: string): string =>
  String(raw || '').startsWith(PROXY_BASE + PROXY_SEP) ? String(raw).slice((PROXY_BASE + PROXY_SEP).length) : ''

const themeName = (snap: SnapLike | null | undefined): string => {
  const raw = snap?.primary?.stringSettings?.CurrentThemeName || (snap?.primary?.CurrentThemeName as string) || ''
  return mirroredName(raw) || (isProxyName(raw) ? '' : raw)
}
const crosshair = (snap: SnapLike | null | undefined): string => snap?.weapon?.CrosshairFile || ''
const noExt = (f: string): string => String(f || '').replace(/\.[a-z0-9]+$/i, '')
const round2 = (v: number): number => Math.round(v * 100) / 100
const bodyHit = (snap: SnapLike | null | undefined): string => snap?.weapon?.BodyHitSound || ''

const sensOf = (snap: SnapLike | null | undefined): { value: string | number; scale: string; override: boolean } | null => {
  const w = snap?.weapon || {}
  const globalScale = snap?.primary?.stringSettings?.SensScaleString || ''
  if (String(w.OverrideSens).toLowerCase() === 'true' && w.HorizontalSens != null)
    return { value: w.HorizontalSens, scale: w.OverrideSensScaleString || globalScale, override: true }
  const x = snap?.primary?.floatSettings?.XSens
  if (x == null) return null
  return { value: x, scale: globalScale, override: false }
}

function sameVal(a: unknown, b: unknown): boolean {
  const num = (v: unknown) =>
    typeof v === 'number'
      ? v
      : typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))
        ? Number(v)
        : null
  const na = num(a)
  const nb = num(b)
  if (na != null && nb != null) return Math.abs(na - nb) < 1e-4
  return JSON.stringify(a) === JSON.stringify(b)
}

const NON_THEME_KEY =
  /Sound$|Pitch$|Volume$|^XSens$|^YSens$|^DPI$|^SensScaleString$|^SensitivityScaleTargetEnum$/

function primaryMatches(preset: Preset, active: ActiveSnapshot, themeOnly: boolean): boolean {
  const raw = active.primary?.stringSettings?.CurrentThemeName || ''
  const proxy = isProxyName(raw) && appCtx.current?.proxyPrimary ? appCtx.current.proxyPrimary : null
  for (const section of Object.keys(preset.primary || {})) {
    if (!section.match(/Settings$/)) continue
    const entries = Object.entries((preset.primary[section] as Record<string, unknown> | undefined) || {})
    for (const [key, val] of entries) {
      if (key === 'CurrentThemeName') continue
      const themeKey = !NON_THEME_KEY.test(key)
      if (themeOnly && !themeKey) continue
      const proxySec = proxy?.[section] as Record<string, unknown> | undefined
      const activeSec = active.primary?.[section] as Record<string, unknown> | undefined
      if (proxy && themeKey) {
        if (!(key in (proxySec || {}))) continue
        if (!sameVal(val, proxySec?.[key])) return false
      } else if (!sameVal(val, activeSec?.[key])) return false
    }
  }
  return true
}

function isActive(preset: Preset, active: ActiveSnapshot): boolean {
  for (const k of Object.keys(preset.weapon || {}))
    if (!sameVal(preset.weapon[k] ?? '', active.weapon?.[k] ?? '')) return false
  return primaryMatches(preset, active, false)
}

interface SummaryPart {
  key?: string
  text: string | number
  suffix?: string
  sound?: boolean
  tipOnly?: boolean
}

function summaryParts(preset: Preset): SummaryPart[] {
  const parts: SummaryPart[] = []
  const scale = parseFloat(preset.weapon?.CrosshairScale)
  const sens = sensOf(preset)
  const dpi = preset.primary?.integerSettings?.DPI
  const kill = preset.primary?.stringSettings?.KillConfirmedSound
  const spawn = preset.primary?.stringSettings?.SpawnSound
  if (themeName(preset)) parts.push({ text: themeName(preset) })
  if (crosshair(preset))
    parts.push({
      text: noExt(crosshair(preset)),
      suffix: scale && scale !== 1 ? `${scale}x` : '',
    })
  if (sens) parts.push({ key: 'sens', text: round2(Number(sens.value)) })
  if (dpi != null) parts.push({ key: 'dpi', text: dpi })
  if (bodyHit(preset)) parts.push({ key: 'hit', text: bodyHit(preset), sound: true })
  if (kill) parts.push({ key: 'kill', text: kill, sound: true })
  if (spawn) parts.push({ key: 'spawn', text: spawn, sound: true, tipOnly: true })
  return parts
}

function summaryHtml(preset: Preset): string {
  const chips = summaryParts(preset)
    .filter((p) => !p.tipOnly)
    .map((p) => {
      const key = p.key ? `<span class="sm-k">${esc(p.key)}</span>` : ''
      const suffix = p.suffix ? ` <span class="sm-k">${esc(p.suffix)}</span>` : ''
      const name = p.sound ? `<span class="sm-name">${esc(p.text)}</span>` : esc(p.text)
      return `<span class="sm-val${p.sound ? ' sm-sound' : ''}">${key}${name}${suffix}</span>`
    })
  if (!chips.length) return '<span class="sm-empty">no changes</span>'
  return `<span class="summary-track">${chips.join('<span class="sm-sep">·</span>')}</span>`
}

function summaryText(preset: Preset): string {
  return summaryParts(preset)
    .map((p) => [p.key, p.text].filter((s) => s != null && s !== '').join(' '))
    .join(' · ')
}

function activeThemeLabel(active: ActiveSnapshot, presets: Preset[] | undefined): { name: string; liveSwap: boolean } {
  const raw = active.primary?.stringSettings?.CurrentThemeName || ''
  if (!isProxyName(raw)) return { name: raw, liveSwap: false }
  const match = (presets || []).find((p) => primaryMatches(p, active, true))
  const real = match ? themeName(match) : mirroredName(raw)
  return { name: real || 'custom', liveSwap: true }
}

function renderActive(active: ActiveSnapshot): void {
  const w = active.weapon
  const s = active.primary?.stringSettings || {}
  const f = active.primary?.floatSettings || {}
  const theme = activeThemeLabel(active, appCtx.current?.presets)
  const sens = sensOf(active)
  const dpi = active.primary?.integerSettings?.DPI
  const hitBits: string[] = []
  if (f.HitPitch != null) hitBits.push(`pitch ${round2(f.HitPitch)}`)
  if (f.HitVolume != null) hitBits.push(`volume ${round2(f.HitVolume)}`)
  $('#active').innerHTML = `
    <div class="stat">
      <div class="value">${esc(theme.name) || '-'}</div>
      <div class="label">Theme${theme.liveSwap ? ' <span class="ok-text" data-tip="The game runs the !KovaPreset proxy theme, so theme changes apply without restarting - switch to another theme and back to load one">live swap on</span>' : ''}</div>
    </div>
    <div class="stat">
      <div class="value">${esc(noExt(w.CrosshairFile)) || '-'}</div>
      <div class="label">Crosshair, size <span class="num">${esc(w.CrosshairScale) || '1.0'}</span></div>
    </div>
    <div class="stat">
      <div class="value">${esc(w.BodyHitSound) || '-'}</div>
      <div class="label">Hit sound${hitBits.length ? `, ${hitBits.join(', ')}` : ''}</div>
    </div>
    <div class="stat">
      <div class="value">${esc(s.KillConfirmedSound) || '-'}</div>
      <div class="label">Kill sound, spawn ${esc(s.SpawnSound) || '-'}</div>
    </div>
    <div class="stat">
      <div class="value num">${sens ? `${esc(round2(Number(sens.value)))} <span class="unit">${esc(sens.scale)}</span>` : '-'}</div>
      <div class="label">Sensitivity${sens?.override ? ', scenario override' : ''}</div>
    </div>
    <div class="stat">
      <div class="value num">${dpi != null ? esc(dpi) : '-'}</div>
      <div class="label">DPI</div>
    </div>`
}

const MARQUEE_PX_PER_S = 38
const MARQUEE_MIN_OVERFLOW = 6
function setupSummaryMarquees(root: ParentNode = document): void {
  for (const box of root.querySelectorAll<HTMLElement>('.preset .summary')) {
    const track = box.querySelector<HTMLElement>('.summary-track')
    if (!track) continue
    box.classList.remove('is-marquee')
    track.style.removeProperty('--marq')
    track.style.removeProperty('--marq-dur')
    if (!box.clientWidth) continue
    const overflow = Math.ceil(track.scrollWidth - box.clientWidth)
    if (overflow < MARQUEE_MIN_OVERFLOW) continue
    track.style.setProperty('--marq', `${overflow}px`)
    track.style.setProperty('--marq-dur', `${Math.max(2.5, overflow / MARQUEE_PX_PER_S).toFixed(1)}s`)
    box.classList.add('is-marquee')
  }
}

let marqueeResizeTimer: ReturnType<typeof setTimeout> | undefined
window.addEventListener('resize', () => {
  clearTimeout(marqueeResizeTimer)
  marqueeResizeTimer = setTimeout(() => setupSummaryMarquees(), 120)
})

function renderPresets(presets: Preset[], active: ActiveSnapshot): void {
  const wrap = $('#presets')
  wrap.innerHTML = ''
  $('#preset-count').textContent = presets.length ? `${presets.length}` : ''
  $('#empty').classList.toggle('hidden', presets.length > 0)

  for (const preset of presets) {
    const activeNow = isActive(preset, active)
    const row = document.createElement('div')
    row.className = 'preset' + (activeNow ? ' active-preset' : '')
    row.dataset.id = preset.id
    row.innerHTML = `
      <div class="grip" data-tip="Drag to reorder">${ICON.grip}</div>
      <div class="tile">
        <canvas class="xprev" width="44" height="44"></canvas>
        <button type="button" class="xcolor tile-color" data-tip="Crosshair color" aria-label="Crosshair color"><span class="cp-mini" style="background:${colorToHex(preset.weapon?.CrosshairColor)}"></span></button>
      </div>
      <div class="info tip-wrap"${summaryText(preset) ? ` data-tip="${esc(summaryText(preset))}"` : ''}>
        <label class="name-field" data-tip="Click to rename">
          <input class="name" value="${esc(preset.name)}" spellcheck="false" aria-label="Preset name" />
        </label>
        <div class="summary">${summaryHtml(preset)}</div>
      </div>
      <div class="actions">
        <button class="edit quiet" data-tip="Edit" aria-label="Edit preset">${ICON.pencil}</button>
        <button class="dup quiet" data-tip="Duplicate" aria-label="Duplicate preset">${ICON.copy}</button>
        <button class="exp quiet" data-tip="Export to a file (share it)" aria-label="Export preset">${ICON.share}</button>
        <button class="del quiet" data-tip="Delete" aria-label="Delete preset">${ICON.trash}</button>
        <button class="hotkey${preset.hotkey ? ' has-key' : ''}" data-tip="${preset.hotkey ? `${esc(preset.hotkey)} - click to change, Backspace clears` : 'Set global hotkey'}">
          ${preset.hotkey ? esc(preset.hotkey) : ICON.key}
        </button>
        <button class="apply${activeNow ? ' is-active' : ''}" ${activeNow ? 'disabled' : ''}>
          ${activeNow ? 'In use' : 'Apply'}
        </button>
      </div>`

    const input = row.querySelector<HTMLInputElement>('.name')!
    const commit = async () => {
      const name = input.value.trim() || 'Untitled'
      input.value = name
      await flushWeaponWrite()
      await window.kova.rename(preset.id, name)
      preset.name = name
    }
    input.addEventListener('blur', commit)
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') input.blur()
    })

    const xprev = row.querySelector<HTMLCanvasElement>('.xprev')
    if (xprev) drawCrosshair(xprev, crosshair(preset), preset.weapon?.CrosshairColor)

    const colorBtn = row.querySelector<HTMLButtonElement>('.xcolor')
    if (colorBtn) {
      colorBtn.addEventListener('click', () => {
        cpick.show(colorBtn, colorToHex(preset.weapon?.CrosshairColor), (hexVal) => {
          const cc = hexToColor(hexVal)
          preset.weapon.CrosshairColor = cc
          ;(colorBtn.firstElementChild as HTMLElement).style.background = hexVal
          if (xprev) drawCrosshair(xprev, crosshair(preset), cc)
          queueWeaponWrite(preset.id, { CrosshairColor: cc })
        })
      })
    }
    row.querySelector('.edit')!.addEventListener('click', () => openEditor(preset))
    row.querySelector('.hotkey')!.addEventListener('click', (e) => recordHotkey(preset, e.currentTarget as HTMLElement))
    row.querySelector('.dup')!.addEventListener('click', async () => {
      await flushWeaponWrite()
      appCtx.current!.presets = await window.kova.duplicate(preset.id)
      renderPresets(appCtx.current!.presets, appCtx.current!.active!)
    })
    row.querySelector('.exp')!.addEventListener('click', async () => {
      await flushWeaponWrite()
      const res = await window.kova.exportPresets(preset.id)
      if (res.ok) toast('Preset exported.')
      else if (!res.canceled) toast(esc(res.error || 'Export failed.'), 'err')
    })
    const applyBtn = row.querySelector('.apply')!
    if (!activeNow) applyBtn.addEventListener('click', () => applyPreset(preset))
    row.querySelector('.del')!.addEventListener('click', async () => {
      await flushWeaponWrite()
      appCtx.current!.presets = await window.kova.remove(preset.id)
      renderPresets(appCtx.current!.presets, appCtx.current!.active!)
    })

    const grip = row.querySelector<HTMLElement>('.grip')!
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      grip.setPointerCapture(e.pointerId)
      dragReordering = true
      row.classList.add('dragging')
      document.body.classList.add('row-dragging')
      const rows = () => [...wrap.querySelectorAll<HTMLElement>('.preset')]
      const move = (ev: PointerEvent) => {
        const target = rows().find(
          (el) => el !== row && ev.clientY < el.getBoundingClientRect().top + el.offsetHeight / 2
        )
        if (target === row.nextElementSibling || (!target && row === wrap.lastElementChild)) return
        const before = new Map(rows().map((el) => [el, el.getBoundingClientRect().top]))
        if (target) wrap.insertBefore(row, target)
        else wrap.appendChild(row)
        for (const [el, top] of before) {
          if (el === row) continue
          const d = top - el.getBoundingClientRect().top
          if (d)
            el.animate([{ transform: `translateY(${d}px)` }, { transform: 'none' }], {
              duration: 130,
              easing: 'ease-out',
            })
        }
      }
      const finish = async () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
        row.classList.remove('dragging')
        document.body.classList.remove('row-dragging')
        dragReordering = false
        await flushWeaponWrite()
        appCtx.current!.presets = await window.kova.reorder(rows().map((el) => el.dataset.id!))
        renderPresets(appCtx.current!.presets, appCtx.current!.active!)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
    })
    wrap.appendChild(row)
  }
  requestAnimationFrame(() => setupSummaryMarquees(wrap))
}

function recordHotkey(preset: Preset, chip: HTMLElement): void {
  chip.textContent = 'press keys…'
  chip.classList.add('recording')
  const onKey = async (e: KeyboardEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') return cleanup()
    if (e.key === 'Backspace' || e.key === 'Delete') {
      await flushWeaponWrite()
      appCtx.current!.presets = await window.kova.setHotkey(preset.id, null)
      cleanup()
      renderPresets(appCtx.current!.presets, appCtx.current!.active!)
      return
    }
    const main = normalizeKey(e)
    if (!main) return
    const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean)
    if (!mods.length && !/^F\d+$/.test(main)) {
      toast('Use Ctrl, Alt, Shift or an F-key.', 'warn')
      return
    }
    if (mods.join('+') === 'Shift' && !/^F\d+$/.test(main)) {
      toast('Shift + a letter or number would stop you typing it anywhere. Add Ctrl or Alt.', 'warn')
      return
    }
    if (mods.join('+') === 'Ctrl' && /^[ACSVXYZ]$/.test(main)) {
      toast(`Ctrl+${main} is copy / paste / undo territory. Pick another combo.`, 'warn')
      return
    }
    const accel = [...mods, main].join('+')
    await flushWeaponWrite()
    appCtx.current!.presets = await window.kova.setHotkey(preset.id, accel)
    cleanup()
    renderPresets(appCtx.current!.presets, appCtx.current!.active!)
    if (appCtx.current!.presets.find((p) => p.id === preset.id)?.hotkey === accel)
      toast(`Hotkey <b>${esc(accel)}</b> set.`)
    else toast(`<b>${esc(accel)}</b> is already taken by another app. Pick another combo.`, 'warn')
  }
  const cleanup = () => {
    window.removeEventListener('keydown', onKey, true)
    renderPresets(appCtx.current!.presets!, appCtx.current!.active!)
  }
  window.addEventListener('keydown', onKey, true)
}

function normalizeKey(e: KeyboardEvent): string | null {
  const k = e.key
  if (/^F\d{1,2}$/.test(k)) return k
  if (/^[a-zA-Z]$/.test(k)) return k.toUpperCase()
  if (/^[0-9]$/.test(k)) return k
  return null
}

async function reenterScenario(): Promise<void> {
  const res = await window.kova.restartScenario()
  if (res.ok) toast(`Re-entering <b>${esc(res.scenario)}</b>. Reset when ready.`, 'ok', 5000)
  else toast(esc(res.error || "Couldn't re-enter the scenario."), 'err')
}

async function restartGame(): Promise<void> {
  const res = await window.kova.restartGame()
  if (res.ok) toast("Restarting KovaaK's. Sens and DPI load with it.", 'ok', 5000)
  else toast(esc(res.error || "Couldn't restart KovaaK's."), 'err')
}

let weaponWrite: { id: string; patch: WeaponSettings; timer: ReturnType<typeof setTimeout> } | null = null
let weaponFlushChain: Promise<void> = Promise.resolve()
function queueWeaponWrite(id: string, patch: WeaponSettings): void {
  if (weaponWrite && weaponWrite.id !== id) void flushWeaponWrite()
  clearTimeout(weaponWrite?.timer)
  weaponWrite = {
    id,
    patch: { ...weaponWrite?.patch, ...patch },
    timer: setTimeout(() => void flushWeaponWrite(), 250),
  }
}
function flushWeaponWrite(): Promise<void> {
  const w = weaponWrite
  if (w) {
    weaponWrite = null
    clearTimeout(w.timer)
    weaponFlushChain = weaponFlushChain
      .then(async () => {
        const updated = await window.kova.updateWeapon(w.id, w.patch)
        const fresh = updated.find((p) => p.id === w.id)
        const cur = appCtx.current?.presets?.find((p) => p.id === w.id)
        if (fresh && cur) cur.weapon = fresh.weapon
      })
      .catch(() => {})
  }
  return weaponFlushChain
}

async function applyPreset(preset: Preset): Promise<void> {
  try {
    await flushWeaponWrite()
    const { weaponChanged, theme, running, followUp, launchOnly } = await window.kova.apply(preset.id)
    await refresh()
    if (followUp?.mode === 'restart' && followUp.ok)
      return toast("Restarting KovaaK's to apply everything.", 'ok', 5000)
    const reentered = followUp?.mode === 'reenter' && followUp.ok
    const failed = followUp?.mode === 'restart' && followUp.error ? `${esc(followUp.error)} ` : ''
    const pending =
      running && launchOnly?.length
        ? launchOnly.map((f) => `${f.field} ${round2(f.value)}`).join(' & ')
        : ''
    const restartNote = pending ? ` <b>${esc(pending)}</b> applies after a restart.` : ''
    const reenter =
      weaponChanged && running && !reentered
        ? { label: 'Re-enter', run: () => void reenterScenario() }
        : pending
          ? { label: "Restart KovaaK's", run: () => void restartGame() }
          : null
    const live = weaponChanged ? (reentered ? 'Crosshair and sounds are live.' : 'Applied. Re-enter to load it.') : ''
    const lead = `${failed}${live}${restartNote}`.trim()
    if (theme === 'live') {
      toast(
        `${lead} For the theme, switch to another theme and back to <b>!KovaPreset</b> in KovaaK's.`.trim(),
        failed ? 'warn' : 'ok',
        6500,
        reenter
      )
    } else if (theme === 'arming') {
      toast(`${lead} Pick the <b>!KovaPreset</b> theme once in KovaaK's.`.trim(), 'warn', 8000, reenter)
    } else if (theme === 'applied' || (!running && launchOnly?.length)) {
      toast(lead || 'Applied. Live on your next launch.', 'ok', 3600, reenter)
    } else if (lead) {
      toast(lead, failed || pending ? 'warn' : 'ok', 5000, reenter)
    } else {
      toast('Already active.')
    }
  } catch (err) {
    toast(esc(String((err as Error).message || err)), 'err')
  }
}

let lastRenderSig = ''
let prevInstall: string | null | undefined

async function refresh(rescan?: boolean): Promise<void> {
  if (!$('#builder').classList.contains('hidden')) return
  if (document.querySelector('#hud-view:not(.hidden)')) return
  if (dragReordering) return
  if (cpick.isOpen()) return
  if (weaponWrite) return
  const current = await window.kova.state(rescan ? { rescan: true } : undefined)
  appCtx.current = current
  if (rescan || current.install !== prevInstall) {
    prevInstall = current.install
    runHealth({ autoOpen: true })
  }
  maybeOfferUpdate()
  maybeShowUpdated()
  const pill = $('#game-pill')
  $('#app-version').textContent = current.appVersion || ''
  $('#install-path').textContent = current.install ? `Found through Steam: ${current.install}` : 'Not found through Steam.'
  document.body.dataset.game = current.gameRunning ? 'on' : 'off'
  setView(appCtx.view)
  if (!current.install || !current.active || !current.presets) {
    pill.textContent = "KovaaK's not found"
    pill.className = 'status status-off'
    lastRenderSig = ''
    return
  }
  pill.textContent = current.gameRunning ? "KovaaK's running" : "KovaaK's closed"
  pill.className = 'status ' + (current.gameRunning ? 'status-on' : 'status-off')
  $('#deactivate').classList.toggle('hidden', !current.canRestore)
  const sig = JSON.stringify([current.active, current.presets, current.pending, current.install])
  if (!rescan && sig === lastRenderSig) return
  lastRenderSig = sig
  const alreadySaved = current.presets.some((p) => isActive(p, current.active!))
  const cap = $<HTMLButtonElement>('#capture')
  cap.disabled = alreadySaved
  cap.dataset.tip = alreadySaved ? 'Already saved as a preset' : 'Save this setup as a preset'
  renderActive(current.active)
  renderPresets(current.presets, current.active)
}

// ---- sidebar views ----
function setView(v: string): void {
  appCtx.view = v
  for (const b of document.querySelectorAll<HTMLElement>('.nav-item')) {
    b.classList.toggle('on', b.dataset.view === v)
    if (b.dataset.view === v) b.setAttribute('aria-current', 'page')
    else b.removeAttribute('aria-current')
  }
  const current = appCtx.current
  const noInstall = !!current && !current.install
  $('#settings-view').classList.toggle('hidden', v !== 'settings')
  $('#progress-view').classList.toggle('hidden', v !== 'progress')
  $('#sessions-view').classList.toggle('hidden', v !== 'sessions')
  $('#clips-view').classList.toggle('hidden', v !== 'clips')
  $('#tournaments-view').classList.toggle('hidden', v !== 'tournaments')
  $('#challenge-view').classList.toggle('hidden', v !== 'challenge')
  $('#snipes-view').classList.toggle('hidden', v !== 'snipes')
  $('#content').classList.toggle('hidden', v !== 'presets' || !current?.install)
  $('#not-found').classList.toggle(
    'hidden',
    v === 'settings' ||
      v === 'progress' ||
      v === 'sessions' ||
      v === 'clips' ||
      v === 'tournaments' ||
      v === 'challenge' ||
      v === 'snipes' ||
      !noInstall
  )
}

async function showView(v: string): Promise<void> {
  if (v === appCtx.view) return
  if (appCtx.view === 'hud' && !(await hudLeave())) return
  setView(v)
  if (v === 'hud') hudOpen()
  else if (v === 'presets') refresh()
  else if (v === 'progress') renderProgress()
  else if (v === 'sessions') renderSessions()
  else if (v === 'clips') renderClips()
  else if (v === 'tournaments') renderTournaments()
  else if (v === 'challenge') renderChallenge()
  else if (v === 'snipes') renderSnipes()
}

appCtx.refresh = refresh
appCtx.setView = setView
appCtx.showView = showView

for (const b of document.querySelectorAll<HTMLElement>('.nav-item'))
  b.addEventListener('click', () => {
    if (b.dataset.view) showView(b.dataset.view)
  })
setView(appCtx.view)

$('#capture').addEventListener('click', async () => {
  const name = `Preset ${(appCtx.current?.presets?.length || 0) + 1}`
  appCtx.current!.presets = await window.kova.capture(name)
  renderPresets(appCtx.current!.presets, appCtx.current!.active!)
  toast('Setup saved as a preset.')
})

// ---- preset builder ----
const builder = $('#builder')

function makeCombo(input: HTMLInputElement, getList: () => string[], renderItem?: (o: string) => string): void {
  const wrap = input.parentElement!
  wrap.classList.add('combo')
  const list = document.createElement('div')
  list.className = 'combo-list hidden'
  wrap.appendChild(list)
  let filtered: string[] = []
  let idx = -1

  const render = () => {
    list.innerHTML =
      filtered
        .map(
          (o, i) =>
            `<div class="combo-item${i === idx ? ' focus' : ''}" data-v="${esc(o)}">${renderItem ? renderItem(o) : ''}${esc(o)}</div>`
        )
        .join('') || '<div class="combo-empty">no matches</div>'
    list.classList.remove('hidden')
    list.querySelector('.focus')?.scrollIntoView({ block: 'nearest' })
  }
  const open = () => {
    const q = input.value.trim().toLowerCase()
    filtered = getList().filter((o) => o.toLowerCase().includes(q))
    idx = -1
    render()
  }
  const close = () => list.classList.add('hidden')
  const commit = (val: string) => {
    input.value = val
    close()
    input.dispatchEvent(new Event('change'))
  }
  const pickFocused = () => {
    if (idx >= 0 && filtered[idx] != null) commit(filtered[idx])
  }

  input.addEventListener('focus', open)
  input.addEventListener('input', open)
  input.addEventListener('blur', () => setTimeout(close, 120))
  input.addEventListener('keydown', (e) => {
    if (list.classList.contains('hidden') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      open()
      return e.preventDefault()
    }
    if (e.key === 'ArrowDown') {
      idx = Math.min(idx + 1, filtered.length - 1)
      render()
      e.preventDefault()
    } else if (e.key === 'ArrowUp') {
      idx = Math.max(idx - 1, 0)
      render()
      e.preventDefault()
    } else if (e.key === 'Enter') {
      pickFocused()
      e.preventDefault()
    } else if (e.key === 'Escape') {
      close()
    }
  })
  list.addEventListener('mousedown', (e) => {
    const item = (e.target as Element | null)?.closest('.combo-item') as HTMLElement | null
    if (item && item.dataset.v != null) {
      commit(item.dataset.v)
      e.preventDefault()
    }
  })
}

makeCombo($<HTMLInputElement>('#b-theme'), () => appCtx.current?.options?.themes || [])
makeCombo(
  $<HTMLInputElement>('#b-crosshair'),
  () => appCtx.current?.options?.crosshairs || [],
  (o) => `<img class="combo-ximg" src="${crosshairUrl(o)}" loading="lazy" alt="" />`
)
makeCombo($<HTMLInputElement>('#b-sound'), () => appCtx.current?.options?.sounds || [])
makeCombo($<HTMLInputElement>('#b-killsound'), () => appCtx.current?.options?.sounds || [])

let editingPresetId: string | null = null
let builderColorTouched = false
let builderSizeTouched = false
let builderSrc: SnapLike | null = null

function updateBuilderPreview(): void {
  if (!builderSrc) return
  const typed = $<HTMLInputElement>('#b-crosshair').value.trim()
  const file = appCtx.current?.options?.crosshairs?.includes(typed) ? typed : crosshair(builderSrc)
  drawCrosshairScaled(
    $<HTMLCanvasElement>('#b-xprev'),
    file,
    $('#b-color').dataset.value || '#ffffff',
    Number($<HTMLInputElement>('#b-size').value) || 1
  )
}

function populateBuilder(preset?: Preset): void {
  const current = appCtx.current
  if (!current?.options || !current.active) return
  editingPresetId = preset ? preset.id : null
  const src: SnapLike = preset || current.active
  builderSrc = src
  const themeLabel = preset ? themeName(preset) : activeThemeLabel(current.active, current.presets).name
  $<HTMLInputElement>('#b-theme').placeholder = `keep current (${themeLabel || 'none'})`
  $<HTMLInputElement>('#b-crosshair').placeholder = `keep current (${noExt(crosshair(src)) || 'none'})`
  $<HTMLInputElement>('#b-sound').placeholder = `keep current (${bodyHit(src) || 'none'})`
  const curSens = sensOf(src)
  $<HTMLInputElement>('#b-sens').placeholder = `keep current (${curSens ? round2(Number(curSens.value)) : 'none'})`
  $<HTMLInputElement>('#b-dpi').placeholder = `keep current (${src.primary?.integerSettings?.DPI ?? 'none'})`
  const hex = colorToHex(src?.weapon?.CrosshairColor)
  builderColorTouched = false
  const colorEl = $('#b-color')
  colorEl.dataset.value = hex
  ;(colorEl.firstElementChild as HTMLElement).style.background = hex
  $('#b-color-hex').textContent = hex
  $<HTMLInputElement>('#b-name').value = preset ? preset.name : ''
  $<HTMLInputElement>('#b-theme').value = ''
  $<HTMLInputElement>('#b-sens').value = ''
  $<HTMLInputElement>('#b-dpi').value = ''
  $<HTMLInputElement>('#b-crosshair').value = ''
  $<HTMLInputElement>('#b-sound').value = ''
  $<HTMLInputElement>('#b-killsound').value = ''
  builderSizeTouched = false
  $<HTMLInputElement>('#b-size').value = String(parseFloat(src.weapon?.CrosshairScale || '') || 1)
  $('#b-size-val').textContent = 'keep current'
  updateBuilderPreview()
  $('#b-create').textContent = preset ? 'Save changes' : 'Create preset'
  $('#b-note').textContent = preset
    ? 'Empty fields keep the preset as it is.'
    : "Pitch/volume and the rest of your settings are carried over from your current setup. Sens uses your current sens scale; sens and DPI both apply on the game's next launch."
}

function openEditor(preset: Preset): void {
  populateBuilder(preset)
  builder.classList.remove('hidden')
  $<HTMLInputElement>('#b-name').focus()
}

$('#toggle-builder').addEventListener('click', () => {
  const show = builder.classList.contains('hidden') || editingPresetId != null
  if (show) populateBuilder()
  builder.classList.toggle('hidden', !show)
})
$('#b-cancel').addEventListener('click', () => {
  editingPresetId = null
  builder.classList.add('hidden')
})
$('#b-color').addEventListener('click', () => {
  const btn = $('#b-color')
  cpick.show(btn, btn.dataset.value || '#ffffff', (hexVal) => {
    builderColorTouched = true
    btn.dataset.value = hexVal
    ;(btn.firstElementChild as HTMLElement).style.background = hexVal
    $('#b-color-hex').textContent = hexVal
    updateBuilderPreview()
  })
})
$('#b-size').addEventListener('input', () => {
  builderSizeTouched = true
  $('#b-size-val').textContent = `${Number($<HTMLInputElement>('#b-size').value).toFixed(2)}×`
  updateBuilderPreview()
})
$('#b-crosshair').addEventListener('change', updateBuilderPreview)
$('#b-crosshair').addEventListener('input', updateBuilderPreview)
$('#b-create').addEventListener('click', async () => {
  const opts = appCtx.current?.options
  if (!opts) return
  const pick = (id: string, list: string[], label: string): string | null => {
    const v = $<HTMLInputElement>(id).value.trim()
    if (!v) return null
    if (!list.includes(v)) throw new Error(`"${v}" is not an installed ${label}`)
    return v
  }
  const numPick = (id: string, label: string, integer: boolean): number | null => {
    const v = $<HTMLInputElement>(id).value.trim()
    if (!v) return null
    const n = Number(v)
    if (Number.isNaN(n) || n <= 0 || (integer && !Number.isInteger(n)))
      throw new Error(`"${v}" isn't a valid ${label}`)
    return n
  }
  let picks: PresetPicks
  try {
    picks = {
      name:
        $<HTMLInputElement>('#b-name').value.trim() ||
        (editingPresetId ? null : `Preset ${(appCtx.current?.presets?.length || 0) + 1}`),
      theme: pick('#b-theme', opts.themes, 'theme'),
      crosshair: pick('#b-crosshair', opts.crosshairs, 'crosshair'),
      crosshairScale: builderSizeTouched ? Number($<HTMLInputElement>('#b-size').value) : null,
      crosshairColor:
        editingPresetId && !builderColorTouched ? null : hexToColor($('#b-color').dataset.value || '#ffffff'),
      bodyHit: pick('#b-sound', opts.sounds, 'sound'),
      killSound: pick('#b-killsound', opts.sounds, 'sound'),
      sens: numPick('#b-sens', 'sens', false),
      dpi: numPick('#b-dpi', 'DPI', true),
    }
  } catch (err) {
    return toast(esc((err as Error).message), 'err')
  }
  await flushWeaponWrite()
  if (editingPresetId) {
    appCtx.current!.presets = await window.kova.updatePreset(editingPresetId, picks)
    editingPresetId = null
    toast('Preset updated.')
  } else {
    appCtx.current!.presets = await window.kova.build(picks)
    toast('Preset created.')
  }
  renderPresets(appCtx.current!.presets, appCtx.current!.active!)
  builder.classList.add('hidden')
})

$('#refresh').addEventListener('click', async (e) => {
  const btn = e.currentTarget as HTMLElement
  btn.classList.add('spinning')
  await refresh(true)
  setTimeout(() => btn.classList.remove('spinning'), 600)
  toast(appCtx.current?.install ? 'Re-scanned.' : "Still can't find KovaaK's.", appCtx.current?.install ? '' : 'warn')
})
$('#health').addEventListener('click', showHealth)
$('#help').addEventListener('click', showHelp)
$('#win-min').addEventListener('click', () => window.kova.winMinimize())
$('#win-close').addEventListener('click', () => window.kova.winClose())
$('#import').addEventListener('click', async () => {
  const res = await window.kova.importPresets()
  if (res.ok && res.presets) {
    appCtx.current!.presets = res.presets
    renderPresets(appCtx.current!.presets, appCtx.current!.active!)
    toast(`Imported ${res.count} preset${res.count === 1 ? '' : 's'}.`)
  } else if (!res.canceled) {
    toast(esc(res.error || 'Import failed.'), 'err')
  }
})

// ---- settings ----
const APPLY_MODE_HELP: Record<ApplyMode, string> = {
  manual: 'Only writes the files. Re-enter your scenario yourself, sens and DPI on next launch.',
  reenter: 'Crosshair and sounds go live now. Sens and DPI wait for the next launch.',
  restart: 'Everything applies, sens and DPI included. Takes about 40 seconds.',
}
const setApplyModeSummary = (mode: ApplyMode): void => {
  $('#apply-mode-summary').textContent = APPLY_MODE_HELP[mode] || ''
}

async function loadSettingsUi(): Promise<void> {
  const s = await window.kova.getSettings()
  onboarded = !!s.onboarded
  const mode = s.applyMode
  for (const el of document.querySelectorAll<HTMLInputElement>('input[name="apply-mode"]'))
    el.checked = el.value === mode
  setApplyModeSummary(mode)
  $('#launch-startup').setAttribute('aria-checked', String(s.launchOnStartup))
}

$('#launch-startup').addEventListener('click', async () => {
  const btn = $('#launch-startup')
  const next = await window.kova.setLaunchOnStartup(btn.getAttribute('aria-checked') !== 'true')
  btn.setAttribute('aria-checked', String(next))
})

for (const el of document.querySelectorAll<HTMLInputElement>('input[name="apply-mode"]'))
  el.addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement
    if (!input.checked) return
    const mode = input.value as ApplyMode
    await window.kova.setSettings({ applyMode: mode })
    setApplyModeSummary(mode)
  })

$('#deactivate').addEventListener('click', async () => {
  const res = await window.kova.deactivate()
  await refresh()
  if (!res.ok) return toast(esc(res.error || 'Nothing to restore.'), 'warn')
  toast(res.queued ? "Restored. Theme and HUD finish when you quit KovaaK's." : 'Original setup restored.', '')
})

$('#b-sound-play').addEventListener('click', () =>
  playSound($<HTMLInputElement>('#b-sound').value.trim() || bodyHit(appCtx.current?.active))
)
$('#b-killsound-play').addEventListener('click', () =>
  playSound(
    $<HTMLInputElement>('#b-killsound').value.trim() ||
      appCtx.current?.active?.primary?.stringSettings?.KillConfirmedSound ||
      ''
  )
)

window.kova.onChanged(() => refresh())
window.kova.onHotkeyApplied(({ name, theme, weaponChanged, followUp, launchOnly }) => {
  refresh()
  const restarting = followUp?.mode === 'restart' && followUp.ok
  const pending = launchOnly?.length ? launchOnly.map((f) => `${f.field} ${round2(f.value)}`).join(' & ') : ''
  const note = restarting
    ? "Restarting KovaaK's."
    : followUp?.mode === 'restart' && followUp.error
      ? esc(followUp.error)
      : pending
        ? `<b>${esc(pending)}</b> applies after a restart.`
        : theme === 'arming'
          ? 'Pick the <b>!KovaPreset</b> theme once.'
          : weaponChanged && !(followUp?.mode === 'reenter' && followUp.ok)
            ? 'Re-enter to load it.'
            : ''
  const needsYou = pending || theme === 'arming' || (followUp?.mode === 'restart' && followUp.error)
  toast(`Applied <b>${esc(name)}</b>.${note ? ` ${note}` : ''}`, !restarting && needsYou ? 'warn' : '')
})

$('#empty').innerHTML = emptyState(
  'idle',
  'No presets yet',
  "Set KovaaK's up how you like, then save it here.",
  '<button class="primary empty-capture">Save current setup</button>'
)
$('#empty').addEventListener('click', (e) => {
  if ((e.target as Element | null)?.closest('.empty-capture')) $('#capture').click()
})
$('#nf-empty').innerHTML = emptyState('uhoh', '', '', '<button class="nf-rescan">Re-scan</button>')
$('#nf-empty').addEventListener('click', (e) => {
  if ((e.target as Element | null)?.closest('.nf-rescan')) $('#refresh').click()
})
$('#closed-note').innerHTML = `${KOVI.asleep}<span>KovaaK's is closed. Presets apply right away.</span>`

initHud()
initKova()
initProgress()
initSessions()
initClips()
initTournaments()
initChallenge()
initSnipes()

async function boot(): Promise<void> {
  try {
    await loadSettingsUi()
    await refresh()
  } catch {}
  setInterval(() => void refresh(), 5000)
  try {
    const hadOnboarded = onboarded
    if (!onboarded) await showWizard()
    onboarded = true
    await runHealth({ autoOpen: hadOnboarded })
  } catch {}
}
boot()

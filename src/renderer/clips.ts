import type { ClipMode, ClipRecord, ClipState } from '../shared/types'
import { $, appConfirm, appCtx, clock, dayLabel, emptyState, esc, fileUrl, fmt, keyOf, openModal, shortScenario, toast } from './shared'

const CLIP_MODE_HELP: Record<ClipMode, string> = {
  pb: 'A run that beats your best on its scenario.',
  session: "A run that beats your best on its scenario since you opened KovaaK's. PBs count too.",
  rankup: 'A run that reaches a new rank in the benchmark on Rank progress.',
  every: 'Every finished run.',
}
const KOVI_CLIP = `<svg viewBox="0 0 120 200" width="30" height="50" aria-hidden="true"><ellipse cx="60" cy="190" rx="30" ry="5" fill="#000" opacity="0.5"/><path d="M16 24V10h14M104 24V10H90M16 152v14h14M104 152v14H90" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="97" cy="34" r="7" fill="#f87171"/><rect x="30" y="16" width="60" height="152" rx="30" fill="#0d0d0f" stroke="#ff9a9a" stroke-width="5"/><ellipse cx="69" cy="38" rx="13" ry="6" fill="#2c2c33" transform="rotate(-24 69 38)"/><path d="M44 70q5 6 10 0" fill="none" stroke="#ff9a9a" stroke-width="6" stroke-linecap="round"/><rect x="67" y="62" width="8" height="14" rx="4" fill="#ff9a9a"/></svg>`

function clipWhen(at: number): string {
  const key = keyOf(new Date(at))
  const day = key === keyOf(new Date()) ? 'Today' : dayLabel(key)
  return `${day}, ${clock(at)}`
}

let clipsShown: ClipRecord[] = []
let clipSetupOpen = (() => {
  try {
    return localStorage.getItem('clipSetupOpen') === '1'
  } catch {
    return false
  }
})()

function setClipSetupOpen(open: boolean): void {
  clipSetupOpen = open
  try {
    localStorage.setItem('clipSetupOpen', open ? '1' : '0')
  } catch {}
}

const CHEVRON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>'
const TRASH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>'
const PLAY_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>'
const CLIP_THUMB_S = 8

const clipThumbCache = new Map<string, HTMLVideoElement>()

function clipThumbs(root: Element): void {
  const seen = new Set<string>()
  for (const v of root.querySelectorAll<HTMLVideoElement>('.cl-thumb video[data-src]')) {
    const key = v.dataset.src!
    seen.add(key)
    const kept = clipThumbCache.get(key)
    if (kept) {
      v.replaceWith(kept)
      if (kept.dataset.err) kept.closest('.cl-thumb')?.classList.add('cl-thumb-err')
      continue
    }
    v.addEventListener(
      'error',
      () => {
        v.dataset.err = '1'
        v.closest('.cl-thumb')?.classList.add('cl-thumb-err')
      },
      { once: true }
    )
    v.addEventListener('loadedmetadata', () => (v.currentTime = Math.min(CLIP_THUMB_S, (v.duration || 1) / 2)), {
      once: true,
    })
    v.src = key
    clipThumbCache.set(key, v)
  }
  for (const key of clipThumbCache.keys()) if (!seen.has(key)) clipThumbCache.delete(key)
}

async function deleteClip(clip: ClipRecord): Promise<boolean> {
  if (!(await appConfirm(`Delete this clip of ${clip.scenario}? It goes to the Recycle Bin.`, { okLabel: 'Delete', danger: true })))
    return false
  const r = await window.kova.clipDelete(clip.file)
  if (!r?.ok) {
    toast(esc(r?.error || "Couldn't delete that clip."), 'err')
    return false
  }
  toast('Clip moved to the Recycle Bin.')
  if (appCtx.view === 'clips') renderClips()
  return true
}

function playClip(clip: ClipRecord): void {
  const wrap = openModal(`<div class="modal modal-video" role="dialog" aria-modal="true" aria-label="Clip">
      <div class="mv-head">
        <span class="pg-name"><span class="pg-title">${esc(clip.scenario)}</span>
          <span class="pg-odds"><span class="num">${esc(fmt(clip.score))}</span> · ${esc(clip.why)} · ${esc(clipWhen(clip.at))}</span></span>
      </div>
      <video class="mv-video" src="${fileUrl(clip.file)}" controls autoplay></video>
      <div class="modal-actions">
        <button class="mv-del m-danger">Delete</button>
        <button class="mv-ext">Open in your player</button>
        <button class="m-cancel primary">Close</button>
      </div>
    </div>`)
  const video = wrap.querySelector<HTMLVideoElement>('video')!
  const cancelBtn = wrap.querySelector<HTMLButtonElement>('.m-cancel')!
  wrap.querySelector('.mv-ext')!.addEventListener('click', () => {
    window.kova.clipPlay(clip.file)
    cancelBtn.click()
  })
  wrap.querySelector('.mv-del')!.addEventListener('click', async () => {
    video.pause?.()
    if (await deleteClip(clip)) cancelBtn.click()
  })
  video.addEventListener('error', () => {
    video.replaceWith(
      Object.assign(document.createElement('p'), {
        className: 'mv-err',
        textContent: "This clip won't play here. Open it in your player instead.",
      })
    )
  })
  const onKey = (e: KeyboardEvent) => {
    if (!wrap.isConnected) return document.removeEventListener('keydown', onKey, true)
    if (e.key === ' ') {
      if (video.paused) void video.play()
      else video.pause()
    } else if (e.key === 'ArrowLeft') video.currentTime = Math.max(0, video.currentTime - 5)
    else if (e.key === 'ArrowRight') video.currentTime = Math.min(video.duration || 0, video.currentTime + 5)
    else return
    e.preventDefault()
  }
  document.addEventListener('keydown', onKey, true)
}

const obsStatus = (c: ClipState): string =>
  ({
    connected: '<span class="status status-on">Connected</span>',
    connecting: '<span class="status status-off">Connecting…</span>',
    error: '<span class="status status-err">Not connected</span>',
    off: '<span class="status status-off">Off</span>',
  })[c.obs.status] || '<span class="status status-off">Off</span>'

export async function renderObsSettings(): Promise<void> {
  const c = await window.kova.clipGet()
  const desc = !c.on
    ? `${esc(c.host)}:${c.port} · connects while the autoclipper is on`
    : c.obs.status === 'error'
      ? esc(c.obs.error || "Couldn't reach OBS")
      : `${esc(c.host)}:${c.port} · for the autoclipper`
  $('#obs-rows').innerHTML = `<div class="setting-row">
      <div class="setting-text"><span class="setting-label">Connection</span><span class="setting-desc">${desc}</span></div>
      ${c.on ? obsStatus(c) : ''}
      <button class="obs-change">Change</button>
    </div>`
}

async function openObsDialog(): Promise<void> {
  const c = await window.kova.clipGet()
  const w = openModal(
    `<div class="modal obs-modal" role="dialog" aria-labelledby="obs-title">
      <div><h2 id="obs-title">Connect OBS</h2><p class="setting-desc">Built into OBS 28 and newer, no plugin needed.</p></div>
      <ol class="obs-steps">
        <li><span class="obs-n">1</span><span>In OBS: <b>Tools</b> → <b>WebSocket Server Settings</b>, tick <b>Enable WebSocket server</b>.</span></li>
        <li><span class="obs-n">2</span><span>Click <b>Show Connect Info</b> and copy the port and password here.</span></li>
      </ol>
      <div class="obs-fields">
        <label class="field"><span class="field-label">Address</span><input id="obs-host" type="text" value="${esc(c.host)}" spellcheck="false" /></label>
        <label class="field"><span class="field-label">Port</span><input id="obs-port" type="text" inputmode="numeric" value="${c.port}" /></label>
        <label class="field obs-pass"><span class="field-label">Password</span><input id="obs-pw" type="password" placeholder="${c.hasPassword ? 'unchanged' : 'none'}" /></label>
      </div>
      <div class="modal-actions"><button class="m-cancel">Cancel</button><button class="primary m-ok">Connect</button></div>
    </div>`,
    async (ok) => {
      if (!ok) return
      const port = Number(w.querySelector<HTMLInputElement>('#obs-port')!.value.trim())
      await window.kova.clipSet({
        host: w.querySelector<HTMLInputElement>('#obs-host')!.value.trim(),
        port: Number.isInteger(port) ? port : undefined,
      })
      const pw = w.querySelector<HTMLInputElement>('#obs-pw')!.value
      if (pw) await window.kova.clipSetPassword(pw)
      toast(c.on ? 'Connecting to OBS…' : 'Saved. OBS connects when the autoclipper is on.', 'ok')
      renderObsSettings()
    }
  )
  w.querySelector<HTMLInputElement>('#obs-host')!.focus()
}

export async function renderClips(): Promise<void> {
  const el = $('#clips-view')
  const c = await window.kova.clipGet()
  const obsDesc =
    c.obs.status === 'error'
      ? esc(c.obs.error || "Couldn't reach OBS")
      : c.obs.status === 'connected'
        ? 'Replay buffer on · set up in Settings'
        : 'Set up in Settings'
  const modeLabels: Record<ClipMode, string> = {
    pb: 'Every PB',
    session: 'Session highs',
    rankup: 'Rank-ups',
    every: 'Every run',
  }
  const seg = (['pb', 'session', 'rankup', 'every'] as const)
    .map(
      (m) =>
        `<button role="radio" class="cl-mode${c.mode === m ? ' on' : ''}" aria-checked="${c.mode === m}" data-m="${m}">${modeLabels[m]}</button>`
    )
    .join('')
  clipsShown = c.clips
  const clips = c.clips.length
    ? `<div class="cl-grid">${c.clips
        .map(
          (x) => `<div class="cl-card" role="button" tabindex="0" data-f="${esc(x.file)}" aria-label="Play ${esc(x.scenario)}, ${esc(fmt(x.score))}">
            <div class="cl-thumb">
              <video muted preload="metadata" playsinline data-src="${esc(fileUrl(x.file))}#t=${CLIP_THUMB_S}"></video>
              <span class="cl-play-badge">${PLAY_ICON}</span>
              <span class="cl-why-badge${x.why === 'Run' ? '' : ' cl-why-hl'}">${esc(x.why)}</span>
              <button class="icon-btn cl-del" data-f="${esc(x.file)}" aria-label="Delete clip" title="Delete clip">${TRASH}</button>
            </div>
            <div class="cl-meta">
              <span class="cl-title">${esc(x.scenario)}</span>
              <span class="cl-sub"><span class="num">${esc(fmt(x.score))}</span> · ${esc(clipWhen(x.at))}${x.trimmed ? '' : ' · full buffer'}</span>
            </div>
          </div>`
        )
        .join('')}</div>`
    : emptyState('idle', 'No clips yet', 'With OBS connected, the next run worth keeping lands here.')

  const ready = c.on && c.obs.status === 'connected'
  const collapsed = ready && !clipSetupOpen
  const folderShort = String(c.folder).split(/[\\/]/).slice(-2).join('\\')
  const summary = ready
    ? `<div class="setting-row cl-summary" role="button" tabindex="0" aria-expanded="${!collapsed}">
        <div class="setting-text"><span class="setting-label">Ready to clip</span>
          <span class="setting-desc">${esc(modeLabels[c.mode])} · ${c.trim && c.ffmpeg ? 'trimmed to the run' : "OBS's whole buffer"} · ${esc(folderShort)}</span></div>
        ${obsStatus(c)}
        <span class="cl-chevron">${CHEVRON}</span>
      </div>`
    : ''

  el.innerHTML = `
    <div class="page-head">
      <div class="page-title"><h1>Autoclipper</h1><p class="lead">OBS saves a clip when a run is worth keeping.</p></div>
      <div class="page-actions"><button class="switch cl-on" role="switch" aria-checked="${c.on}" aria-label="Autoclipper on"></button></div>
    </div>
    <div class="rows${collapsed ? ' cl-collapsed' : ''}">
      ${summary}
      <div class="setting-row cl-detail">
        <div class="setting-text"><span class="setting-label">OBS</span><span class="setting-desc">${obsDesc}</span></div>
        ${c.on && !ready ? obsStatus(c) : ''}
        <button class="cl-settings">Settings</button>
      </div>
      <div class="setting-row cl-detail">
        <div class="setting-text"><span class="setting-label">Clip</span><span class="setting-desc">${esc(CLIP_MODE_HELP[c.mode])}</span></div>
        <div class="seg" role="radiogroup" aria-label="Clip">${seg}</div>
      </div>
      <div class="setting-row cl-detail">
        <div class="setting-text"><span class="setting-label">Trim to the run</span>
          <span class="setting-desc">${c.ffmpeg ? "Cuts the clip to the run plus 3 seconds each side. Off keeps OBS's whole buffer." : "Needs ffmpeg, which isn't installed. Clips keep OBS's whole buffer until it is."}</span></div>
        <button class="switch cl-trim" role="switch" aria-checked="${c.trim && c.ffmpeg}" aria-label="Trim to the run"${c.ffmpeg ? '' : ' disabled'}></button>
      </div>
      <div class="setting-row cl-detail">
        <div class="setting-text"><span class="setting-label">Skip first tries</span>
          <span class="setting-desc">No clip for your first run of a scenario each time you open KovaaK's.</span></div>
        <button class="switch cl-skipfirst" role="switch" aria-checked="${!!c.skipFirst}" aria-label="Skip first tries"></button>
      </div>
      <div class="setting-row cl-detail">
        <div class="setting-text"><span class="setting-label">Keep only the latest PB</span>
          <span class="setting-desc">A new PB clip moves your earlier PB clips of that scenario from this session to the Recycle Bin. Rank-up clips stay.</span></div>
        <button class="switch cl-replacepb" role="switch" aria-checked="${!!c.replacePb}" aria-label="Keep only the latest PB"></button>
      </div>
      <div class="setting-row cl-detail">
        <div class="setting-text"><span class="setting-label">Clips folder</span><span class="setting-desc cl-path">${esc(c.folder)} · one folder per scenario</span></div>
        <button class="cl-folder">Change</button>
        <button class="cl-open">Open</button>
      </div>
    </div>
    <section class="block cl-recent">
      <div class="section-head"><h2>Recent clips</h2></div>
      ${clips}
    </section>`
  clipThumbs(el)
}

export function initClips(): void {
  $('#obs-rows').addEventListener('click', (e) => {
    if ((e.target as Element | null)?.closest('.obs-change')) openObsDialog()
  })
  renderObsSettings()

  const clipsView = $('#clips-view')
  clipsView.addEventListener('pointerover', (e) => {
    const card = (e.target as Element | null)?.closest('.cl-card')
    const v = card?.querySelector<HTMLVideoElement>('video')
    if (v?.src && v.paused && !card!.contains(e.relatedTarget as Node | null)) v.play().catch(() => {})
  })
  clipsView.addEventListener('pointerout', (e) => {
    const card = (e.target as Element | null)?.closest('.cl-card')
    const v = card?.querySelector<HTMLVideoElement>('video')
    if (v && !card!.contains(e.relatedTarget as Node | null)) {
      v.pause()
      v.currentTime = CLIP_THUMB_S
    }
  })

  clipsView.addEventListener('click', async (e) => {
    const target = e.target as Element | null
    const sum = target?.closest('.cl-summary')
    if (sum && !target?.closest('button')) {
      setClipSetupOpen(sum.getAttribute('aria-expanded') !== 'true')
      return renderClips()
    }
    const b = target?.closest('button') as HTMLButtonElement | null
    const card = target?.closest('.cl-card') as HTMLElement | null
    if (card && !b) {
      const clip = clipsShown.find((x) => x.file === card.dataset.f)
      return clip ? playClip(clip) : card.dataset.f ? window.kova.clipPlay(card.dataset.f) : undefined
    }
    if (!b || b.disabled) return
    if (b.classList.contains('cl-on')) await window.kova.clipSet({ on: b.getAttribute('aria-checked') !== 'true' })
    else if (b.classList.contains('cl-trim'))
      await window.kova.clipSet({ trim: b.getAttribute('aria-checked') !== 'true' })
    else if (b.classList.contains('cl-skipfirst'))
      await window.kova.clipSet({ skipFirst: b.getAttribute('aria-checked') !== 'true' })
    else if (b.classList.contains('cl-replacepb'))
      await window.kova.clipSet({ replacePb: b.getAttribute('aria-checked') !== 'true' })
    else if (b.classList.contains('cl-mode') && b.dataset.m)
      await window.kova.clipSet({ mode: b.dataset.m as ClipMode })
    else if (b.classList.contains('cl-settings')) return appCtx.showView('settings')
    else if (b.classList.contains('cl-folder')) await window.kova.clipPickFolder()
    else if (b.classList.contains('cl-open')) return window.kova.clipOpenFolder()
    else if (b.classList.contains('cl-del')) {
      const clip = clipsShown.find((x) => x.file === b.dataset.f)
      if (clip) await deleteClip(clip)
      return
    } else return
    renderClips()
  })

  clipsView.addEventListener('keydown', (e) => {
    const el = e.target as HTMLElement | null
    if ((e.key === 'Enter' || e.key === ' ') && el && (el.classList.contains('cl-summary') || el.classList.contains('cl-card'))) {
      e.preventDefault()
      el.click()
    }
  })

  window.kova.onClipChanged(() => {
    if (appCtx.view === 'clips') renderClips()
    renderObsSettings()
  })
  window.kova.onClipSaved((clip) => {
    const t = $('#toast')
    toast(
      `<span class="cl-toast">${KOVI_CLIP}<span>Clip saved: <span class="cl-b">${esc(shortScenario(clip.scenario))}</span>, <span class="num">${esc(fmt(clip.score))}</span>, ${esc(clip.why)}</span></span>`,
      'ok',
      8000,
      { label: 'Play', run: () => playClip(clip) }
    )
    t.classList.add('toast-clip')
    setTimeout(() => t.classList.remove('toast-clip'), 8000)
  })
}

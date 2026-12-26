import type { AppState } from '../shared/types'

export function $<T extends Element = HTMLElement>(sel: string): T {
  return document.querySelector<T>(sel)!
}

export const appCtx: {
  current: AppState | null
  view: string
  refresh: (rescan?: boolean) => Promise<void>
  setView: (v: string) => void
  showView: (v: string) => Promise<void>
} = {
  current: null,
  view: 'presets',
  refresh: async () => {},
  setView: () => {},
  showView: async () => {},
}

export function esc(s: unknown): string {
  return String(s ?? '').replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] || c
  )
}

export function rankMark(rank: { iconData?: string | null; color?: string | null } | null | undefined, size = 16): string {
  if (rank?.iconData?.startsWith('data:image/'))
    return `<img class="rank-icon" src="${esc(rank.iconData)}" width="${size}" height="${size}" alt="">`
  return `<span class="pg-dot" style="background:${esc(rank?.color || '#71717a')}"></span>`
}

export const ICON = {
  pencil:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  trash:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6"/><path d="M10 11v6M14 11v6"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  copy:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  grip:
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></svg>',
  key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>',
  share:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m8 7 4-4 4 4"/><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.5 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.5a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  cross:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
} as const

export const STATUS_ICON: Record<string, string> = { ok: ICON.check, warn: ICON.warn, fail: ICON.cross }

export function colorToHex(cc: string | undefined): string {
  const m = String(cc || '').match(/X=([\d.]+)\s+Y=([\d.]+)\s+Z=([\d.]+)/)
  if (!m) return '#ffffff'
  const h = (f: string) =>
    Math.max(0, Math.min(255, Math.round(parseFloat(f) * 255)))
      .toString(16)
      .padStart(2, '0')
  return `#${h(m[1])}${h(m[2])}${h(m[3])}`
}

export function hexToColor(hex: string): string {
  const n = hex.replace('#', '')
  const v = (i: number) => (parseInt(n.slice(i, i + 2), 16) / 255).toFixed(3)
  return `X=${v(0)} Y=${v(2)} Z=${v(4)}`
}

const DIFFICULTY_WORDS = 'novice|intermediate|advanced|easier|easy|medium|harder|hard|expert'
export function shortScenario(n: string, difficulty?: string): string {
  const word = difficulty ? difficulty.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : DIFFICULTY_WORDS
  return n.replace(/^VT\s+/, '').replace(new RegExp(`\\s+(${word})\\b.*$`, 'i'), '') || n
}

export const fmt = (n: number | null | undefined): string =>
  n == null ? '-' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 1 })

const p2 = (n: number): string => String(n).padStart(2, '0')

export const KOVI = {
  idle: '<svg viewBox="0 0 120 200" width="44" height="74" aria-hidden="true"><ellipse cx="60" cy="190" rx="30" ry="5" fill="#000" opacity="0.5"/><rect x="30" y="16" width="60" height="152" rx="30" fill="#0d0d0f" stroke="#ff9a9a" stroke-width="4"/><ellipse cx="69" cy="38" rx="13" ry="6" fill="#2c2c33" transform="rotate(-24 69 38)"/><rect x="45" y="62" width="8" height="14" rx="4" fill="#ff9a9a"/><rect x="67" y="62" width="8" height="14" rx="4" fill="#ff9a9a"/></svg>',
  uhoh: '<svg viewBox="0 0 120 200" width="44" height="74" aria-hidden="true" overflow="visible"><ellipse cx="60" cy="190" rx="30" ry="5" fill="#000" opacity="0.5"/><rect x="30" y="16" width="60" height="152" rx="30" fill="#0d0d0f" stroke="#ff9a9a" stroke-width="4"/><ellipse cx="69" cy="38" rx="13" ry="6" fill="#2c2c33" transform="rotate(-24 69 38)"/><rect x="44" y="58" width="10" height="20" rx="5" fill="#ff9a9a"/><rect x="66" y="58" width="10" height="20" rx="5" fill="#ff9a9a"/><path d="M102 8v14" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><circle cx="102" cy="32" r="3" fill="#fff"/></svg>',
  asleep:
    '<svg viewBox="0 0 120 200" width="24" height="40" aria-hidden="true" overflow="visible"><ellipse cx="60" cy="190" rx="30" ry="5" fill="#000" opacity="0.5"/><rect x="30" y="16" width="60" height="152" rx="30" fill="#0d0d0f" stroke="#71717a" stroke-width="6"/><ellipse cx="69" cy="38" rx="13" ry="6" fill="#232328" transform="rotate(-24 69 38)"/><path d="M44 71h10M66 71h10" fill="none" stroke="#71717a" stroke-width="6" stroke-linecap="round"/><path d="M98 14h11l-11 13h11" fill="none" stroke="#a1a1aa" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
} as const

export const emptyState = (mood: keyof typeof KOVI, title: string, line = '', button = ''): string =>
  `<div class="empty">${KOVI[mood]}${title ? `<p class="empty-title">${title}</p>` : ''}${line ? `<p>${line}</p>` : ''}${button}</div>`

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

export const keyOf = (d: Date): string => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`

export const dateOf = (key: string): Date => {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function dayLabel(key: string): string {
  const today = keyOf(new Date())
  const yest = new Date()
  yest.setDate(yest.getDate() - 1)
  if (key === today) return 'Today'
  if (key === keyOf(yest)) return 'Yesterday'
  return dateOf(key).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
}

export function fmtDur(ms: number): string {
  const m = Math.round(ms / 60000)
  if (m < 1) return 'under 1m'
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${p2(m % 60)}m`
}

export const clock = (ts: number | Date): string =>
  new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

export function fileUrl(...parts: string[]): string {
  const p = parts.join('/').replace(/\\/g, '/')
  return 'file:///' + encodeURI(p).replace(/#/g, '%23')
}

export const koviChampion = (w: number, h: number): string =>
  `<svg viewBox="0 0 120 200" overflow="visible" width="${w}" height="${h}" aria-hidden="true" class="kovi-champ"><ellipse cx="60" cy="190" rx="30" ry="5" fill="#000" opacity="0.5"/><rect x="30" y="16" width="60" height="152" rx="30" fill="#0d0d0f" stroke="#ff9a9a" stroke-width="5"/><ellipse cx="69" cy="38" rx="13" ry="6" fill="#2c2c33" transform="rotate(-24 69 38)"/><path d="M44 74q5-9 10 0M66 74q5-9 10 0" fill="none" stroke="#ff9a9a" stroke-width="6" stroke-linecap="round"/><path d="M40 12L44 -4l10 9 6-12 6 12 10-9 4 16Z" fill="#fbbf24" stroke="#fbbf24" stroke-width="2" stroke-linejoin="round"/></svg>`

export function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`
}

export function openModal(html: string, onResult: (ok: boolean) => void = () => {}): HTMLDivElement {
  const wrap = document.createElement('div')
  wrap.className = 'modal-backdrop'
  wrap.innerHTML = html
  const done = (ok: boolean) => {
    document.removeEventListener('keydown', onKey, true)
    wrap.remove()
    onResult(ok)
  }
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation()
    if (e.key === 'Escape') done(false)
    else if (e.key === 'Enter') done(true)
  }
  wrap.addEventListener('mousedown', (e) => {
    if (e.target === wrap) done(false)
  })
  wrap.querySelector('.m-cancel')?.addEventListener('click', () => done(false))
  wrap.querySelector('.m-ok')?.addEventListener('click', () => done(true))
  document.addEventListener('keydown', onKey, true)
  document.body.appendChild(wrap)
  ;(wrap.querySelector('.m-ok') as HTMLElement | null)?.focus()
  return wrap
}

export function appConfirm(
  message: string,
  { okLabel = 'OK', danger = false }: { okLabel?: string; danger?: boolean } = {}
): Promise<boolean> {
  return new Promise((resolve) =>
    openModal(
      `<div class="modal" role="dialog" aria-modal="true">
        <p class="modal-msg">${esc(message)}</p>
        <div class="modal-actions">
          <button class="m-cancel">Cancel</button>
          <button class="m-ok${danger ? ' m-danger' : ' primary'}">${esc(okLabel)}</button>
        </div>
      </div>`,
      resolve
    )
  )
}

const TOAST_ICONS: Record<string, string> = {
  ok: '<path d="M20 6L9 17l-5-5"/>',
  warn: '<path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17.5v.5"/>',
  err: '<circle cx="12" cy="12" r="9"/><path d="M15 9l-6 6M9 9l6 6"/>',
  update: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
}

let toastTimer: ReturnType<typeof setTimeout> | undefined

export function toast(
  msg: string,
  kind: '' | 'ok' | 'warn' | 'err' | 'update' = '',
  ms = 3600,
  action: { label: string; run: () => void } | null = null
): void {
  const el = $('#toast')
  el.className = 'toast'
  const showIcon = TOAST_ICONS[kind] && (kind !== 'ok' || action) && !msg.includes('cl-toast')
  const icon = showIcon
    ? `<svg class="toast-icon ${kind}" viewBox="0 0 24 24" aria-hidden="true">${TOAST_ICONS[kind]}</svg>`
    : ''
  el.innerHTML = `${icon}<span class="toast-msg">${msg}</span>`
  if (action) {
    const btn = document.createElement('button')
    btn.className = 'toast-action'
    btn.textContent = action.label
    btn.addEventListener('click', () => {
      el.classList.add('hidden')
      action.run()
    })
    el.appendChild(btn)
  }
  el.classList.remove('hidden')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms)
}

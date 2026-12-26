import type { ProgressRow, ScenarioChart } from '../shared/types'
import { $, appCtx, clock, dayLabel, emptyState, esc, fmt, keyOf, MONTHS, rankMark, shortScenario, toast } from './shared'
import { renderKova } from './kova'

let progressOpts: { source?: string; difficulty?: string } = {}
let progressDetail: { name: string; days: number | null } | null = null
const RUNS_EACH = 3

function oddsText(r: ProgressRow): { text: string; good: boolean } {
  if (!r.next || r.odds == null) return { text: '', good: false }
  if (r.odds >= 0.5) return { text: `Likely to reach ${r.next.name}`, good: true }
  const inN = Math.round(1 / r.odds)
  if (inN > 50) return { text: `${r.next.name} needs more practice`, good: false }
  return { text: `1 in ${inN} runs reach ${r.next.name}`, good: inN <= 12 }
}

const GRAPH_W = 760
const GRAPH_H = 260
const RANGES: readonly [number | null, string][] = [
  [30, '30 days'],
  [90, '90 days'],
  [null, 'All'],
]

function niceStep(span: number): number {
  const raw = span / 4
  const p = 10 ** Math.floor(Math.log10(raw))
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? 10 * p
}

function smoothPath(pts: [number, number][]): string {
  if (pts.length < 2) return pts.length ? `M${pts[0][0]},${pts[0][1]}` : ''
  const n = pts.length
  const d: number[] = []
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0]
    d.push(dx ? (pts[i + 1][1] - pts[i][1]) / dx : 0)
  }
  const m = pts.map((_, i) =>
    i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2
  )
  for (let i = 0; i < n - 1; i++) {
    if (!d[i]) {
      m[i] = m[i + 1] = 0
      continue
    }
    const a = m[i] / d[i]
    const b = m[i + 1] / d[i]
    const h = Math.hypot(a, b)
    if (h > 3) {
      m[i] = (3 * a * d[i]) / h
      m[i + 1] = (3 * b * d[i]) / h
    }
  }
  let path = `M${pts[0][0]},${pts[0][1]}`
  for (let i = 0; i < n - 1; i++) {
    const dx = (pts[i + 1][0] - pts[i][0]) / 3
    path += ` C${pts[i][0] + dx},${pts[i][1] + m[i] * dx} ${pts[i + 1][0] - dx},${pts[i + 1][1] - m[i + 1] * dx} ${pts[i + 1][0]},${pts[i + 1][1]}`
  }
  return path
}

const shortDate = (ts: number): string => `${new Date(ts).getDate()} ${MONTHS[new Date(ts).getMonth()]}`

function graphSvg(c: ScenarioChart): string {
  const L = 44
  const R = GRAPH_W - 4
  const T = 8
  const B = GRAPH_H - 26
  const lo = c.lo ?? 0
  const hi = c.hi ?? 1
  const X = (x: number) => (L + x * (R - L)).toFixed(1)
  const Y = (y: number) => (B - y * (B - T)).toFixed(1)
  const yOf = (v: number) => (v - lo) / (hi - lo)
  const color = (l: { color: string | null }) => esc(l.color || '#71717a')

  const step = niceStep(hi - lo)
  let grid = ''
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step)
    grid += `<line x1="${L}" x2="${R}" y1="${Y(yOf(v))}" y2="${Y(yOf(v))}" class="pg-grid"/>
      <text x="${L - 8}" y="${Number(Y(yOf(v))) + 4}" class="pg-axis" text-anchor="end">${esc(fmt(v))}</text>`
  let dates = ''
  for (let i = 0; i <= 3; i++) {
    const ts = c.from + ((c.to - c.from) * i) / 3
    dates += `<text x="${X(i / 3)}" y="${GRAPH_H - 6}" class="pg-axis" text-anchor="${['start', 'middle', 'middle', 'end'][i]}">${i === 3 ? 'Today' : esc(shortDate(ts))}</text>`
  }
  const bands = c.lines
    .map((l, i) => {
      const top = Math.min(1, c.lines[i + 1]?.y ?? 1)
      const bottom = Math.max(0, l.y)
      return `<rect x="${L}" width="${R - L}" y="${Y(top)}" height="${(Number(Y(bottom)) - Number(Y(top))).toFixed(1)}" fill="${color(l)}" opacity="0.06"/>
        <line x1="${L}" x2="${R}" y1="${Y(l.y)}" y2="${Y(l.y)}" stroke="${color(l)}" stroke-dasharray="4 4" opacity="0.8"/>`
    })
    .join('')
  const labels = c.lines
    .map(
      (l) =>
        `<text class="pg-line-label" x="${R - 4}" y="${Number(Y(l.y)) - 6}" fill="${color(l)}" text-anchor="end">${esc(l.name)} ${esc(fmt(l.score))}</text>`
    )
    .join('')
  const curve = smoothPath(c.best.map(([x, y]) => [Number(X(x)), Number(Y(y))]))
  const area = `<path d="${curve} L${X(c.best.at(-1)![0])},${B} L${X(c.best[0][0])},${B} Z" fill="url(#pg-fill)"/>`
  const best = `<path d="${curve}" fill="none" class="pg-best-line"/>`
  const last = c.points.at(-1)!
  const dots = c.points
    .map((p) => `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="${p.pb ? 4 : 3}" class="${p.pb ? 'pg-dot-pb' : 'pg-dot-run'}"/>`)
    .join('')
  const ring = `<circle cx="${X(last.x)}" cy="${Y(last.y)}" r="7" class="pg-dot-last"/>`
  const hits = c.points
    .map(
      (p) =>
        `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="9" class="pg-hit" data-score="${esc(fmt(p.score))}" data-ts="${p.ts}" data-pb="${p.pb ? 1 : ''}"/>`
    )
    .join('')
  return `<svg class="pg-graph" viewBox="0 0 ${GRAPH_W} ${GRAPH_H}" role="img" aria-label="Score per run, with your best and the rank lines">
    <defs><linearGradient id="pg-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" class="pg-fill-top"/><stop offset="1" class="pg-fill-bottom"/></linearGradient></defs>
    ${grid}${bands}${area}${dots}${best}${ring}${labels}${dates}${hits}</svg>`
}

async function renderScenarioGraph(el: HTMLElement): Promise<void> {
  if (!progressDetail) return
  const { name, days } = progressDetail
  const res = await window.kova.progressScenario(name, days)
  if (!res.ok) {
    progressDetail = null
    return renderProgress()
  }
  const { row, chart } = res
  const stat = (v: string | number, label: string) =>
    `<span class="pg-stat"><span class="num">${v}</span><span class="setting-desc">${label}</span></span>`
  const odds =
    row.next && row.odds != null
      ? row.odds > 0 && row.odds < 0.005
        ? '<1%'
        : `${Math.round(row.odds * 100)}%`
      : '-'
  const seg = `<div class="seg" role="radiogroup" aria-label="Range">${RANGES.map(
    ([d, label]) =>
      `<button role="radio" class="pg-range${d === days ? ' on' : ''}" aria-checked="${d === days}" data-d="${d ?? ''}">${label}</button>`
  ).join('')}</div>`
  el.innerHTML = `
    <div class="page-head">
      <button class="pg-back" aria-label="Back to Rank progress"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>
      <div class="page-title"><h1>${esc(name)}</h1><p class="lead">Every run, with your best and the rank lines.</p></div>
      <div class="page-actions"><button class="primary pg-play" data-n="${esc(name)}">Play</button></div>
    </div>
    <div class="pg-stats">
      ${stat(esc(fmt(row.best)), 'best')}
      ${stat(row.typical == null ? '-' : esc(fmt(row.typical)), 'typical, last 20')}
      ${stat(row.runs, 'runs on this PC')}
      ${stat(odds, row.next ? `odds of ${esc(row.next.name)}` : 'top rank')}
    </div>
    <section class="pg-graph-card">
      <div class="pg-graph-top">
        <div class="pg-graph-key"><span><span class="pg-key-dot"></span>A run</span><span><span class="pg-key-dot pg-key-pb"></span>New best</span><span><span class="pg-key-line"></span>Your best</span></div>
        ${seg}
      </div>
      ${
        chart.points.length
          ? `${graphSvg(chart)}
             <div class="pg-tip hidden"></div>`
          : `<p class="pg-note pg-graph-empty">No runs ${days ? `in the last ${days} days` : 'yet'} on this PC.</p>`
      }
    </section>`
}

export async function renderProgress(): Promise<void> {
  const el = $('#progress-view')
  if (progressDetail) return renderScenarioGraph(el)
  const res = await window.kova.progressGet(progressOpts)
  const head = (lead: string, actions = '') => `
    <div class="page-head">
      <div class="page-title"><h1>Rank progress</h1><p class="lead">${lead}</p></div>
      <div class="page-actions">${actions}</div>
    </div>`
  if (!res.ok) {
    el.innerHTML =
      res.reason === 'signed-out'
        ? `${head('Your benchmark ranks, with the points to each next one.')}
           ${emptyState('idle', 'Sign in with kova', 'To see your benchmark ranks.', '<button class="solid pg-signin">Sign in</button>')}`
        : `${head('Your benchmark ranks, with the points to each next one.')}
           ${emptyState('uhoh', "Couldn't reach kova", 'Check your connection, then try again.', '<button class="pg-retry">Try again</button>')}`
    return
  }
  const { bench, rows, session, loaded, playing } = res
  const short = (n: string) => shortScenario(n, bench.difficulty)
  const diffSeg =
    bench.difficulties.length > 1
      ? `<div class="seg" role="radiogroup" aria-label="Difficulty">${bench.difficulties
          .map(
            (d) =>
              `<button role="radio" class="pg-diff${d === bench.difficulty ? ' on' : ''}" aria-checked="${d === bench.difficulty}" data-d="${esc(d)}">${esc(d)}</button>`
          )
          .join('')}</div>`
      : ''
  const sourceMenu = `
    <div class="pg-menu-wrap">
      <button class="pg-source" aria-haspopup="listbox">${esc(bench.label)}</button>
      <div class="pg-menu hidden" role="listbox">${bench.sources
        .map((s) => `<button role="option" class="pg-source-opt" data-s="${esc(s.id)}">${esc(s.label)}</button>`)
        .join('')}</div>
    </div>`

  const sessionStrip = playing
    ? `<section class="pg-strip">
        <span class="pg-strip-text"><span class="setting-label">Rank-up session</span>
        <span class="setting-desc">Playing ${playing.idx + 1} of ${playing.names.length}: ${esc(short(playing.names[playing.idx] || ''))}. Moves on after ${RUNS_EACH} runs.</span></span>
        <button class="pg-stop">Stop</button></section>`
    : session.length
      ? `<section class="pg-strip">
          <span class="pg-strip-text"><span class="setting-label">Rank-up session</span>
          <span class="setting-desc">${esc(session.map(short).join(', '))} · your best odds · about ${session.length * RUNS_EACH} min</span></span>
          <button class="primary pg-session">Play session</button></section>`
      : ''

  const now = loaded ? rows.find((r) => r.name.toLowerCase() === loaded.toLowerCase()) : undefined
  const nowCard = now
    ? (() => {
        const o = oddsText(now)
        return `<section class="pg-now">
          <div class="pg-now-top">
            <span class="pg-now-name"><span class="setting-desc">Loaded now</span><button class="pg-now-title pg-open" data-n="${esc(now.name)}">${esc(now.name)}</button></span>
            <span class="pg-now-odds">${o.text ? `<span class="${o.good ? 'ok-text' : ''}">${esc(o.text)}</span>` : ''}
              <span class="setting-desc">${now.typical != null ? `typical <span class="num">${fmt(now.typical)}</span>, ` : ''}best <span class="num">${fmt(now.best)}</span>${now.next ? `, ${esc(now.next.name)} at <span class="num">${fmt(now.next.score)}</span>` : ''}</span></span>
          </div>
          <div class="pg-bar pg-bar-lg"><span style="width:${Math.round(now.pct * 100)}%"></span></div>
        </section>`
      })()
    : ''

  const list = rows
    .map((r) => {
      const o = oddsText(r)
      return `<div class="pg-row">
        <span class="pg-name"><button class="pg-title pg-open" data-n="${esc(r.name)}">${esc(short(r.name))}</button>${o.text ? `<span class="pg-odds${o.good ? ' ok-text' : ''}">${esc(o.text)}</span>` : ''}</span>
        <span class="pg-rank">${r.best == null ? '<span class="setting-desc">Not played yet</span>' : `${rankMark(r.rank, 18)}${esc(r.rank?.name || 'Unranked')}`}</span>
        <span class="num pg-best">${r.best == null ? '' : fmt(r.best)}</span>
        <span class="pg-bar"><span style="width:${Math.max(4, Math.round(r.pct * 100))}%"></span></span>
        <span class="pg-left">${r.next && r.best == null ? `${esc(r.next.name)} at <span class="num">${fmt(r.next.score)}</span>` : r.next ? `<span class="num">${fmt(r.toNext)}</span> to ${esc(r.next.name)}` : r.best == null ? '' : bench.difficulty ? `Top of ${esc(bench.difficulty)}` : 'Top rank reached'}</span>
        <button class="pg-play" data-n="${esc(r.name)}" aria-label="Play ${esc(r.name)}">Play</button>
      </div>`
    })
    .join('')

  el.innerHTML = `
    ${head('Updates after every run.', `${diffSeg}${sourceMenu}`)}
    ${bench.connected ? '' : "<p class=\"pg-note\">Connect KovaaK's on your kova profile for verified bests. Until then this shows your runs on this PC.</p>"}
    ${sessionStrip}${nowCard}
    ${rows.some((r) => r.odds != null) ? '' : '<p class="pg-note pg-note-list">Rank-up odds and the rank-up session appear after 5 runs of a scenario on this PC.</p>'}
    <div class="pg-list">${list}</div>`
}

let rankupTimer: ReturnType<typeof setTimeout> | undefined

const koviPopup = (c: string): string =>
  `<svg viewBox="0 0 120 200" width="52" height="86" aria-hidden="true" overflow="visible"><ellipse cx="60" cy="190" rx="30" ry="5" fill="#000" opacity="0.5"/><rect x="30" y="16" width="60" height="152" rx="30" fill="#0d0d0f" stroke="${c}" stroke-width="3"/><ellipse cx="69" cy="38" rx="13" ry="6" fill="#2c2c33" transform="rotate(-24 69 38)"/><path d="M44 74q5-9 10 0M66 74q5-9 10 0" fill="none" stroke="${c}" stroke-width="4" stroke-linecap="round"/>${
    c === '#ff9a9a'
      ? '<path d="M104 24v12M98 30h12M16 46v8M12 50h8" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/>'
      : `<path d="M104 18v14M97 25h14M14 40v10M9 45h10M108 64v8M104 68h8" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round"/>`
  }</svg>`

const safeColor = (c: string | null | undefined): string => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c! : '#ff9a9a')

function showPopup({
  title,
  line,
  color = null,
  meta = false,
}: {
  title: string
  line: string
  color?: string | null
  meta?: boolean
}): void {
  const box = $('#rankup')
  box.querySelector('.rankup-kovi')!.innerHTML = koviPopup(color ? safeColor(color) : '#ff9a9a')
  const dot = box.querySelector<HTMLElement>('.rankup-dot')!
  dot.classList.toggle('hidden', !color)
  if (color) dot.style.background = safeColor(color)
  box.querySelector('.rankup-name')!.textContent = title
  box.querySelector('.rankup-line')!.textContent = line
  box.querySelector('.rankup-meta')!.classList.toggle('hidden', !meta)
  box.classList.remove('hidden')
  clearTimeout(rankupTimer)
  rankupTimer = setTimeout(() => box.classList.add('hidden'), 9000)
}

export function initProgress(): void {
  $('#progress-view').addEventListener('click', async (e) => {
    const b = (e.target as Element | null)?.closest('button') as HTMLButtonElement | null
    if (!b) return
    if (b.classList.contains('pg-play') && b.dataset.n) return window.kova.progressPlay(b.dataset.n)
    if (b.classList.contains('pg-open') && b.dataset.n) progressDetail = { name: b.dataset.n, days: 90 }
    else if (b.classList.contains('pg-back')) progressDetail = null
    else if (b.classList.contains('pg-range') && progressDetail)
      progressDetail.days = b.dataset.d ? Number(b.dataset.d) : null
    else if (b.classList.contains('pg-source')) return b.nextElementSibling?.classList.toggle('hidden')
    else if (b.classList.contains('pg-source-opt')) progressOpts = { source: b.dataset.s }
    else if (b.classList.contains('pg-diff')) progressOpts = { ...progressOpts, difficulty: b.dataset.d }
    else if (b.classList.contains('pg-session')) {
      const res = await window.kova.progressGet(progressOpts)
      if (res.ok) await window.kova.progressStartSession(res.session)
    } else if (b.classList.contains('pg-stop')) await window.kova.progressStopSession()
    else if (b.classList.contains('pg-signin')) {
      const res = await window.kova.kovaSignIn()
      if (!res.ok) toast(esc(res.error), 'err')
      renderKova()
      return
    }
    renderProgress()
  })

  window.kova.onProgressChanged((info) => {
    if (info?.sessionDone) toast('Rank-up session done.', 'ok')
    if (appCtx.view === 'progress') renderProgress()
  })

  window.kova.onRankUp((info) =>
    showPopup({
      title: `${info.rank} on ${shortScenario(info.scenario)}`,
      line: `${fmt(info.score)}, ${fmt(info.over)} over the line`,
      color: info.color || '#ff9a9a',
      meta: true,
    })
  )
  window.kova.onPb((info) =>
    showPopup({
      title: `New PB on ${shortScenario(info.scenario)}`,
      line:
        info.gain == null
          ? `${fmt(info.score)}, your best on KovaaK's`
          : `${fmt(info.score)}, +${fmt(info.gain)} over your best`,
    })
  )

  $('#progress-view').addEventListener('mouseover', (e) => {
    const hit = (e.target as Element | null)?.closest?.('.pg-hit') as SVGElement | null
    const tip = $('#progress-view .pg-tip') as HTMLElement | null
    if (!tip) return
    if (!hit) return tip.classList.add('hidden')
    const card = tip.parentElement!.getBoundingClientRect()
    const r = hit.getBoundingClientRect()
    tip.innerHTML = `<span><span class="num">${hit.dataset.score}</span>${hit.dataset.pb ? ' <span class="pg-tip-pb">new best</span>' : ''}</span><span class="setting-desc">${esc(dayLabel(keyOf(new Date(Number(hit.dataset.ts)))))}, ${esc(clock(Number(hit.dataset.ts)))}</span>`
    tip.classList.remove('hidden')
    const half = tip.offsetWidth / 2
    const rawLeft = r.left + r.width / 2 - card.left
    const clampedLeft = Math.max(half + 8, Math.min(rawLeft, card.width - half - 8))
    tip.style.left = `${clampedLeft}px`
    tip.style.top = `${r.top - card.top}px`
  })
  window.addEventListener('resize', () => {
    $('#progress-view .pg-tip')?.classList.add('hidden')
    $('#progress-view .pg-menu')?.classList.add('hidden')
  })
}

import fs from 'node:fs'
import path from 'node:path'
import type { BenchmarkScenario, ProgressRow, ScenarioChart, Threshold } from '../shared/types'
import k from './kovaaks'

export interface StatsRun {
  scenario: string
  ts: number
  score: number
  hits: number | null
  misses: number | null
  durationMs: number | null
}

export const RECENT = 20
const runCache = new Map<string, StatsRun | null>()

function csvNum(text: string, key: string): number | null {
  const m = text.match(new RegExp(`^${key}:,\\s*([-\\d.]+)`, 'm'))
  return m && Number.isFinite(Number(m[1])) ? Number(m[1]) : null
}

export function runDurationMs(text: string, endTs: number): number | null {
  const m = text.match(/^Challenge Start:,\s*(\d{1,2}):(\d{2}):(\d{2}(?:\.\d+)?)/m)
  if (!m) return null
  const start = new Date(endTs)
  start.setHours(+m[1], +m[2], 0, 0)
  let startTs = start.getTime() + Number(m[3]) * 1000
  if (startTs > endTs) {
    start.setDate(start.getDate() - 1)
    startTs = start.getTime() + Number(m[3]) * 1000
  }
  const ms = endTs - startTs
  return ms > 0 && ms <= 2 * 3600 * 1000 ? ms : null
}

function activeMs(ms: number | null, pauseS: number | null): number | null {
  if (ms == null || !(pauseS != null && pauseS > 0)) return ms
  return Math.max(0, ms - pauseS * 1000)
}

function runFromText(meta: { scenario: string; ts: number }, text: string): StatsRun | undefined {
  const score = csvNum(text, 'Score')
  if (score == null) return undefined
  return {
    scenario: meta.scenario,
    ts: meta.ts,
    score,
    hits: csvNum(text, 'Hit Count'),
    misses: csvNum(text, 'Miss Count'),
    durationMs: activeMs(runDurationMs(text, meta.ts), csvNum(text, 'Pause Duration')),
  }
}

function decodeStats(buf: Buffer): string {
  return buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le', 2) : buf.toString('utf8')
}

export function parseRun(dir: string, file: string): StatsRun | null {
  if (runCache.has(file)) return runCache.get(file) ?? null
  const meta = k.statsFileScenario(file)
  if (!meta) {
    runCache.set(file, null)
    return null
  }
  let text: string
  try {
    text = decodeStats(fs.readFileSync(path.join(dir, file)))
  } catch {
    return null
  }
  const run = runFromText(meta, text)
  if (run === undefined) return null
  runCache.set(file, run)
  return run
}

export async function allRuns(install: string): Promise<StatsRun[]> {
  const dir = path.join(install, 'stats')
  let files: string[]
  try {
    files = await fs.promises.readdir(dir)
  } catch {
    return []
  }
  const out: StatsRun[] = []
  for (const f of files) {
    let run: StatsRun | null | undefined = runCache.get(f)
    if (!runCache.has(f)) {
      const meta = k.statsFileScenario(f)
      if (!meta) {
        run = null
        runCache.set(f, null)
      } else {
        const text = await fs.promises.readFile(path.join(dir, f)).then(decodeStats, () => null)
        run = text == null ? null : runFromText(meta, text)
        if (text != null && run !== undefined) runCache.set(f, run)
      }
    }
    if (run) out.push(run)
  }
  return out.sort((a, b) => a.ts - b.ts)
}

export function localRuns(install: string, names: Iterable<string>): Map<string, StatsRun[]> {
  const want = new Set([...names].map((n) => n.toLowerCase()))
  const out = new Map<string, StatsRun[]>()
  const dir = path.join(install, 'stats')
  let files: string[]
  try {
    files = fs.readdirSync(dir)
  } catch {
    return out
  }
  for (const f of files) {
    const meta = k.statsFileScenario(f)
    if (!meta || !want.has(meta.scenario.toLowerCase())) continue
    const run = parseRun(dir, f)
    if (!run) continue
    const key = run.scenario.toLowerCase()
    if (!out.has(key)) out.set(key, [])
    out.get(key)!.push(run)
  }
  for (const runs of out.values()) runs.sort((a, b) => a.ts - b.ts)
  return out
}

export function normCdf(z: number): number {
  const t = 1 / (1 + (0.3275911 * Math.abs(z)) / Math.SQRT2)
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp((-z * z) / 2)
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2
}

export function rankUpOdds(scores: number[], threshold: number): number | null {
  const recent = scores.slice(-RECENT)
  if (recent.length < 5) return null
  const mean = recent.reduce((a, b) => a + b, 0) / recent.length
  const sd = Math.sqrt(recent.reduce((a, b) => a + (b - mean) ** 2, 0) / (recent.length - 1))
  if (sd < 1e-9) return mean >= threshold ? 1 : 0
  return 1 - normCdf((threshold - mean) / sd)
}

function median(xs: number[]): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

export function tierIndex(thresholds: Threshold[], score: number | null): number {
  let idx = -1
  if (score == null) return idx
  for (let i = 0; i < thresholds.length; i++) if (score >= thresholds[i].score) idx = i
  return idx
}

export function buildProgress(scenarios: BenchmarkScenario[], runs: Map<string, { score: number }[]>): ProgressRow[] {
  return scenarios.map((s) => {
    const mine = (runs.get(s.name.toLowerCase()) || []).map((r) => r.score)
    const localBest = mine.length ? Math.max(...mine) : null
    const best = [s.best, localBest].filter((v): v is number => v != null).reduce((a, b) => Math.max(a, b), -Infinity)
    const bestOrNull = Number.isFinite(best) ? best : null
    const idx = tierIndex(s.thresholds, bestOrNull)
    const rank = idx >= 0 ? s.thresholds[idx] : null
    const next = s.thresholds[idx + 1] || null
    const floor = rank ? rank.score : 0
    return {
      name: s.name,
      thresholds: s.thresholds,
      best: bestOrNull,
      runs: mine.length,
      typical: median(mine.slice(-RECENT)),
      rank: rank ? { name: rank.rank, color: rank.color || null } : null,
      next: next ? { name: next.rank, score: next.score, color: next.color || null } : null,
      toNext:
        next && bestOrNull != null
          ? Math.max(0, Math.round((next.score - bestOrNull) * 10) / 10)
          : next
            ? next.score
            : null,
      pct: next ? Math.min(1, Math.max(0, ((bestOrNull ?? 0) - floor) / (next.score - floor || 1))) : 1,
      odds: next ? rankUpOdds(mine, next.score) : null,
    }
  })
}

const SESSION_SIZE = 4
const MIN_ODDS = 1 / 50

export function pickSession(
  rows: Pick<ProgressRow, 'name' | 'next' | 'odds'>[],
  size = SESSION_SIZE
): string[] {
  return rows
    .filter((r) => r.next && r.odds != null && r.odds >= MIN_ODDS)
    .sort((a, b) => b.odds! - a.odds!)
    .slice(0, size)
    .map((r) => r.name)
}

export function rankUpFrom(thresholds: Threshold[], prevBest: number | null, score: number): Threshold | null {
  const before = tierIndex(thresholds, prevBest)
  const after = tierIndex(thresholds, score)
  return after > before ? thresholds[after] : null
}

const DAY_MS = 24 * 60 * 60 * 1000

export function scenarioChart(
  runs: { ts: number; score: number }[],
  thresholds: Threshold[],
  days: number | null,
  now = Date.now()
): ScenarioChart {
  const from = days ? now - days * DAY_MS : (runs[0]?.ts ?? now)
  let best = -Infinity
  for (const r of runs) if (r.ts < from) best = Math.max(best, r.score)
  const inRange = runs.filter((r) => r.ts >= from && r.ts <= now)
  if (!inRange.length) return { points: [], best: [], lines: [], from, to: now }

  const scores = inRange.map((r) => r.score)
  const tier = tierIndex(thresholds, Math.max(...scores, best))
  const near = thresholds.slice(Math.max(0, tier), tier + 2)
  const bestIn = Number.isFinite(best) ? [best] : []
  let lo = Math.min(...scores, ...near.map((t) => t.score))
  let hi = Math.max(...scores, ...bestIn, ...near.map((t) => t.score))
  const pad = (hi - lo) * 0.08 || 1
  lo -= pad
  hi += pad
  const x = (ts: number) => (ts - from) / Math.max(1, now - from)
  const y = (s: number) => (s - lo) / (hi - lo)

  const points: ScenarioChart['points'] = []
  const line: [number, number][] = Number.isFinite(best) && best >= lo ? [[0, y(best)]] : []
  for (const r of inRange) {
    const pb = r.score > best
    points.push({ x: x(r.ts), y: y(r.score), pb, score: r.score, ts: r.ts })
    if (!pb) continue
    best = r.score
    line.push([x(r.ts), y(best)])
  }
  line.push([1, y(best)])
  return {
    points,
    best: line,
    lines: near.map((t) => ({ name: t.rank, color: t.color || null, score: t.score, y: y(t.score) })),
    lo,
    hi,
    from,
    to: now,
  }
}

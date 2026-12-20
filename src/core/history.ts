import type { HistoryDay, HistoryPb, HistoryYear, Threshold } from '../shared/types'
import type { StatsRun } from './progress'

export const SESSION_GAP_MS = 30 * 60 * 1000

const pad = (n: number): string => String(n).padStart(2, '0')

export function dayKey(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

interface DayRun extends StatsRun {
  pb: boolean
  gain: number | null
  rankUp: Threshold | null
}

interface DayBucket {
  key: string
  runs: DayRun[]
  sessions: number
}

export function buildHistory(runs: StatsRun[], thresholds: Map<string, Threshold[]> = new Map()): HistoryDay[] {
  const best = new Map<string, number>()
  const days = new Map<string, DayBucket>()
  let lastEnd: number | null = null

  for (const run of [...runs].sort((a, b) => a.ts - b.ts)) {
    const key = run.scenario.toLowerCase()
    const prev = best.has(key) ? best.get(key)! : null
    const pb = prev != null && run.score > prev
    let rankUp: Threshold | null = null
    const th = thresholds.get(key)
    if (th && prev != null && run.score > prev) {
      const tier = (s: number | null) => (s == null ? -1 : th.reduce((i, t, n) => (s >= t.score ? n : i), -1))
      const after = tier(run.score)
      if (after > tier(prev)) rankUp = th[after]
    }
    if (prev == null || run.score > prev) best.set(key, run.score)

    const k = dayKey(run.ts)
    if (!days.has(k)) days.set(k, { key: k, runs: [], sessions: 0 })
    const day = days.get(k)!
    const start = run.ts - (run.durationMs ?? 0)
    if (!day.runs.length || lastEnd == null || start - lastEnd > SESSION_GAP_MS) day.sessions += 1
    lastEnd = run.ts
    day.runs.push({ ...run, pb, gain: pb ? run.score - prev! : null, rankUp })
  }
  return [...days.values()].map(summarizeDay).sort((a, b) => (a.key < b.key ? 1 : -1))
}

function summarizeDay(day: DayBucket): HistoryDay {
  const byScenario = new Map<string, { scenario: string; runs: number; best: number; hits: number; shots: number }>()
  for (const r of day.runs) {
    const key = r.scenario.toLowerCase()
    if (!byScenario.has(key)) byScenario.set(key, { scenario: r.scenario, runs: 0, best: -Infinity, hits: 0, shots: 0 })
    const s = byScenario.get(key)!
    s.runs += 1
    s.best = Math.max(s.best, r.score)
    if (r.hits != null && r.misses != null) {
      s.hits += r.hits
      s.shots += r.hits + r.misses
    }
  }

  const pbs = new Map<string, HistoryPb>()
  for (const r of day.runs) {
    if (!r.pb) continue
    const key = r.scenario.toLowerCase()
    const first = day.runs.find((x) => x.scenario.toLowerCase() === key && x.pb)!
    const top = pbs.get(key)
    if (!top || r.score > top.score)
      pbs.set(key, {
        scenario: r.scenario,
        score: r.score,
        gain: r.score - (first.score - (first.gain ?? 0)),
        rankUp: r.rankUp || top?.rankUp || null,
      })
    else if (r.rankUp && !top.rankUp) top.rankUp = r.rankUp
  }

  const playMs = day.runs.reduce((a, r) => a + (r.durationMs ?? 0), 0)
  return {
    key: day.key,
    runs: day.runs.length,
    sessions: day.sessions,
    pbCount: day.runs.filter((r) => r.pb).length,
    rankUps: day.runs
      .filter((r): r is DayRun & { rankUp: Threshold } => !!r.rankUp)
      .map((r) => ({ scenario: r.scenario, rank: r.rankUp.rank, color: r.rankUp.color || null })),
    playMs,
    first: day.runs[0].ts - (day.runs[0].durationMs ?? 0),
    last: day.runs[day.runs.length - 1].ts,
    pbs: [...pbs.values()].sort((a, b) => b.gain - a.gain),
    played: [...byScenario.values()]
      .sort((a, b) => b.runs - a.runs)
      .map((s) => ({ scenario: s.scenario, runs: s.runs, best: s.best, acc: s.shots ? s.hits / s.shots : null })),
  }
}

export function yearsOf(days: HistoryDay[]): HistoryYear[] {
  const years = new Map<number, HistoryYear>()
  for (const d of days) {
    const y = Number(d.key.slice(0, 4))
    if (!years.has(y)) years.set(y, { year: y, runs: 0, days: 0, pbs: 0, perDay: {} })
    const t = years.get(y)!
    t.runs += d.runs
    t.days += 1
    t.pbs += d.pbCount
    t.perDay[d.key] = d.runs
  }
  return [...years.values()].sort((a, b) => a.year - b.year)
}

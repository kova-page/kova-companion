import fs from 'node:fs'
import type { SnipeEntry } from '../shared/types'
import k from './kovaaks'

const noExt = (s: unknown): string => String(s || '').replace(/\.[^.]+$/, '')
const blank = (v: unknown): boolean => v == null || v === ''

export function themeLabel(name: unknown): string {
  const s = String(name || '').trim()
  const sep = `${k.PROXY_THEME} - `
  return s.startsWith(sep) ? s.slice(sep.length) : s
}

export function scanKey(section: Record<string, unknown> | null | undefined, re: RegExp): unknown {
  for (const [key, value] of Object.entries(section || {})) {
    const short = key.split('::').pop() || ''
    if (re.test(short)) return value
  }
  return null
}

export function scanWeaponIni(install: string, re: RegExp): string | null {
  try {
    const text = fs.readFileSync(k.paths(install).weapon, 'utf8')
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^([^=[\s]+)=(.*)$/)
      if (m && re.test(m[1])) return m[2].trim() || null
    }
  } catch {}
  return null
}

const num = (v: unknown): number | null => (blank(v) || !Number.isFinite(Number(v)) ? null : Number(v))

export interface SetupPayload {
  dpi: number | null
  sens: number | null
  sensScale: string | null
  fov: number | null
  fovScale: string | null
  theme: string | null
  crosshair: string | null
  crosshairScale: number | null
  hitSound: string | null
  soundCooldown: number | null
}

export function setupPayload(install: string, queuedProxyName?: string): SetupPayload {
  const weapon = k.readWeapon(install)
  const primary = k.readPrimary(install)
  const raw = (k.readPrimaryObject(install) || {}) as Record<string, Record<string, unknown> | undefined>
  const s = primary.stringSettings || {}
  const theme = themeLabel(
    k.proxyThemeSelected(install) ? queuedProxyName || k.readProxyName(install) : s.CurrentThemeName
  )
  const fovScale = scanKey(raw.stringSettings, /^FOVScaleString$/i)
  return {
    dpi: num(primary.integerSettings?.DPI),
    sens: num(primary.floatSettings?.XSens),
    sensScale: s.SensScaleString || null,
    fov: num(scanKey(raw.floatSettings, /^FOV$/i)),
    fovScale: typeof fovScale === 'string' && fovScale ? fovScale : null,
    theme: theme || null,
    crosshair: weapon.CrosshairFile ? noExt(weapon.CrosshairFile) : null,
    crosshairScale: num(weapon.CrosshairScale),
    hitSound: blank(weapon.BodyHitSound) ? null : noExt(weapon.BodyHitSound),
    soundCooldown: num(scanWeaponIni(install, /^HitSoundCooldown$/i)),
  }
}

export interface IncomingSnipe {
  id: string
  name: string
  username: string
  scenario: string
  score: number
  yours?: number | null
  prev?: number | null
  setAt?: string | null
}

export function pickSnipes(
  pbs: IncomingSnipe[],
  localRuns: Map<string, { score: number }[]>
): (IncomingSnipe & { mine: number })[] {
  return pbs.flatMap((p) => {
    const scores = (localRuns.get(p.scenario.toLowerCase()) || []).map((r) => r.score)
    if (p.yours != null) scores.push(p.yours)
    if (!scores.length) return []
    const mine = Math.max(...scores)
    return p.score > mine && !(p.prev != null && p.prev > mine) ? [{ ...p, mine }] : []
  })
}

export function mergeSnipeLog(log: SnipeEntry[], snipes: SnipeEntry[], max = 200): SnipeEntry[] {
  const ids = new Set(snipes.map((p) => p.id))
  const fresh: SnipeEntry[] = snipes
    .map(({ id, name, username, scenario, score, mine, setAt }) => ({ id, name, username, scenario, score, mine, setAt }))
    .reverse()
  return [...fresh, ...log.filter((p) => !ids.has(p.id))].slice(0, max)
}

export function markSnipedBack(log: SnipeEntry[], localRuns: Map<string, { score: number }[]>): SnipeEntry[] {
  return log.map((p) => {
    const runs = localRuns.get(String(p.scenario).toLowerCase()) || []
    const best = runs.length ? Math.max(...runs.map((r) => r.score)) : null
    return best != null && best > p.score ? { ...p, back: best } : p
  })
}

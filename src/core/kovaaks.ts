import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import type {
  ActiveSnapshot,
  HealthCheck,
  HealthReport,
  HealthStatus,
  InstallOptions,
  PrimarySettings,
  Resolution,
  WeaponSettings,
} from '../shared/types'
import { writeFileAtomic } from './fsatomic'

const WEAPON_KEYS = [
  'CrosshairFile',
  'CrosshairColor',
  'CrosshairScale',
  'BodyHitSound',
  'HeadHitSound',
  'ShootSound',
  'EnableMissSound',
  'MissSound',
  'MissPitchShiftPerDeg',
  'OverrideSens',
  'HorizontalSens',
  'VerticalSens',
  'SensScale',
  'OverrideSensScaleString',
  'ZoomSensMultiplier',
] as const

const WEAPON_RE = new Map<string, RegExp>(WEAPON_KEYS.map((k) => [k, new RegExp(`^${k}=(.*)$`, 'm')]))

type PrimarySectionKey =
  | 'stringSettings'
  | 'floatSettings'
  | 'integerSettings'
  | 'booleanSettings'
  | 'vectorSettings'
  | 'colorSettings'

const PRIMARY_MANAGED: Record<PrimarySectionKey, readonly string[]> = {
  stringSettings: [
    'WallMaterial',
    'FloorMaterial',
    'CeilingMaterial',
    'RampMaterial',
    'CurrentThemeName',
    'KillConfirmedSound',
    'SpawnSound',
    'MBSGoodSound',
    'MBSOkaySound',
    'MBSBadSound',
    'MBSChangeNowSound',
    'SensScaleString',
  ],
  floatSettings: [
    'WallRoughness', 'WallMetallic', 'WallFullBright', 'WallTextureScale',
    'FloorRoughness', 'FloorMetallic', 'FloorFullBright', 'FloorTextureScale',
    'CeilingRoughness', 'CeilingMetallic', 'CeilingFullBright', 'CeilingTextureScale',
    'RampRoughness', 'RampMetallic', 'RampFullBright', 'RampTextureScale',
    'EnemyRoughness', 'EnemyMetalic', 'EnemyFullBright',
    'EnemyGlowUpHead', 'EnemyGlowUpBody',
    'EnemyGlowUpHeadOnHit', 'EnemyGlowUpBodyOnHit',
    'EnemyGlowUpHeadOnLookAt', 'EnemyGlowUpBodyOnLookAt',
    'TeamGlowUpHead', 'TeamGlowUpBody',
    'HitPitch', 'HitVolume', 'CritPitch', 'CritVolume', 'EnemyPitch', 'EnemyVolume',
    'XSens', 'YSens',
  ],
  integerSettings: ['SkyPreset', 'CloudCover', 'WallMat', 'FloorMat', 'DPI', 'SensitivityScaleTargetEnum'],
  booleanSettings: [
    'OverrideEnemyHeadColor',
    'OverrideEnemyBodyColor',
    'ChangeEnemyColorOnHit',
    'ChangeEnemyColorOnLookAt',
    'SolidSkyColor',
    'ShowSunInSkybox',
    'SolidTextureSkyColor',
    'EnemyAttacksColoredByBody',
  ],
  vectorSettings: [
    'WallColor', 'FloorColor', 'CeilingColor', 'RampColor',
    'EnemyHeadColor', 'EnemyHeadColorOnHit', 'EnemyHeadColorOnLookAt',
    'EnemyBodyColor', 'EnemyBodyColorOnHit', 'EnemyBodyColorOnLookAt',
  ],
  colorSettings: ['SkyColor'],
}

const SECTION_PREFIX: Record<PrimarySectionKey, string> = {
  stringSettings: 'EStringSettingId',
  floatSettings: 'EFloatSettingId',
  integerSettings: 'EIntegerSettingId',
  booleanSettings: 'EBooleanSettingId',
  vectorSettings: 'EVectorSettingId',
  colorSettings: 'EColorSettingId',
}

const PRIMARY_SECTIONS = Object.keys(PRIMARY_MANAGED) as PrimarySectionKey[]

function steamRoot(): string | null {
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\SOFTWARE\\Valve\\Steam', '/v', 'SteamPath'], {
      encoding: 'utf8',
      windowsHide: true,
    })
    const m = out.match(/SteamPath\s+REG_SZ\s+(.+)/)
    if (m) return m[1].trim().replace(/\//g, '\\')
  } catch {}
  return null
}

function libraryPaths(): string[] {
  const roots = new Set<string>()
  const guesses = [
    steamRoot(),
    'C:\\Program Files (x86)\\Steam',
    'C:\\Program Files\\Steam',
    'D:\\Steam',
    'D:\\SteamLibrary',
  ].filter((g): g is string => Boolean(g))
  for (const g of guesses) {
    if (fs.existsSync(g)) roots.add(g)
    const vdf = path.join(g, 'steamapps', 'libraryfolders.vdf')
    if (fs.existsSync(vdf)) {
      const txt = fs.readFileSync(vdf, 'utf8')
      for (const m of txt.matchAll(/"path"\s+"([^"]+)"/g)) roots.add(m[1].replace(/\\\\/g, '\\'))
    }
  }
  return [...roots]
}

function findInstall(): string | null {
  for (const root of libraryPaths()) {
    const p = path.join(root, 'steamapps', 'common', 'FPSAimTrainer', 'FPSAimTrainer')
    if (fs.existsSync(path.join(p, 'Saved', 'SaveGames'))) return p
  }
  return null
}

export interface InstallPaths {
  saveGames: string
  weapon: string
  primary: string
  themes: string
  proxy: string
  crosshairs: string
  sounds: string
  ui: string
}

const PROXY_THEME = '!KovaPreset'
const PROXY_SEP = ' - '

function paths(install: string): InstallPaths {
  const sg = path.join(install, 'Saved', 'SaveGames')
  return {
    saveGames: sg,
    weapon: path.join(sg, 'weaponsettings.ini'),
    primary: path.join(sg, 'PrimaryUserSettings.json'),
    themes: path.join(sg, 'Themes'),
    proxy: path.join(sg, 'Themes', `${PROXY_THEME}.json`),
    crosshairs: path.join(install, 'crosshairs'),
    sounds: path.join(install, 'sounds'),
    ui: path.join(sg, 'UI.json'),
  }
}

function weaponGlobalEnd(raw: string): number {
  const m = raw.match(/^\[[^\]\r\n]+\]/m)
  return m?.index ?? raw.length
}

const BOM = '\uFEFF'
const splitBom = (raw: string): { bom: string; body: string } =>
  raw.startsWith(BOM) ? { bom: BOM, body: raw.slice(BOM.length) } : { bom: '', body: raw }

function readWeapon(install: string): WeaponSettings {
  const p = paths(install)
  const { body } = splitBom(fs.existsSync(p.weapon) ? fs.readFileSync(p.weapon, 'utf8') : '')
  const raw = body.slice(0, weaponGlobalEnd(body))
  const out: WeaponSettings = {}
  for (const key of WEAPON_KEYS) {
    const m = raw.match(WEAPON_RE.get(key)!)
    out[key] = m ? m[1].trim() : ''
  }
  return out
}

function readPrimaryObject(install: string): Record<string, Record<string, unknown>> | null {
  const p = paths(install)
  try {
    return JSON.parse(fs.readFileSync(p.primary, 'utf8').replace(/^\uFEFF/, '')) as Record<
      string,
      Record<string, unknown>
    >
  } catch {
    return null
  }
}

function readPrimary(install: string): PrimarySettings {
  const obj = readPrimaryObject(install)
  const out: PrimarySettings = {}
  for (const section of PRIMARY_SECTIONS) {
    const bucket: Record<string, unknown> = {}
    const src = obj?.[section] || {}
    for (const name of PRIMARY_MANAGED[section]) {
      const full = `${SECTION_PREFIX[section]}::${name}`
      if (full in src) bucket[name] = src[full]
    }
    ;(out as Record<string, unknown>)[section] = bucket
  }
  return out
}

function readFileOrNull(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function statsFileScenario(filename: string): { scenario: string; ts: number } | null {
  const m = String(filename || '').match(
    /^(.*) - .+ - (\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.(\d{2})(?: Stats)?\.csv$/
  )
  if (!m) return null
  const [, scenario, y, mo, d, h, mi, s] = m
  return { scenario, ts: new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime() }
}

function recentScenariosFromStats(install: string): string[] {
  try {
    const newest = new Map<string, number>()
    for (const f of fs.readdirSync(path.join(install, 'stats'))) {
      const p = statsFileScenario(f)
      if (p && (!newest.has(p.scenario) || p.ts > newest.get(p.scenario)!)) newest.set(p.scenario, p.ts)
    }
    return [...newest.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([scenario]) => scenario)
  } catch {
    return []
  }
}

function sessionSavPaths(install: string): string[] {
  const local = process.env.LOCALAPPDATA
  return [
    path.join(paths(install).saveGames, 'session.sav'),
    ...(local ? [path.join(local, 'FPSAimTrainer', 'Saved', 'SaveGames', 'session.sav')] : []),
  ]
}

function gvasFString(buf: Buffer, pos: number): { value: string; end: number } | null {
  if (pos + 4 > buf.length) return null
  const len = buf.readInt32LE(pos)
  pos += 4
  if (len > 0 && len <= 1024 && pos + len <= buf.length)
    return { value: buf.toString('utf8', pos, pos + len - 1), end: pos + len }
  if (len < 0 && -len <= 1024 && pos + -len * 2 <= buf.length)
    return { value: buf.toString('utf16le', pos, pos + (-len - 1) * 2), end: pos + -len * 2 }
  return null
}

function sessionScenarioFromBuffer(buf: Buffer): string | null {
  const key = Buffer.from('ScenarioName\0', 'latin1')
  const type = Buffer.from('StrProperty\0', 'latin1')
  const at = buf.indexOf(key)
  if (at < 4 || buf.readInt32LE(at - 4) !== key.length) return null
  let pos = at + key.length
  if (pos + 4 + type.length + 9 > buf.length) return null
  if (buf.readInt32LE(pos) !== type.length || !buf.subarray(pos + 4, pos + 4 + type.length).equals(type))
    return null
  pos += 4 + type.length + 8 + 1
  const str = gvasFString(buf, pos)
  const name = str?.value.trim()
  return name || null
}

function currentScenario(install: string): string | null {
  let newest: { file: string; mtime: number } | null = null
  for (const file of sessionSavPaths(install)) {
    try {
      const mtime = fs.statSync(file).mtimeMs
      if (!newest || mtime > newest.mtime) newest = { file, mtime }
    } catch {}
  }
  if (!newest) return null
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const name = sessionScenarioFromBuffer(fs.readFileSync(newest.file))
      if (name) return name
    } catch {}
  }
  return null
}

function readActive(install: string): ActiveSnapshot {
  const p = paths(install)
  return {
    weapon: readWeapon(install),
    primary: readPrimary(install),
    ui: readFileOrNull(p.ui),
  }
}

function applyUi(install: string, raw: string | null | undefined): boolean {
  if (raw == null) return false
  const p = paths(install)
  if (readFileOrNull(p.ui) === raw) return false
  writeFileAtomic(p.ui, raw)
  return true
}

const MAX_UI_RAW = 512 * 1024

const isText = (v: unknown): v is string => typeof v === 'string' && v.length <= 200 && !/[\r\n]/.test(v)
const isName = (v: unknown): v is string => isText(v) && !/[\\/:]|\.\./.test(v)
const NAMES_A_FILE = /File$|Sound$|^CurrentThemeName$|Material$/
const okString = (key: string, v: unknown): v is string => (NAMES_A_FILE.test(key) ? isName(v) : isText(v))
const finite = (v: unknown, max = 1e6): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max

const PRIMARY_TYPES: Record<PrimarySectionKey, ((v: unknown) => boolean) | null> = {
  stringSettings: null,
  floatSettings: (v) => finite(v),
  integerSettings: (v) => typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= 1e6,
  booleanSettings: (v) => typeof v === 'boolean',
  vectorSettings: (v) =>
    !!v && typeof v === 'object' && ['x', 'y', 'z'].every((c) => finite((v as Record<string, unknown>)[c], 100)),
  colorSettings: (v) =>
    !!v &&
    typeof v === 'object' &&
    ['r', 'g', 'b', 'a'].every((c) => {
      const n = (v as Record<string, unknown>)[c]
      return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255
    }),
}

function sanitizePreset(p: unknown): { weapon: WeaponSettings; primary: PrimarySettings } | null {
  if (!p || typeof p !== 'object') return null
  const raw = p as { weapon?: Record<string, unknown>; primary?: Record<string, Record<string, unknown>> }
  const weapon: WeaponSettings = {}
  for (const key of WEAPON_KEYS) {
    const val = raw.weapon?.[key]
    if (okString(key, val)) weapon[key] = val
  }
  const primary: PrimarySettings = {}
  for (const section of PRIMARY_SECTIONS) {
    const ok = PRIMARY_TYPES[section]
    for (const name of PRIMARY_MANAGED[section]) {
      const v = raw.primary?.[section]?.[name]
      if (v === undefined || !(ok ? ok(v) : okString(name, v)) || (name === 'DPI' && (v as number) <= 0)) continue
      const bucket = (primary[section] ||= {}) as Record<string, unknown>
      bucket[name] = v
    }
  }
  if (!Object.keys(weapon).length && !Object.keys(primary).length) return null
  return { weapon, primary }
}

function validUi(s: unknown): s is string {
  if (typeof s !== 'string' || s.length > MAX_UI_RAW) return false
  let ui: unknown
  try {
    ui = JSON.parse(s)
  } catch {
    return false
  }
  if (!ui || typeof ui !== 'object' || Array.isArray(ui)) return false
  const obj = ui as Record<string, unknown>
  const list = (v: unknown, ok: (e: Record<string, unknown>) => boolean) =>
    v === undefined ||
    (Array.isArray(v) &&
      v.every((e) => e && typeof e === 'object' && typeof (e as Record<string, unknown>).windowName === 'string' && ok(e as Record<string, unknown>)))
  return (
    list(obj.windowPositionSettings, (e) => {
      const pos = e.position as Record<string, unknown> | undefined
      return Number.isFinite(pos?.x) && Number.isFinite(pos?.y)
    }) &&
    list(obj.windowScaleSettings, (e) => typeof e.scale === 'number' && Number.isFinite(e.scale) && e.scale > 0)
  )
}

function listFiles(dir: string, exts: string[]): string[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => !f.startsWith('.') && exts.some((e) => f.toLowerCase().endsWith(e)))
    .sort((a, b) => a.localeCompare(b))
}

function listOptions(install: string): InstallOptions {
  const p = paths(install)
  const soundFileList = listFiles(p.sounds, ['.ogg', '.wav', '.mp3'])
  const soundFiles: Record<string, string> = {}
  for (const f of soundFileList) soundFiles[f.replace(/\.[^.]+$/, '')] = f
  return {
    crosshairs: listFiles(p.crosshairs, ['.png']),
    sounds: soundFileList.map((f) => f.replace(/\.[^.]+$/, '')),
    soundFiles,
    themes: listFiles(p.themes, ['.json'])
      .map((f) => {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(p.themes, f), 'utf8')) as { themeName?: string }
          return parsed.themeName || ''
        } catch {
          return f.replace(/\.json$/i, '')
        }
      })
      .filter((n) => n.trim())
      .sort((a, b) => a.localeCompare(b)),
  }
}

const THEME_FIELDS: readonly [string, PrimarySectionKey, string][] = [
  ['skyPresetId', 'integerSettings', 'SkyPreset'],
  ['cloudCoverId', 'integerSettings', 'CloudCover'],
  ['solidSkyColor', 'booleanSettings', 'SolidSkyColor'],
  ['sunVisible', 'booleanSettings', 'ShowSunInSkybox'],
  ['skyColor', 'colorSettings', 'SkyColor'],
  ...(['wall', 'floor', 'ceiling', 'ramp'] as const).flatMap((s): [string, PrimarySectionKey, string][] => {
    const C = s[0].toUpperCase() + s.slice(1)
    return [
      [`${s}Material`, 'stringSettings', `${C}Material`],
      [`${s}Roughness`, 'floatSettings', `${C}Roughness`],
      [`${s}Metallic`, 'floatSettings', `${C}Metallic`],
      [`${s}FullBright`, 'floatSettings', `${C}FullBright`],
      [`${s}TextureScale`, 'floatSettings', `${C}TextureScale`],
      [`${s}Tint`, 'vectorSettings', `${C}Color`],
    ]
  }),
  ['overrideEnemyHeadColor', 'booleanSettings', 'OverrideEnemyHeadColor'],
  ['overrideEnemyBodyColor', 'booleanSettings', 'OverrideEnemyBodyColor'],
  ['changeEnemyColorOnHit', 'booleanSettings', 'ChangeEnemyColorOnHit'],
  ['changeEnemyColorOnLookAt', 'booleanSettings', 'ChangeEnemyColorOnLookAt'],
  ['enemyColorRoughness', 'floatSettings', 'EnemyRoughness'],
  ['enemyColorMetallic', 'floatSettings', 'EnemyMetalic'], // matches game typo
  ['enemyColorFullBright', 'floatSettings', 'EnemyFullBright'],
  ['enemyHeadColor', 'vectorSettings', 'EnemyHeadColor'],
  ['enemyHeadColorOnHit', 'vectorSettings', 'EnemyHeadColorOnHit'],
  ['enemyHeadColorOnLookAt', 'vectorSettings', 'EnemyHeadColorOnLookAt'],
  ['enemyBodyColor', 'vectorSettings', 'EnemyBodyColor'],
  ['enemyBodyColorOnHit', 'vectorSettings', 'EnemyBodyColorOnHit'],
  ['enemyBodyColorOnLookAt', 'vectorSettings', 'EnemyBodyColorOnLookAt'],
  ['enemyGlowUpHead', 'floatSettings', 'EnemyGlowUpHead'],
  ['enemyGlowUpBody', 'floatSettings', 'EnemyGlowUpBody'],
  ['enemyGlowUpHeadOnHit', 'floatSettings', 'EnemyGlowUpHeadOnHit'],
  ['enemyGlowUpBodyOnHit', 'floatSettings', 'EnemyGlowUpBodyOnHit'],
  ['enemyGlowUpHeadOnLookAt', 'floatSettings', 'EnemyGlowUpHeadOnLookAt'],
  ['enemyGlowUpBodyOnLookAt', 'floatSettings', 'EnemyGlowUpBodyOnLookAt'],
  ['setEnemyBodyColorAsAttackColor', 'booleanSettings', 'EnemyAttacksColoredByBody'],
  ['teamGlowUpHead', 'floatSettings', 'TeamGlowUpHead'],
  ['teamGlowUpBody', 'floatSettings', 'TeamGlowUpBody'],
]

function primaryFromTheme(install: string, themeName: string): PrimarySettings | null {
  const dir = paths(install).themes
  if (!fs.existsSync(dir)) return null
  let t: Record<string, unknown> | null = null
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Record<string, unknown>
      if (String(j.themeName || '').toLowerCase() === themeName.toLowerCase()) {
        t = j
        break
      }
    } catch {}
  }
  if (!t) return null
  return themeToPrimary(t)
}

function hasThemeFields(primary: PrimarySettings | null | undefined): boolean {
  return (
    !!primary?.stringSettings?.CurrentThemeName &&
    THEME_FIELDS.some(([, section, name]) => (primary?.[section] as Record<string, unknown> | undefined)?.[name] !== undefined)
  )
}

function themePart(primary: PrimarySettings | null | undefined): PrimarySettings {
  const out: PrimarySettings = {}
  for (const [, section, name] of THEME_FIELDS) {
    const val = (primary?.[section] as Record<string, unknown> | undefined)?.[name]
    if (val !== undefined) {
      const bucket = (out[section] ||= {}) as Record<string, unknown>
      bucket[name] = val
    }
  }
  return out
}

function themeToPrimary(t: Record<string, unknown>): PrimarySettings {
  const out: PrimarySettings = {}
  for (const section of PRIMARY_SECTIONS) out[section] = {}
  if (typeof t.themeName === 'string') out.stringSettings!.CurrentThemeName = t.themeName
  for (const [themeKey, section, name] of THEME_FIELDS) {
    if (t[themeKey] !== undefined) {
      ;(out[section] as Record<string, unknown>)[name] = t[themeKey]
    }
  }
  return out
}

function proxyThemeName(mirrored?: string): string {
  let label = String(mirrored || '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
  if (label.startsWith(PROXY_THEME + PROXY_SEP)) label = label.slice((PROXY_THEME + PROXY_SEP).length)
  if (!label || label === PROXY_THEME || label === 'KovaPreset') return PROXY_THEME
  return `${PROXY_THEME}${PROXY_SEP}${label.slice(0, 40)}`
}

const isProxyThemeName = (name: unknown): boolean =>
  name === PROXY_THEME || name === 'KovaPreset' || String(name || '').startsWith(PROXY_THEME + PROXY_SEP)

function readProxyPrimary(install: string): PrimarySettings | null {
  try {
    return themeToPrimary(JSON.parse(fs.readFileSync(paths(install).proxy, 'utf8')) as Record<string, unknown>)
  } catch {
    return null
  }
}

function themeFileFromPrimary(primary: PrimarySettings, name?: string): Record<string, unknown> {
  const t: Record<string, unknown> = { themeName: name || PROXY_THEME }
  for (const [themeKey, section, field] of THEME_FIELDS) {
    const val = (primary[section] as Record<string, unknown> | undefined)?.[field]
    if (val !== undefined) t[themeKey] = val
  }
  return t
}

function readProxyName(install: string): string {
  try {
    const t = JSON.parse(fs.readFileSync(paths(install).proxy, 'utf8')) as { themeName?: string }
    if (isProxyThemeName(t.themeName)) return t.themeName!
  } catch {}
  try {
    const selected = readPrimary(install).stringSettings?.CurrentThemeName
    if (isProxyThemeName(selected)) return selected!
  } catch {}
  return PROXY_THEME
}

function writeProxyTheme(install: string, primary: PrimarySettings, name?: string): string {
  const t = themeFileFromPrimary(primary, name)
  const p = paths(install)
  writeFileAtomic(p.proxy, JSON.stringify(t, null, '\t'))
  try {
    fs.unlinkSync(path.join(p.themes, 'KovaPreset.json'))
  } catch {}
  return p.proxy
}

function setProxyThemeName(install: string, name?: string): boolean {
  const file = paths(install).proxy
  try {
    const t = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
    t.themeName = name || PROXY_THEME
    writeFileAtomic(file, JSON.stringify(t, null, '\t'))
    return true
  } catch {
    return false
  }
}

function proxyThemeSelected(install: string): boolean {
  const primary = readPrimary(install)
  return isProxyThemeName(primary.stringSettings?.CurrentThemeName)
}

function setSensPick(weapon: WeaponSettings, primary: PrimarySettings, sens: number, scale: string): void {
  weapon.OverrideSens = 'false'
  weapon.HorizontalSens = String(sens)
  weapon.VerticalSens = String(sens)
  if (scale) weapon.OverrideSensScaleString = scale
  if (!primary.floatSettings) primary.floatSettings = {}
  primary.floatSettings.XSens = sens
  primary.floatSettings.YSens = sens
  if (scale) {
    if (!primary.stringSettings) primary.stringSettings = {}
    primary.stringSettings.SensScaleString = scale
  }
}

const sensScaleOf = (
  primary: PrimarySettings | null | undefined,
  active: { primary?: PrimarySettings } | null | undefined
): string => primary?.stringSettings?.SensScaleString || active?.primary?.stringSettings?.SensScaleString || ''

const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

function weaponDiffers(install: string, weapon: WeaponSettings | null | undefined): boolean {
  if (!weapon) return false
  const cur = readWeapon(install)
  return WEAPON_KEYS.some((key) => weapon[key] != null && weapon[key] !== cur[key])
}

function primaryDiffers(install: string, primary: PrimarySettings | null | undefined): boolean {
  if (!primary) return false
  const cur = readPrimary(install)
  const proxy = isProxyThemeName(cur.stringSettings?.CurrentThemeName) ? readProxyPrimary(install) : null
  for (const section of PRIMARY_SECTIONS) {
    const entries = Object.entries((primary[section] as Record<string, unknown> | undefined) || {})
    for (const [name, val] of entries) {
      if (name === 'CurrentThemeName') continue
      const proxySection = proxy?.[section] as Record<string, unknown> | undefined
      const curSection = cur[section] as Record<string, unknown> | undefined
      const ref = proxySection && name in proxySection ? proxySection : curSection
      if (!eq(val, ref?.[name])) return true
    }
  }
  return false
}

function applyWeapon(install: string, weapon: WeaponSettings | null | undefined): boolean {
  if (!weapon) return false
  const p = paths(install)
  const { bom, body } = splitBom(fs.readFileSync(p.weapon, 'utf8'))
  const end = weaponGlobalEnd(body)
  let raw = body.slice(0, end)
  const tail = body.slice(end)
  const before = raw
  for (const key of WEAPON_KEYS) {
    if (weapon[key] == null) continue
    const val = String(weapon[key]).replace(/[\r\n]/g, '')
    const re = WEAPON_RE.get(key)!
    if (re.test(raw)) raw = raw.replace(re, () => `${key}=${val}`)
  }
  if (raw === before) return false
  writeFileAtomic(p.weapon, bom + raw + tail)
  return true
}

function applyPrimary(install: string, primary: PrimarySettings | null | undefined): boolean {
  if (!primary) return false
  const p = paths(install)
  const rawIn = fs.readFileSync(p.primary, 'utf8')
  const hadBom = rawIn.startsWith(BOM)
  const obj = JSON.parse(rawIn.replace(/^\uFEFF/, '')) as Record<string, Record<string, unknown>>
  for (const section of PRIMARY_SECTIONS) {
    const src = primary[section] as Record<string, unknown> | undefined
    for (const name of PRIMARY_MANAGED[section]) {
      if (src?.[name] === undefined) continue
      if (!obj[section]) obj[section] = {}
      obj[section][`${SECTION_PREFIX[section]}::${name}`] = src[name]
    }
  }
  writeFileAtomic(p.primary, (hadBom ? BOM : '') + JSON.stringify(obj, null, '\t'))
  return true
}

function readResolution(): Resolution {
  const file = path.join(
    process.env.LOCALAPPDATA || '',
    'FPSAimTrainer',
    'Saved',
    'Config',
    'WindowsNoEditor',
    'GameUserSettings.ini'
  )
  const raw = readFileOrNull(file) || ''
  const x = raw.match(/^ResolutionSizeX=(\d+)/m)
  const y = raw.match(/^ResolutionSizeY=(\d+)/m)
  return { x: x ? parseInt(x[1], 10) : 1920, y: y ? parseInt(y[1], 10) : 1080 }
}

function canWriteDir(dir: string, probeWrites: boolean): boolean {
  try {
    if (!fs.existsSync(dir)) return false
    if (!probeWrites) {
      fs.accessSync(dir, fs.constants.W_OK)
      return true
    }
    const probe = path.join(dir, '.kova-companion-writetest.tmp')
    fs.writeFileSync(probe, '')
    fs.unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

function checkHealth(install: string | null, { probeWrites = true }: { probeWrites?: boolean } = {}): HealthReport {
  const checks: HealthCheck[] = []
  const add = (id: string, label: string, status: HealthStatus, detail: string) =>
    checks.push({ id, label, status, detail })

  if (!install) {
    const libs = libraryPaths()
    add(
      'install',
      "KovaaK's install",
      'fail',
      libs.length
        ? `No FPSAimTrainer found via Steam. Searched: ${libs.join('; ')}.`
        : 'No Steam install detected on this PC. Is Steam installed?'
    )
    return { status: 'fail', checks }
  }
  add('install', "KovaaK's install", 'ok', install)

  const p = paths(install)
  const sg = p.saveGames

  const sgOk = canWriteDir(sg, probeWrites)
  add(
    'savegames',
    'Settings folder writable',
    sgOk ? 'ok' : 'fail',
    sgOk ? sg : `Can't write to ${sg}. Make sure the folder isn't read-only - applies would silently do nothing.`
  )

  const weaponOk = fs.existsSync(p.weapon)
  add(
    'weapon',
    'weaponsettings.ini present',
    weaponOk ? 'ok' : 'fail',
    weaponOk
      ? 'Crosshair and combat sounds write here.'
      : "Missing. Launch KovaaK's once so it writes its settings files."
  )

  let primaryStatus: HealthStatus = 'ok'
  let primaryDetail = 'Theme, event sounds, sens and DPI write here.'
  if (!fs.existsSync(p.primary)) {
    primaryStatus = 'fail'
    primaryDetail = "Missing. Launch KovaaK's once so it writes its settings files."
  } else if (readPrimaryObject(install) == null) {
    primaryStatus = 'fail'
    primaryDetail = 'Unreadable JSON - theme and DPI applies would fail against it.'
  }
  add('primary', 'PrimaryUserSettings.json valid', primaryStatus, primaryDetail)

  const themesOk = canWriteDir(p.themes, probeWrites)
  add(
    'themes',
    'Themes folder writable',
    themesOk ? 'ok' : 'warn',
    themesOk
      ? `The ${PROXY_THEME} proxy theme is written here for live theme swaps.`
      : `Can't write to ${p.themes}. Live theme swapping won't work until it is.`
  )

  const proxyFile = p.proxy
  if (proxyThemeSelected(install))
    add(
      'proxy',
      'Live theme swapping',
      'ok',
      `The ${PROXY_THEME} theme is selected in-game - after a mid-session apply, switch to another theme and back to load it.`
    )
  else if (fs.existsSync(proxyFile))
    add(
      'proxy',
      'Live theme swapping',
      'warn',
      `Select the ${PROXY_THEME} theme in KovaaK's settings once so theme presets swap live.`
    )
  else
    add(
      'proxy',
      'Live theme swapping',
      'warn',
      'Not set up yet - it arms the first time you apply a theme preset (or from the first-run setup).'
    )

  const rank: Record<HealthStatus, number> = { ok: 0, warn: 1, fail: 2 }
  const status = checks.reduce<HealthStatus>((worst, c) => (rank[c.status] > rank[worst] ? c.status : worst), 'ok')
  return { status, checks }
}

const GAME_EXE = 'FPSAimTrainer.exe'
const GAME_WINDOW_EXE = 'FPSAimTrainer-Win64-Shipping.exe'
const TASKLIST_ARGS = Object.freeze(['/FI', `IMAGENAME eq ${GAME_EXE}`, '/NH'])
const tasklistSaysRunning = (out: unknown): boolean => /FPSAimTrainer\.exe/i.test(String(out))

function isGameRunning(): boolean | null {
  try {
    return tasklistSaysRunning(execFileSync('tasklist', TASKLIST_ARGS, { encoding: 'utf8', windowsHide: true }))
  } catch {
    return null
  }
}

const kovaaks = {
  sanitizePreset,
  hasThemeFields,
  themePart,
  findInstall,
  paths,
  checkHealth,
  recentScenariosFromStats,
  currentScenario,
  writeFileAtomic,
  readActive,
  readWeapon,
  readPrimary,
  readPrimaryObject,
  primaryFromTheme,
  listOptions,
  primaryDiffers,
  setSensPick,
  sensScaleOf,
  applyWeapon,
  applyPrimary,
  applyUi,
  validUi,
  readResolution,
  isGameRunning,
  GAME_EXE,
  GAME_WINDOW_EXE,
  TASKLIST_ARGS,
  tasklistSaysRunning,
  PROXY_THEME,
  proxyThemeName,
  readProxyPrimary,
  readProxyName,
  writeProxyTheme,
  setProxyThemeName,
  proxyThemeSelected,
  sessionScenarioFromBuffer,
  statsFileScenario,
  weaponDiffers,
}

export default kovaaks

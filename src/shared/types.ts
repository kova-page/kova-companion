export interface Vector3 {
  x: number
  y: number
  z: number
}

export interface RgbaColor {
  r: number
  g: number
  b: number
  a: number
}

export type WeaponSettings = Record<string, string>

export interface PrimarySettings {
  stringSettings?: Record<string, string>
  floatSettings?: Record<string, number>
  integerSettings?: Record<string, number>
  booleanSettings?: Record<string, boolean>
  vectorSettings?: Record<string, Vector3 | number[]>
  colorSettings?: Record<string, RgbaColor | Record<string, number>>
  proxyName?: string
  [key: string]: unknown
}

export interface ActiveSnapshot {
  weapon: WeaponSettings
  primary: PrimarySettings
  ui: string | null
}

export interface Preset {
  id: string
  name: string
  weapon: WeaponSettings
  primary: PrimarySettings
  hotkey?: string
}

export interface PresetPicks {
  name?: string | null
  theme?: string | null
  crosshair?: string | null
  crosshairScale?: number | null
  crosshairColor?: string | null
  bodyHit?: string | null
  killSound?: string | null
  sens?: number | null
  dpi?: number | null
}

export interface InstallOptions {
  crosshairs: string[]
  sounds: string[]
  soundFiles: Record<string, string>
  themes: string[]
}

export type HealthStatus = 'ok' | 'warn' | 'fail'

export interface HealthCheck {
  id: string
  label: string
  status: HealthStatus
  detail: string
}

export interface HealthReport {
  status: HealthStatus
  checks: HealthCheck[]
}

export interface Resolution {
  x: number
  y: number
}

export type ApplyMode = 'manual' | 'reenter' | 'restart'
export type ClipMode = 'pb' | 'session' | 'rankup' | 'every'

export interface ClipSettings {
  on: boolean
  host: string
  port: number
  mode: ClipMode
  trim: boolean
  folder: string | null
  skipFirst: boolean
  replacePb: boolean
}

export interface AppSettings {
  autoRestart: boolean
  trayTipShown: boolean
  onboarded: boolean
  snipeAlerts: boolean
  pbPopups: boolean
  applyMode?: ApplyMode
  kovaSync?: boolean
  snipeCursor?: string
  clip?: Partial<ClipSettings>
  tourneyReminded?: string[]
  lastVersion?: string
  launchOnStartup?: boolean
}

export interface ResolvedSettings extends AppSettings {
  applyMode: ApplyMode
  launchOnStartup: boolean
}

export interface LaunchOnlyField {
  field: 'sens' | 'DPI'
  value: number
}

export type ThemeApplyStatus = 'nochange' | 'live' | 'arming' | 'applied'

export interface ApplyResult {
  weaponChanged: boolean
  theme: ThemeApplyStatus
  running: boolean
  queued: boolean
  launchOnly: LaunchOnlyField[]
}

export interface FollowUpResult {
  mode: ApplyMode
  ok?: boolean
  error?: string
  scenario?: string | null
}

export interface ApplyResponse extends ApplyResult {
  followUp: FollowUpResult
}

export interface HotkeyAppliedInfo extends ApplyResponse {
  name: string
}

export interface AppState {
  install: string | null
  appVersion: string
  gameRunning?: boolean
  active?: ActiveSnapshot
  proxyPrimary?: PrimarySettings | null
  updateReady?: string | null
  updatedFrom?: string | null
  options?: InstallOptions
  presets?: Preset[]
  pending?: boolean
  resolution?: Resolution
  canRestore?: boolean
}

export interface KovaRank {
  name: string
  benchmark?: string
  color?: string | null
  icon?: string | null
  iconData?: string | null
}

export interface KovaUser {
  username: string
  name: string
  avatarUrl: string | null
  avatar?: string | null
  rank: KovaRank | null
}

export interface KovaState {
  signedIn: boolean
  user: KovaUser | null
  sync: boolean
  snipes: boolean
  pbPopups: boolean
  signingIn: string | null
}

export interface Threshold {
  rank: string
  score: number
  color?: string | null
  icon?: string | null
}

export interface BenchmarkScenario {
  name: string
  thresholds: Threshold[]
  best: number | null
}

export interface ProgressRow {
  name: string
  thresholds: Threshold[]
  best: number | null
  runs: number
  typical: number | null
  rank: { name: string; color: string | null; iconData?: string | null } | null
  next: { name: string; score: number; color: string | null } | null
  toNext: number | null
  pct: number
  odds: number | null
}

export interface ChartPoint {
  x: number
  y: number
  pb: boolean
  score: number
  ts: number
}

export interface ChartLine {
  name: string
  color: string | null
  score: number
  y: number
}

export interface ScenarioChart {
  points: ChartPoint[]
  best: [number, number][]
  lines: ChartLine[]
  lo?: number
  hi?: number
  from: number
  to: number
}

export interface BenchmarkMeta {
  source: string
  label: string
  difficulty: string
  difficulties: string[]
  sources: { id: string; label: string }[]
  connected: boolean
}

export type ProgressResponse =
  | { ok: false; reason: 'signed-out' | 'offline' }
  | {
      ok: true
      bench: BenchmarkMeta
      rows: ProgressRow[]
      session: string[]
      loaded: string | null
      playing: { names: string[]; idx: number } | null
    }

export type ScenarioProgressResponse =
  | { ok: false }
  | { ok: true; row: ProgressRow; chart: ScenarioChart }

export interface RankUpEvent {
  scenario: string
  rank: string
  color: string | null
  score: number
  over: number
}

export interface PbEvent {
  scenario: string
  score: number
  gain: number | null
}

export interface HistoryPb {
  scenario: string
  score: number
  gain: number
  rankUp: Threshold | null
}

export interface HistoryPlayed {
  scenario: string
  runs: number
  best: number
  acc: number | null
}

export interface HistoryRankUp {
  scenario: string
  rank: string
  color: string | null
}

export interface HistoryDay {
  key: string
  runs: number
  sessions: number
  pbCount: number
  rankUps: HistoryRankUp[]
  playMs: number
  first: number
  last: number
  pbs: HistoryPb[]
  played: HistoryPlayed[]
}

export interface HistoryYear {
  year: number
  runs: number
  days: number
  pbs: number
  perDay: Record<string, number>
}

export type HistoryResponse =
  | { ok: false; reason: 'no-install' }
  | { ok: true; days: HistoryDay[]; years: HistoryYear[] }

export interface SessionEndedInfo {
  day: string
  runs: number
  pbs: number
  rankUps: HistoryRankUp[]
}

export interface ObsStatus {
  status: 'off' | 'connecting' | 'connected' | 'error'
  error: string | null
}

export interface ClipRecord {
  file: string
  scenario: string
  score: number
  why: string
  kind: 'pb' | 'session' | 'rankup' | 'run'
  at: number
  trimmed: boolean
}

export interface ClipState {
  on: boolean
  mode: ClipMode
  trim: boolean
  skipFirst: boolean
  replacePb: boolean
  host: string
  port: number
  hasPassword: boolean
  folder: string
  obs: ObsStatus
  ffmpeg: boolean
  clips: ClipRecord[]
}

export interface TournamentMatch {
  id: string
  status: string
  bestOf?: number
  opponent?: string | null
  myScore: number
  oppScore: number
  game?: { number: number; scenario: string; playUrl?: string | null } | null
}

export interface TournamentCheckIn {
  open?: boolean
  checkedIn?: boolean
  opensAt?: string | null
  closesAt?: string | null
}

export interface TournamentCurrent {
  id: string
  slug: string
  name: string
  status: string
  startsAt?: string | null
  checkIn: TournamentCheckIn
  match: TournamentMatch | null
}

export interface TournamentPast {
  id: string
  slug: string
  name: string
  startsAt?: string | null
  place?: number | null
  of?: number | null
  tied?: boolean
}

export type TournamentsResponse =
  | { ok: false; reason: 'signed-out' | 'offline' }
  | { ok: true; current: TournamentCurrent[]; past: TournamentPast[] }

export interface TournamentReminder {
  kind: 'checkin' | 'live'
  id: string
  matchId: string | null
  title: string
  body: string
}

export interface ChallengeStanding {
  place: number
  name: string
  score: number
  isYou?: boolean
}

export interface ChallengePast {
  scenario: string
  week: string
  winner: string
  place: number | null
  of: number
  score: number | null
}

export interface ChallengeTeam {
  team: { slug: string; name: string }
  scenario: string
  daysLeft: number
  place: number | null
  of: number
  behind: number | null
  standings: ChallengeStanding[]
  past: ChallengePast[]
}

export type ChallengeResponse =
  | { ok: false; reason: 'signed-out' | 'offline' }
  | { ok: true; teams: ChallengeTeam[] }

export interface SnipeEntry {
  id: string
  name: string
  username: string
  scenario: string
  score: number
  mine: number
  setAt?: string | null
  back?: number
}

export interface SnipeAlert {
  id: string
  name: string
  scenario: string
  score: number
  mine: number
  more: number
}

export interface SnipesListResponse {
  signedIn: boolean
  alertsOn: boolean
  snipes: SnipeEntry[]
}

export interface KovaApi {
  state(opts?: { rescan?: boolean }): Promise<AppState>
  capture(name: string): Promise<Preset[]>
  build(picks: PresetPicks): Promise<Preset[]>
  remove(id: string): Promise<Preset[]>
  rename(id: string, name: string): Promise<Preset[]>
  updateWeapon(id: string, patch: WeaponSettings): Promise<Preset[]>
  duplicate(id: string): Promise<Preset[]>
  reorder(orderedIds: string[]): Promise<Preset[]>
  setHotkey(id: string, hotkey: string | null): Promise<Preset[]>
  apply(id: string): Promise<ApplyResponse>
  deactivate(): Promise<{ ok: boolean; queued?: boolean; error?: string }>
  updatePreset(id: string, picks: PresetPicks): Promise<Preset[]>
  installUpdate(): Promise<{ ok: boolean }>
  updateNotes(): Promise<void>
  winMinimize(): Promise<void>
  toggleDevtools(): Promise<void>
  reload(): Promise<void>
  winClose(): Promise<void>
  restartScenario(): Promise<{ ok: boolean; scenario?: string; hopped?: boolean; error?: string }>
  restartGame(): Promise<{ ok: boolean; scenario?: string | null; error?: string }>
  getSettings(): Promise<ResolvedSettings>
  setSettings(patch: Partial<Pick<AppSettings, 'onboarded' | 'applyMode'>>): Promise<AppSettings>
  setLaunchOnStartup(on: boolean): Promise<boolean>
  health(): Promise<HealthReport>
  ensureProxy(): Promise<{ ok: boolean; existed?: boolean; error?: string }>
  exportPresets(id?: string): Promise<{ ok: boolean; count?: number; canceled?: boolean; error?: string }>
  importPresets(): Promise<{ ok: boolean; count?: number; presets?: Preset[]; canceled?: boolean; error?: string }>
  hudSave(uiRaw: string): Promise<{ status: 'applied' | 'queued' | 'invalid' }>
  kovaGet(): Promise<KovaState>
  kovaSignIn(): Promise<{ ok: boolean; userCode?: string; error?: string }>
  kovaCancelSignIn(): Promise<KovaState>
  kovaSignOut(): Promise<KovaState>
  kovaSetSync(on: boolean): Promise<KovaState>
  kovaSetSnipes(on: boolean): Promise<KovaState>
  kovaSetPbPopups(on: boolean): Promise<KovaState>
  snipesPlay(id: string): Promise<void>
  snipesList(): Promise<SnipesListResponse>
  onSnipe(cb: (info: SnipeAlert) => void): void
  kovaOpen(where: 'overlay' | 'profile'): Promise<void>
  onKovaChanged(cb: () => void): void
  progressGet(opts?: { source?: string; difficulty?: string }): Promise<ProgressResponse>
  progressPlay(name: string): Promise<void>
  progressScenario(name: string, days: number | null): Promise<ScenarioProgressResponse>
  progressStartSession(names: string[]): Promise<{ names: string[]; idx: number } | null>
  progressStopSession(): Promise<void>
  onProgressChanged(cb: (info: { sessionDone?: boolean }) => void): void
  onRankUp(cb: (info: RankUpEvent) => void): void
  onPb(cb: (info: PbEvent) => void): void
  historyGet(): Promise<HistoryResponse>
  onSessionEnded(cb: (info: SessionEndedInfo) => void): void
  onOpenRecap(cb: (info: SessionEndedInfo) => void): void
  clipGet(): Promise<ClipState>
  clipSet(patch: Partial<ClipSettings>): Promise<void>
  clipSetPassword(pw: string): Promise<void>
  clipPickFolder(): Promise<string | null>
  clipOpenFolder(): Promise<void>
  clipPlay(file: string): Promise<void>
  clipDelete(file: string): Promise<{ ok: boolean; error?: string }>
  onClipChanged(cb: () => void): void
  onClipSaved(cb: (clip: ClipRecord) => void): void
  challengeGet(): Promise<ChallengeResponse>
  challengePlay(slug: string): Promise<void>
  challengeOpen(slug: string): Promise<void>
  tournamentsGet(): Promise<TournamentsResponse>
  tournamentsCheckIn(id: string): Promise<{ ok: boolean; error?: string }>
  tournamentsPlay(matchId: string): Promise<void>
  tournamentsOpen(slug: string): Promise<void>
  onTournamentsChanged(cb: (info: { live: boolean }) => void): void
  onTournamentReminder(cb: (info: TournamentReminder) => void): void
  onOpenView(cb: (v: string) => void): void
  onChanged(cb: () => void): void
  onHotkeyApplied(cb: (info: HotkeyAppliedInfo) => void): void
}

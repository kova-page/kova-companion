import { contextBridge, ipcRenderer } from 'electron'
import type { KovaApi } from './shared/types'

const api: KovaApi = {
  state: (opts) => ipcRenderer.invoke('state', opts),
  capture: (name) => ipcRenderer.invoke('presets:capture', name),
  build: (picks) => ipcRenderer.invoke('presets:build', picks),
  remove: (id) => ipcRenderer.invoke('presets:delete', id),
  rename: (id, name) => ipcRenderer.invoke('presets:rename', id, name),
  updateWeapon: (id, patch) => ipcRenderer.invoke('presets:updateWeapon', id, patch),
  duplicate: (id) => ipcRenderer.invoke('presets:duplicate', id),
  reorder: (orderedIds) => ipcRenderer.invoke('presets:reorder', orderedIds),
  setHotkey: (id, hotkey) => ipcRenderer.invoke('presets:setHotkey', id, hotkey),
  apply: (id) => ipcRenderer.invoke('preset:apply', id),
  deactivate: () => ipcRenderer.invoke('presets:deactivate'),
  updatePreset: (id, picks) => ipcRenderer.invoke('presets:update', id, picks),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  updateNotes: () => ipcRenderer.invoke('update:notes'),
  winMinimize: () => ipcRenderer.invoke('win:minimize'),
  toggleDevtools: () => ipcRenderer.invoke('win:devtools'),
  reload: () => ipcRenderer.invoke('win:reload'),
  winClose: () => ipcRenderer.invoke('win:close'),
  restartScenario: () => ipcRenderer.invoke('game:restart'),
  restartGame: () => ipcRenderer.invoke('game:restartFull'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  setLaunchOnStartup: (on) => ipcRenderer.invoke('startup:set', on),
  health: () => ipcRenderer.invoke('health:check'),
  ensureProxy: () => ipcRenderer.invoke('proxy:ensure'),
  exportPresets: (id) => ipcRenderer.invoke('presets:export', id),
  importPresets: () => ipcRenderer.invoke('presets:import'),
  hudSave: (uiRaw) => ipcRenderer.invoke('hud:save', uiRaw),
  kovaGet: () => ipcRenderer.invoke('kova:get'),
  kovaSignIn: () => ipcRenderer.invoke('kova:signIn'),
  kovaCancelSignIn: () => ipcRenderer.invoke('kova:cancelSignIn'),
  kovaSignOut: () => ipcRenderer.invoke('kova:signOut'),
  kovaSetSync: (on) => ipcRenderer.invoke('kova:setSync', on),
  kovaSetSnipes: (on) => ipcRenderer.invoke('kova:setSnipes', on),
  kovaSetPbPopups: (on) => ipcRenderer.invoke('kova:setPbPopups', on),
  snipesPlay: (id) => ipcRenderer.invoke('snipes:play', id),
  snipesList: () => ipcRenderer.invoke('snipes:list'),
  onSnipe: (cb) => {
    ipcRenderer.on('snipe', (_e, info) => cb(info))
  },
  kovaOpen: (where) => ipcRenderer.invoke('kova:open', where),
  onKovaChanged: (cb) => {
    ipcRenderer.on('kova-changed', () => cb())
  },
  progressGet: (opts) => ipcRenderer.invoke('progress:get', opts),
  progressPlay: (name) => ipcRenderer.invoke('progress:play', name),
  progressScenario: (name, days) => ipcRenderer.invoke('progress:scenario', name, days),
  progressStartSession: (names) => ipcRenderer.invoke('progress:startSession', names),
  progressStopSession: () => ipcRenderer.invoke('progress:stopSession'),
  onProgressChanged: (cb) => {
    ipcRenderer.on('progress-changed', (_e, info) => cb(info))
  },
  onRankUp: (cb) => {
    ipcRenderer.on('rank-up', (_e, info) => cb(info))
  },
  onPb: (cb) => {
    ipcRenderer.on('pb', (_e, info) => cb(info))
  },
  historyGet: () => ipcRenderer.invoke('history:get'),
  onSessionEnded: (cb) => {
    ipcRenderer.on('session-ended', (_e, info) => cb(info))
  },
  onOpenRecap: (cb) => {
    ipcRenderer.on('open-recap', (_e, info) => cb(info))
  },
  clipGet: () => ipcRenderer.invoke('clip:get'),
  clipSet: (patch) => ipcRenderer.invoke('clip:set', patch),
  clipSetPassword: (pw) => ipcRenderer.invoke('clip:setPassword', pw),
  clipPickFolder: () => ipcRenderer.invoke('clip:pickFolder'),
  clipOpenFolder: () => ipcRenderer.invoke('clip:openFolder'),
  clipPlay: (file) => ipcRenderer.invoke('clip:play', file),
  clipDelete: (file) => ipcRenderer.invoke('clip:delete', file),
  onClipChanged: (cb) => {
    ipcRenderer.on('clip-changed', () => cb())
  },
  onClipSaved: (cb) => {
    ipcRenderer.on('clip-saved', (_e, clip) => cb(clip))
  },
  challengeGet: () => ipcRenderer.invoke('challenge:get'),
  challengePlay: (slug) => ipcRenderer.invoke('challenge:play', slug),
  challengeOpen: (slug) => ipcRenderer.invoke('challenge:open', slug),
  tournamentsGet: () => ipcRenderer.invoke('tournaments:get'),
  tournamentsCheckIn: (id) => ipcRenderer.invoke('tournaments:checkIn', id),
  tournamentsPlay: (matchId) => ipcRenderer.invoke('tournaments:play', matchId),
  tournamentsOpen: (slug) => ipcRenderer.invoke('tournaments:open', slug),
  onTournamentsChanged: (cb) => {
    ipcRenderer.on('tournaments-changed', (_e, info) => cb(info))
  },
  onTournamentReminder: (cb) => {
    ipcRenderer.on('tournament-reminder', (_e, info) => cb(info))
  },
  onOpenView: (cb) => {
    ipcRenderer.on('open-view', (_e, v) => cb(v))
  },
  onChanged: (cb) => {
    ipcRenderer.on('changed', () => cb())
  },
  onHotkeyApplied: (cb) => {
    ipcRenderer.on('hotkey-applied', (_e, info) => cb(info))
  },
}

contextBridge.exposeInMainWorld('kova', api)

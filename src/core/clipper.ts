import crypto from 'node:crypto'
import path from 'node:path'
import type { ClipMode, ClipRecord } from '../shared/types'

export const PAD_START_S = 3
export const PAD_END_S = 3

export type ClipReason =
  | { why: 'run' }
  | { why: 'rankup'; rank: string }
  | { why: 'pb'; gain: number | null }
  | { why: 'session'; gain: number }

export interface ClipRunInput {
  scenario: string
  ts: number
  score: number
  durationMs: number | null
}

// The best earlier score since KovaaK's was opened; null = no earlier run this session.
export function sessionBest(earlier: Pick<ClipRunInput, 'ts' | 'score'>[], sessionStart: number | null): number | null {
  if (sessionStart == null) return null
  const scores = earlier.filter((r) => r.ts >= sessionStart).map((r) => r.score)
  return scores.length ? Math.max(...scores) : null
}

export function clipReason(
  mode: ClipMode,
  run: Pick<ClipRunInput, 'score'>,
  prevBest: number | null,
  rankUp: string | null,
  pbNoGain = false,
  bestThisSession: number | null = null
): ClipReason | null {
  if (mode === 'every') return { why: 'run' }
  if (mode === 'rankup') return rankUp ? { why: 'rankup', rank: rankUp } : null
  if (pbNoGain) return { why: 'pb', gain: null }
  if (prevBest != null && run.score > prevBest) return { why: 'pb', gain: run.score - prevBest }
  if (mode === 'session' && bestThisSession != null && run.score > bestThisSession)
    return { why: 'session', gain: run.score - bestThisSession }
  return null
}

export function replacedClips<T extends Pick<ClipRecord, 'file' | 'scenario' | 'at' | 'kind'> & { score?: number }>(
  clips: T[],
  clip: Pick<ClipRecord, 'file' | 'scenario' | 'kind'> & { at?: number; score?: number },
  sessionStart: number
): T[] {
  if (clip.kind !== 'pb') return []
  const key = clip.scenario.toLowerCase()
  return clips.filter((c) => {
    if (c.kind !== 'pb' || c.file === clip.file || c.at < sessionStart || String(c.scenario).toLowerCase() !== key)
      return false
    if (typeof clip.score === 'number' && typeof c.score === 'number') {
      if (c.score > clip.score) return false
      if (c.score === clip.score && typeof clip.at === 'number' && c.at >= clip.at) return false
    } else if (typeof clip.at === 'number' && c.at >= clip.at) {
      return false
    }
    return true
  })
}

export function supersededByBetterPb<T extends Pick<ClipRecord, 'file' | 'scenario' | 'at' | 'kind' | 'score'>>(
  clips: T[],
  clip: Pick<ClipRecord, 'file' | 'scenario' | 'at' | 'kind' | 'score'>,
  sessionStart: number
): boolean {
  if (clip.kind !== 'pb') return false
  const key = clip.scenario.toLowerCase()
  return clips.some(
    (c) =>
      c.kind === 'pb' &&
      c.file !== clip.file &&
      c.at >= sessionStart &&
      String(c.scenario).toLowerCase() === key &&
      (c.score > clip.score || (c.score === clip.score && c.at > clip.at))
  )
}

export function safeName(s: string): string {
  let out = String(s || 'clip')
    // oxlint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/[. ]+$/, '')
    .trim()
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(out)) out = `_${out}`
  return out.slice(0, 120) || 'clip'
}

const pad = (n: number): string => String(n).padStart(2, '0')

export function clipPath(folder: string, run: Pick<ClipRunInput, 'scenario' | 'ts' | 'score'>, ext: string): string {
  const d = new Date(run.ts)
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`
  const name = safeName(run.scenario)
  const score = String(Math.round(run.score * 10) / 10)
  return path.join(folder, name, `${name} - ${score} - ${stamp}${ext || '.mp4'}`)
}

export function trimFromEndS(run: Pick<ClipRunInput, 'ts' | 'durationMs'>, savedAt: number): number | null {
  if (run.durationMs == null) return null
  const runStart = run.ts - run.durationMs
  return Math.max(1, Math.ceil((savedAt - runStart) / 1000 + PAD_START_S))
}

export function ffmpegArgs(input: string, output: string, fromEndS: number): string[] {
  return ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-sseof', `-${fromEndS}`, '-i', input, '-c', 'copy', '-movflags', '+faststart', output]
}

export function obsAuth(password: string, salt: string, challenge: string): string {
  const sha = (s: string) => crypto.createHash('sha256').update(s).digest('base64')
  return sha(sha(password + salt) + challenge)
}

const OP = { HELLO: 0, IDENTIFY: 1, IDENTIFIED: 2, EVENT: 5, REQUEST: 6, RESPONSE: 7 } as const
const EVENTS_OUTPUTS = 1 << 6

export interface ObsConnection {
  request(type: string, data?: Record<string, unknown>): Promise<Record<string, unknown>>
  close(): void
}

export interface ObsConnectOpts {
  host: string
  port: number
  password: string
}

export interface ObsHandlers {
  onEvent?: (type: string, data: Record<string, unknown>) => void
  onClose?: (code: number) => void
}

export function obsConnect(
  { host, port, password }: ObsConnectOpts,
  { onEvent = () => {}, onClose = () => {} }: ObsHandlers = {}
): Promise<ObsConnection> {
  return new Promise((resolve, reject) => {
    let ws: WebSocket
    try {
      ws = new WebSocket(`ws://${host}:${port}`, 'obswebsocket.json')
    } catch (e) {
      return reject(e)
    }
    const pending = new Map<string, { res: (v: Record<string, unknown>) => void; rej: (e: Error) => void }>()
    let ready = false
    let nextId = 1
    const fail = (msg: string) => {
      clearTimeout(helloTimer)
      if (!ready) reject(new Error(msg))
      try {
        ws.close()
      } catch {}
    }
    const helloTimer = setTimeout(() => fail("OBS didn't answer"), 10_000)

    ws.addEventListener('message', (ev) => {
      let msg: { op?: number; d?: Record<string, unknown> }
      try {
        msg = JSON.parse(String(ev.data)) as { op?: number; d?: Record<string, unknown> }
      } catch {
        return
      }
      const d = msg.d || {}
      if (msg.op === OP.HELLO) {
        const id: Record<string, unknown> = { rpcVersion: 1, eventSubscriptions: EVENTS_OUTPUTS }
        const auth = d.authentication as { salt: string; challenge: string } | undefined
        if (auth) {
          if (!password) return fail('OBS wants a password')
          id.authentication = obsAuth(password, auth.salt, auth.challenge)
        }
        ws.send(JSON.stringify({ op: OP.IDENTIFY, d: id }))
      } else if (msg.op === OP.IDENTIFIED) {
        ready = true
        clearTimeout(helloTimer)
        resolve({
          request(type, data) {
            const requestId = String(nextId++)
            ws.send(JSON.stringify({ op: OP.REQUEST, d: { requestType: type, requestId, requestData: data } }))
            return new Promise((res, rej) => {
              pending.set(requestId, { res, rej })
              setTimeout(() => {
                if (pending.delete(requestId)) rej(new Error(`${type} timed out`))
              }, 10000)
            })
          },
          close: () => ws.close(),
        })
      } else if (msg.op === OP.RESPONSE) {
        const reqId = String(d.requestId || '')
        const p = pending.get(reqId)
        if (!p) return
        pending.delete(reqId)
        const status = d.requestStatus as { result?: boolean; comment?: string } | undefined
        if (status?.result) p.res((d.responseData as Record<string, unknown>) || {})
        else p.rej(new Error(status?.comment || `${String(d.requestType)} failed`))
      } else if (msg.op === OP.EVENT) {
        onEvent(String(d.eventType || ''), (d.eventData as Record<string, unknown>) || {})
      }
    })

    ws.addEventListener('close', (ev) => {
      clearTimeout(helloTimer)
      for (const p of pending.values()) p.rej(new Error('OBS disconnected'))
      pending.clear()
      if (!ready) reject(new Error(ev.code === 4009 ? 'Wrong OBS password' : "Couldn't reach OBS"))
      onClose(ev.code)
    })

    ws.addEventListener('error', () => {})
  })
}

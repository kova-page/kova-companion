import fs from 'node:fs'
import path from 'node:path'

let file: string | null = null
let writesSinceCheck = 0
const MAX_BYTES = 256 * 1024

function rotateIfNeeded(): void {
  if (!file) return
  try {
    if (fs.statSync(file).size > MAX_BYTES) {
      fs.rmSync(`${file}.old`, { force: true })
      fs.renameSync(file, `${file}.old`)
    }
  } catch {}
}

export function init(dir: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true })
    file = path.join(dir, 'kova-companion.log')
    rotateIfNeeded()
  } catch {
    file = null
  }
}

function fmt(v: unknown): string {
  if (typeof v === 'string') return v
  if (v instanceof Error) return v.stack || String(v)
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

export function log(...parts: unknown[]): void {
  if (!file) return
  try {
    if (++writesSinceCheck >= 200) {
      writesSinceCheck = 0
      rotateIfNeeded()
    }
    fs.appendFileSync(file, `${new Date().toISOString()} ${parts.map(fmt).join(' ')}\n`)
  } catch {}
}

export const logPath = (): string | null => file

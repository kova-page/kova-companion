import fs from 'node:fs'
import path from 'node:path'
import type { Preset } from '../shared/types'
import { writeFileAtomic } from './fsatomic'

function storeFile(userDataDir: string): string {
  return path.join(userDataDir, 'presets.json')
}

export function load(userDataDir: string): Preset[] {
  const f = storeFile(userDataDir)
  try {
    const data = JSON.parse(fs.readFileSync(f, 'utf8')) as { presets?: unknown }
    const presets = Array.isArray(data.presets) ? (data.presets as Record<string, unknown>[]) : []
    for (const p of presets) {
      for (const key of ['palette', 'ui', 'scenarios']) if (key in p) delete p[key]
      const primary = p.primary as Record<string, unknown> | undefined
      if (primary && 'proxyName' in primary) delete primary.proxyName
    }
    return presets as unknown as Preset[]
  } catch {
    return []
  }
}

export function save(userDataDir: string, presets: Preset[]): void {
  writeFileAtomic(storeFile(userDataDir), JSON.stringify({ presets }, null, 2))
}

let counter = 0
export function newId(): string {
  counter += 1
  return `p_${Date.now().toString(36)}_${counter}`
}

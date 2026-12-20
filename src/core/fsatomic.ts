import fs from 'node:fs'

export function writeFileAtomic(file: string, data: string | NodeJS.ArrayBufferView): void {
  const tmp = `${file}.kovatmp`
  fs.writeFileSync(tmp, data)
  for (let i = 0; i < 5; i++) {
    try {
      fs.renameSync(tmp, file)
      return
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (i + 1))
    }
  }
  try {
    fs.unlinkSync(tmp)
  } catch {}
  fs.writeFileSync(file, data)
}

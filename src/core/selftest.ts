import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import k from './kovaaks'
import * as p from './progress'
import * as h from './history'
import * as c from './clipper'
import * as comp from './companion'
import type { PrimarySettings, SnipeEntry, Threshold, WeaponSettings } from '../shared/types'

assert.ok(k.validUi('{"windowPositionSettings":[{"windowName":"FPS","position":{"x":0,"y":1.5}}],"windowScaleSettings":[]}'))
assert.ok(!k.validUi('[]'), 'not an object')

assert.deepEqual(
  k.sanitizePreset({
    weapon: { CrosshairFile: '..\\..\\evil.png', BodyHitSound: '\\\\host\\share\\x', Junk: '1', CrosshairScale: '1.5' },
    primary: {
      floatSettings: { XSens: { nested: 1 }, YSens: 0.3 },
      integerSettings: { DPI: -5 },
      stringSettings: { KillConfirmedSound: 'Pop1', SpawnSound: 'a\nb' },
      vectorSettings: { WallColor: { x: 0.5, y: 0.5, z: 0.5 }, FloorColor: { x: 'a' } },
    },
    proxyName: 'x',
  }),
  {
    weapon: { CrosshairScale: '1.5' },
    primary: {
      floatSettings: { YSens: 0.3 },
      stringSettings: { KillConfirmedSound: 'Pop1' },
      vectorSettings: { WallColor: { x: 0.5, y: 0.5, z: 0.5 } },
    },
  }
)
assert.equal(k.sanitizePreset({ weapon: { Junk: 1 } }), null, 'nothing usable')
assert.deepEqual(
  k.sanitizePreset({
    weapon: { SensScale: 'Quake/Source', OverrideSensScaleString: 'Rainbow 6: Siege', BodyHitSound: 'a/b' },
    primary: { stringSettings: { SensScaleString: 'cm/360', KillConfirmedSound: 'C:\\x', CurrentThemeName: '3 AM' } },
  }),
  {
    weapon: { SensScale: 'Quake/Source', OverrideSensScaleString: 'Rainbow 6: Siege' },
    primary: { stringSettings: { SensScaleString: 'cm/360', CurrentThemeName: '3 AM' } },
  }
)
assert.ok(!k.validUi('{"windowPositionSettings":[{"windowName":"FPS","position":{"x":null,"y":0}}]}'), 'no position')
assert.ok(!k.validUi('{"windowScaleSettings":[{"windowName":"FPS","scale":0}]}'), 'zero scale')
assert.ok(!k.validUi('not json'))
assert.ok(!k.validUi('null'), 'null parses but carries nothing')
assert.ok(!k.validUi('{'.repeat(600 * 1024)))
console.log('UI.json validation: ok')

{
  const w: WeaponSettings = {}
  const pr: PrimarySettings = {}
  k.setSensPick(w, pr, 52, 'cm/360')
  assert.equal(pr.floatSettings?.XSens, 52)
  assert.equal(pr.floatSettings?.YSens, 52)
  assert.equal(pr.stringSettings?.SensScaleString, 'cm/360')
  assert.equal(w.HorizontalSens, '52')
  assert.equal(w.VerticalSens, '52')
  assert.equal(w.OverrideSensScaleString, 'cm/360')
  assert.equal(w.OverrideSens, 'false')
  assert.ok(!('SensScale' in w))

  const w3: WeaponSettings = { OverrideSens: 'true' }
  k.setSensPick(w3, {}, 40, 'cm/360')
  assert.equal(w3.OverrideSens, 'false')

  const w2: WeaponSettings = {}
  const pr2: PrimarySettings = {}
  k.setSensPick(w2, pr2, 30, '')
  assert.equal(w2.HorizontalSens, '30')
  assert.equal(pr2.floatSettings?.XSens, 30)
  assert.ok(!('OverrideSensScaleString' in w2))

  assert.equal(k.sensScaleOf({ stringSettings: { SensScaleString: 'in/360' } }, null), 'in/360')
  assert.equal(k.sensScaleOf({}, { primary: { stringSettings: { SensScaleString: 'Valorant' } } }), 'Valorant')
  assert.equal(k.sensScaleOf(null, null), '')
  console.log('sens picks: ok')
}

{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kova-selftest-'))
  const sg = path.join(root, 'Saved', 'SaveGames')
  fs.mkdirSync(sg, { recursive: true })
  const file = path.join(sg, 'weaponsettings.ini')
  const write = (s: string) => fs.writeFileSync(file, s)

  write('\uFEFFCrosshairFile=global.png\nHorizontalSens=52.0\nOverrideSens=false\n')
  assert.equal(k.readWeapon(root).CrosshairFile, 'global.png')

  write(
    '\uFEFFCrosshairFile=global.png\nHorizontalSens=52.0\nOverrideSens=false\n\n' +
      '[pistol]\nUseDefaults=false\nCrosshairFile=section.png\nHorizontalSens=999.0\n'
  )
  assert.equal(k.readWeapon(root).CrosshairFile, 'global.png')
  assert.equal(k.readWeapon(root).HorizontalSens, '52.0')
  const rawContent = fs.readFileSync(file, 'utf8')
  const secBefore = rawContent.slice(rawContent.indexOf('[pistol]'))
  assert.equal(k.applyWeapon(root, { CrosshairFile: 'new.png' }), true)
  const after = fs.readFileSync(file, 'utf8')
  assert.ok(after.startsWith('\uFEFF'))
  assert.equal(after.slice(after.indexOf('[pistol]')), secBefore)
  assert.equal(k.readWeapon(root).CrosshairFile, 'new.png')
  assert.equal(k.applyWeapon(root, { CrosshairFile: 'new.png' }), false)

  write('\uFEFFCrosshairFile=odd[1].png\n\n[pistol]\nCrosshairFile=b.png\n')
  assert.equal(k.readWeapon(root).CrosshairFile, 'odd[1].png')

  fs.rmSync(root, { recursive: true, force: true })
  console.log('weaponsettings sections + BOM: ok')
}

{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kova-selftest-'))
  const sg = path.join(root, 'Saved', 'SaveGames')
  fs.mkdirSync(path.join(sg, 'Themes'), { recursive: true })
  fs.writeFileSync(path.join(sg, 'weaponsettings.ini'), '\uFEFFCrosshairFile=dot.png\n')

  const themeX = { WallColor: [0.1, 0.1, 0.1] }
  const themeA = { WallColor: [0.9, 0, 0] }
  const primaryOf = (theme: Record<string, number[]>, name: string): PrimarySettings => ({
    stringSettings: { CurrentThemeName: name },
    floatSettings: { XSens: 0.5 },
    integerSettings: { DPI: 3200 },
    vectorSettings: theme,
  })
  const PREFIX: Record<string, string> = {
    stringSettings: 'EStringSettingId',
    floatSettings: 'EFloatSettingId',
    integerSettings: 'EIntegerSettingId',
    vectorSettings: 'EVectorSettingId',
  }
  const writeSettings = (primary: PrimarySettings) => {
    const out: Record<string, Record<string, unknown>> = {}
    for (const [section, fields] of Object.entries(primary)) {
      out[section] = {}
      for (const [name, val] of Object.entries(fields as Record<string, unknown>))
        out[section][`${PREFIX[section]}::${name}`] = val
    }
    fs.writeFileSync(path.join(sg, 'PrimaryUserSettings.json'), JSON.stringify(out, null, '\t'))
  }

  const presetX = primaryOf(themeX, 'X')
  const presetA = primaryOf(themeA, 'A')
  writeSettings(primaryOf(themeX, '!KovaPreset - X'))
  k.writeProxyTheme(root, presetA, '!KovaPreset - X')
  assert.ok(k.proxyThemeSelected(root))
  assert.equal(k.primaryDiffers(root, presetX), true)
  assert.equal(k.primaryDiffers(root, presetA), false)
  const sensBump = JSON.parse(JSON.stringify(presetA)) as PrimarySettings
  sensBump.floatSettings!.XSens = 0.9
  assert.equal(k.primaryDiffers(root, sensBump), true)
  writeSettings(primaryOf(themeX, 'SomeRealTheme'))
  assert.equal(k.primaryDiffers(root, presetX), false)
  assert.equal(k.primaryDiffers(root, presetA), true)
  fs.rmSync(path.join(sg, 'Themes', '!KovaPreset.json'))
  writeSettings(primaryOf(themeX, '!KovaPreset - X'))
  assert.equal(k.primaryDiffers(root, presetX), false)

  fs.rmSync(root, { recursive: true, force: true })
  console.log('primaryDiffers vs proxy theme: ok')
}

{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kova-roundtrip-'))
  fs.mkdirSync(path.join(root, 'Saved', 'SaveGames', 'Themes'), { recursive: true })

  const primary: PrimarySettings = {
    stringSettings: { WallMaterial: 'Concrete', CeilingMaterial: 'Metal' },
    floatSettings: { FloorRoughness: 0.42, EnemyGlowUpHeadOnLookAt: 1.5, EnemyMetalic: 0.25 },
    integerSettings: { SkyPreset: 3, CloudCover: 1 },
    booleanSettings: { SolidSkyColor: true, OverrideEnemyBodyColor: false },
    vectorSettings: { RampColor: [0.2, 0.4, 0.6], EnemyBodyColorOnHit: [1, 0, 0] },
    colorSettings: { SkyColor: { R: 0.1, G: 0.2, B: 0.3, A: 1 } },
  }
  k.writeProxyTheme(root, primary, '!KovaPreset - RoundTrip')
  const back = k.readProxyPrimary(root)!
  for (const [section, fields] of Object.entries(primary))
    for (const [name, val] of Object.entries(fields as Record<string, unknown>))
      assert.deepEqual((back[section] as Record<string, unknown>)?.[name], val, `${section}.${name} survives`)
  assert.equal(back.stringSettings?.CurrentThemeName, '!KovaPreset - RoundTrip')

  fs.rmSync(root, { recursive: true, force: true })
  console.log('theme round trip: ok')
}

{
  const p1 = k.statsFileScenario('VT Pasu Advanced S5 - Challenge - 2026.07.29-19.05.28 Stats.csv')!
  assert.equal(p1.scenario, 'VT Pasu Advanced S5')
  assert.equal(p1.ts, new Date(2026, 6, 29, 19, 5, 28).getTime())
  const p2 = k.statsFileScenario('A - B - Challenge - 2026.01.02-03.04.05 Stats.csv')!
  assert.equal(p2.scenario, 'A - B')
  const p3 = k.statsFileScenario('1wall6targets TE - Challenge Start - 2024.03.01-12.30.45.csv')!
  assert.equal(p3.scenario, '1wall6targets TE')
  assert.equal(p3.ts, new Date(2024, 2, 1, 12, 30, 45).getTime())
  assert.equal(k.statsFileScenario('not a stats file.csv'), null)
  assert.equal(k.statsFileScenario('A - Challenge - 2024.03.01-12.30.45 Stats.txt'), null)
  console.log('stats-CSV parsing: ok')
}

{
  const i32 = (n: number) => {
    const b = Buffer.alloc(4)
    b.writeInt32LE(n)
    return b
  }
  const fstr = (s: string) => Buffer.concat([i32(s.length + 1), Buffer.from(s + '\0', 'latin1')])
  const fstr16 = (s: string) => Buffer.concat([i32(-(s.length + 1)), Buffer.from(s + '\0', 'utf16le')])
  const sav = (value: Buffer, type = 'StrProperty') =>
    Buffer.concat([
      Buffer.from('GVAS\x02\x00junk', 'latin1'),
      fstr('ScenarioName'),
      fstr(type),
      Buffer.alloc(8),
      Buffer.from([0]),
      value,
      fstr('NextProperty'),
    ])

  assert.equal(k.sessionScenarioFromBuffer(sav(fstr('VT Pasu Novice S5'))), 'VT Pasu Novice S5')
  assert.equal(k.sessionScenarioFromBuffer(sav(fstr16('Gauntlet Ä'))), 'Gauntlet Ä')
  assert.equal(k.sessionScenarioFromBuffer(sav(fstr('x'), 'IntProperty')), null)
  assert.equal(k.sessionScenarioFromBuffer(Buffer.from('nothing to see here')), null)
  assert.equal(k.sessionScenarioFromBuffer(sav(fstr('VT Pasu Novice S5')).subarray(0, 70)), null)
  assert.equal(k.sessionScenarioFromBuffer(sav(i32(5000))), null)

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kova-session-'))
  const sg = path.join(root, 'Saved', 'SaveGames')
  fs.mkdirSync(sg, { recursive: true })
  const realLocal = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = path.join(root, 'Local')
  try {
    assert.equal(k.currentScenario(root), null)
    fs.writeFileSync(path.join(sg, 'session.sav'), sav(fstr('1wall6targets TE')))
    assert.equal(k.currentScenario(root), '1wall6targets TE')
  } finally {
    if (realLocal === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = realLocal
  }
  fs.rmSync(root, { recursive: true, force: true })
  console.log('session.sav scenario: ok')
}

{
  assert.ok(Math.abs(p.normCdf(0) - 0.5) < 1e-6)
  assert.ok(Math.abs(p.normCdf(1.96) - 0.975) < 1e-3)
  assert.equal(p.rankUpOdds([900, 910, 920], 930), null)
  const runs = [860, 870, 880, 875, 865, 890, 872, 868]
  const odds = p.rankUpOdds(runs, 930)!
  assert.ok(odds > 0 && odds < 0.05)
  assert.ok(p.rankUpOdds(runs, 860)! > 0.8)

  const th: Threshold[] = [
    { rank: 'Platinum', score: 770, color: '#2FCFC2' },
    { rank: 'Diamond', score: 850, color: '#B9F2FF' },
    { rank: 'Jade', score: 930, color: '#85FA85' },
    { rank: 'Master', score: 980, color: '#EC44CA' },
  ]
  const local = new Map([['vt pasu intermediate s5', runs.map((score, i) => ({ score, ts: i }))]])
  const [row] = p.buildProgress([{ name: 'VT Pasu Intermediate S5', thresholds: th, best: 896 }], local)
  assert.equal(row.best, 896)
  assert.equal(row.rank?.name, 'Diamond')
  assert.equal(row.next?.name, 'Jade')
  assert.equal(row.toNext, 34)
  assert.ok(Math.abs(row.pct - (896 - 850) / 80) < 1e-9)
  const [fresh] = p.buildProgress([{ name: 'VT Pasu Intermediate S5', thresholds: th, best: 850 }], local)
  assert.equal(fresh.best, 890)
  const [none] = p.buildProgress([{ name: 'Unplayed', thresholds: th, best: null }], new Map())
  assert.equal(none.rank, null)
  assert.equal(none.next?.name, 'Platinum')
  assert.equal(none.odds, null)

  const stubNext = { name: 'Next', score: 1, color: null }
  assert.deepEqual(
    p.pickSession([
      { name: 'a', next: stubNext, odds: 0.05 },
      { name: 'b', next: stubNext, odds: 0.3 },
      { name: 'c', next: null, odds: null },
      { name: 'd', next: stubNext, odds: 0.001 },
    ]),
    ['b', 'a']
  )
  assert.equal(p.rankUpFrom(th, 896, 934)?.rank, 'Jade')
  assert.equal(p.rankUpFrom(th, 896, 920), null)
  assert.equal(p.rankUpFrom(th, null, 800)?.rank, 'Platinum')

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kova-progress-'))
  const stats = path.join(root, 'stats')
  fs.mkdirSync(stats)
  fs.writeFileSync(
    path.join(stats, 'VT Pasu Intermediate S5 - Challenge - 2026.10.14-20.00.00 Stats.csv'),
    'Kill #,Timestamp\n\nScore:,912.5\nHit Count:,80\n'
  )
  fs.writeFileSync(path.join(stats, 'Other Scenario - Challenge - 2026.10.14-20.05.00 Stats.csv'), 'Score:,1\n')
  const got = p.localRuns(root, ['VT Pasu Intermediate S5'])
  assert.deepEqual([...got.keys()], ['vt pasu intermediate s5'])
  assert.equal(got.get('vt pasu intermediate s5')![0].score, 912.5)
  fs.rmSync(root, { recursive: true, force: true })
  console.log('rank progress: ok')
}

{
  const at = (y: number, mo: number, d: number, hh: number, mm: number) => new Date(y, mo - 1, d, hh, mm).getTime()
  const run = (scenario: string, ts: number, score: number, durMin = 1): p.StatsRun => ({
    scenario,
    ts,
    score,
    hits: 9,
    misses: 1,
    durationMs: durMin * 60000,
  })
  const runs = [
    run('Pasu', at(2026, 7, 28, 19, 0), 880),
    run('Pasu', at(2026, 7, 28, 19, 2), 900),
    run('Pasu', at(2026, 7, 28, 19, 4), 890),
    run('Popcorn', at(2026, 7, 28, 21, 0), 700),
    run('Pasu', at(2026, 7, 30, 18, 0), 934),
  ]
  const th = new Map<string, Threshold[]>([
    [
      'pasu',
      [
        { rank: 'Diamond', score: 850 },
        { rank: 'Jade', score: 930 },
      ],
    ],
  ])
  const days = h.buildHistory(runs, th)
  assert.deepEqual(
    days.map((d) => d.key),
    ['2026-07-30', '2026-07-28']
  )
  const d28 = days[1]
  assert.equal(d28.runs, 4)
  assert.equal(d28.sessions, 2)
  assert.equal(d28.pbCount, 1)
  assert.deepEqual(d28.pbs, [{ scenario: 'Pasu', score: 900, gain: 20, rankUp: null }])
  assert.equal(d28.playMs, 4 * 60000)
  assert.equal(d28.played[0].scenario, 'Pasu')
  assert.ok(Math.abs(d28.played[0].acc! - 0.9) < 1e-9)
  assert.deepEqual(days[0].rankUps, [{ scenario: 'Pasu', rank: 'Jade', color: null }])
  assert.equal(days[0].pbs[0].gain, 34)
  const years = h.yearsOf(days)
  assert.deepEqual(
    years.map((y) => [y.year, y.runs, y.days, y.pbs]),
    [[2026, 5, 2, 2]]
  )
  const end = at(2026, 7, 29, 0, 0) + 30000
  assert.equal(p.runDurationMs('Challenge Start:,23:59:00.000\n', end), 90000)
  assert.equal(p.runDurationMs('no such row', end), null)
  console.log('session history: ok')
}

{
  const run = {
    scenario: 'VT Pasu Intermediate S5',
    ts: new Date(2026, 6, 28, 20, 41, 5).getTime(),
    score: 934,
    durationMs: 60000,
  }
  assert.deepEqual(c.clipReason('pb', run, 896, null), { why: 'pb', gain: 38 })
  assert.equal(c.clipReason('pb', run, null, null), null)
  assert.deepEqual(c.clipReason('pb', run, null, null, true), { why: 'pb', gain: null })
  assert.equal(c.clipReason('pb', run, 940, null), null)
  assert.equal(c.clipReason('rankup', run, 896, null), null)
  const ru = c.clipReason('rankup', run, 896, 'Jade')
  assert.equal(ru?.why === 'rankup' && ru.rank, 'Jade')
  assert.equal(c.clipReason('every', run, 999, null)?.why, 'run')
  {
    const start = 1000
    const earlier = [
      { ts: 500, score: 950 },
      { ts: 1000, score: 900 },
      { ts: 1500, score: 880 },
    ]
    assert.equal(c.sessionBest(earlier, start), 900, 'runs from before the session do not count')
    assert.equal(c.sessionBest(earlier, 2000), null, 'no run yet this session')
    assert.equal(c.sessionBest(earlier, null), null, 'session start unknown')
    assert.deepEqual(c.clipReason('session', run, 950, null, false, 900), { why: 'session', gain: 34 })
    assert.deepEqual(c.clipReason('session', run, 920, null, false, 900), { why: 'pb', gain: 14 }, 'a PB stays a PB')
    assert.equal(c.clipReason('session', run, 950, null, false, 934), null, 'a tie is not a new high')
    assert.equal(c.clipReason('session', run, 950, null, false, null), null, 'the first run only sets the bar')
    assert.equal(c.clipReason('pb', run, 950, null, false, 900), null, 'PB mode ignores session highs')
  }
  {
    const pb = (scenario: string, at: number, kind: 'pb' | 'rankup' | 'run' = 'pb', score?: number) => ({
      file: `${scenario}-${at}`,
      scenario,
      at,
      kind,
      ...(score !== undefined ? { score } : {}),
    })
    const list = [pb('Gridshot', 50), pb('gridshot', 150), pb('Gridshot', 160, 'rankup'), pb('Other', 170), pb('Gridshot', 180, 'run')]
    assert.deepEqual(
      c.replacedClips(list, pb('GRIDSHOT', 200), 100).map((x) => x.file),
      ['gridshot-150']
    )
    assert.deepEqual(c.replacedClips(list, pb('Gridshot', 200, 'rankup'), 100), [])

    // Out-of-order PB completion: lower score must never replace higher score
    const high = { file: 'Gridshot-high.mp4', scenario: 'Gridshot', at: 150, kind: 'pb' as const, score: 1000 }
    const low = { file: 'Gridshot-low.mp4', scenario: 'Gridshot', at: 200, kind: 'pb' as const, score: 950 }
    assert.deepEqual(c.replacedClips([high], low, 100), [])
    assert.equal(c.supersededByBetterPb([high], low, 100), true)
    assert.deepEqual(
      c.replacedClips([low], high, 100).map((x) => x.file),
      ['Gridshot-low.mp4']
    )
    assert.equal(c.supersededByBetterPb([low], high, 100), false)
  }
  assert.equal(
    c.clipPath('D:\\Clips', run, '.mkv'),
    path.join('D:\\Clips', 'VT Pasu Intermediate S5', 'VT Pasu Intermediate S5 - 934 - 2026-07-28 20.41.05.mkv')
  )
  assert.equal(c.safeName('a<b>:c?*. '), 'abc')
  assert.equal(c.safeName('CON'), '_CON')
  assert.equal(c.trimFromEndS(run, run.ts + 3000), 66)
  assert.equal(c.trimFromEndS({ ...run, durationMs: null }, run.ts), null)
  assert.equal(
    c.obsAuth(
      'supersecretpassword',
      'lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=',
      '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY='
    ),
    '1Ct943GAT+6YQUUX47Ia/ncufilbe6+oD6lY+5kaCu4='
  )
  console.log('autoclipper: ok')
}

{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kova-sync-'))
  const sg = path.join(root, 'Saved', 'SaveGames')
  fs.mkdirSync(path.join(sg, 'Themes'), { recursive: true })
  fs.writeFileSync(
    path.join(sg, 'weaponsettings.ini'),
    '\uFEFFCrosshairFile=ZeeqPlus2.png\r\nCrosshairScale=1.0\r\nBodyHitSound=Porphyr2.ogg\r\nShootSoundCooldown=0.05\r\nHitSoundCooldown=0.03\r\n[Rifle]\r\nHitSoundCooldown=9\r\n'
  )
  fs.writeFileSync(
    path.join(sg, 'PrimaryUserSettings.json'),
    JSON.stringify({
      stringSettings: {
        'EStringSettingId::CurrentThemeName': '!KovaPreset - Old',
        'EStringSettingId::SensScaleString': 'cm/360',
        'EStringSettingId::FILMSCustomFOV': 'hML',
        'EStringSettingId::FOVScaleString': 'Overwatch',
      },
      floatSettings: { 'EFloatSettingId::XSens': 37, 'EFloatSettingId::FOV': 103 },
      integerSettings: { 'EIntegerSettingId::DPI': 3200 },
    })
  )
  k.writeProxyTheme(root, { vectorSettings: { WallColor: [0.1, 0.1, 0.1] } }, '!KovaPreset - Misery')
  assert.deepEqual(comp.setupPayload(root), {
    dpi: 3200,
    sens: 37,
    sensScale: 'cm/360',
    fov: 103,
    fovScale: 'Overwatch',
    theme: 'Misery',
    crosshair: 'ZeeqPlus2',
    crosshairScale: 1,
    hitSound: 'Porphyr2',
    soundCooldown: 0.03,
  })
  assert.equal(comp.setupPayload(root, '!KovaPreset - Dusk').theme, 'Dusk')
  assert.equal(comp.scanKey({ 'EFloatSettingId::FOVOther': 1 }, /^FOV$/i), null)
  assert.equal(comp.scanWeaponIni(path.join(root, 'missing'), /cooldown/i), null)
  fs.rmSync(root, { recursive: true, force: true })
  console.log('kova sync payload: ok')

  const local = new Map([['pasu', [{ score: 900 }, { score: 950 }]]])
  const snipes = comp.pickSnipes(
    [
      { id: 'a', name: 'u', username: 'u', scenario: 'Pasu', score: 960 },
      { id: 'b', name: 'u', username: 'u', scenario: 'Pasu', score: 950 },
      { id: 'c', name: 'u', username: 'u', scenario: 'Never Played', score: 1 },
      { id: 'd', name: 'u', username: 'u', scenario: 'Pasu', score: 970, yours: 980 },
      { id: 'e', name: 'u', username: 'u', scenario: 'Reinstalled', score: 200, yours: 185 },
      { id: 'f', name: 'u', username: 'u', scenario: 'Pasu', score: 990, prev: 960 },
      { id: 'g', name: 'u', username: 'u', scenario: 'Pasu', score: 990, prev: 940 },
    ],
    local
  )
  assert.deepEqual(
    snipes.map((s) => [s.id, s.mine]),
    [
      ['a', 950],
      ['e', 185],
      ['g', 950],
    ]
  )
  console.log('snipe picks: ok')

  const baseEntry = (overrides: Partial<SnipeEntry> & { id: string }): SnipeEntry => ({
    name: 'u',
    username: 'u',
    scenario: 'Pasu',
    score: 0,
    mine: 0,
    ...overrides,
  })
  const merged = comp.mergeSnipeLog(
    [baseEntry({ id: 'old' }), baseEntry({ id: 'a', score: 1 })],
    [
      Object.assign(baseEntry({ id: 'a', score: 960 }), { extra: 'dropped' }),
      baseEntry({ id: 'n', score: 5 }),
    ],
    3
  )
  assert.deepEqual(
    merged.map((x) => x.id),
    ['n', 'a', 'old']
  )
  assert.equal(merged[1].score, 960)
  assert.equal('extra' in merged[1], false)
  assert.equal(
    comp.mergeSnipeLog([baseEntry({ id: 'x' }), baseEntry({ id: 'y' })], [baseEntry({ id: 'z' })], 2).length,
    2
  )
  console.log('snipe log: ok')

  const answered = comp.markSnipedBack(
    [
      baseEntry({ id: 'a', scenario: 'Pasu', score: 940 }),
      baseEntry({ id: 'b', scenario: 'Pasu', score: 950 }),
      baseEntry({ id: 'c', scenario: 'Never Played', score: 1 }),
    ],
    local
  )
  assert.deepEqual(
    answered.map((x) => x.back ?? null),
    [950, null, null]
  )
  console.log('sniped back: ok')

  const DAY = 24 * 60 * 60 * 1000
  const now = 100 * DAY
  const th: Threshold[] = [
    { rank: 'Gold', score: 800 },
    { rank: 'Jade', score: 900 },
    { rank: 'Master', score: 1000 },
  ]
  const runs = [
    { ts: now - 50 * DAY, score: 870 },
    { ts: now - 20 * DAY, score: 850 },
    { ts: now - 10 * DAY, score: 880 },
    { ts: now - 5 * DAY, score: 910 },
  ]
  const ch = p.scenarioChart(runs, th, 30, now)
  assert.equal(ch.points.length, 3)
  assert.deepEqual(
    ch.points.map((x) => x.pb),
    [false, true, true]
  )
  assert.deepEqual(
    ch.lines.map((l) => l.name),
    ['Jade', 'Master']
  )
  assert.ok(ch.best[0][0] === 0 && ch.best.at(-1)![0] === 1)
  assert.ok(ch.points.every((x) => x.y > 0 && x.y < 1) && ch.lines.every((l) => l.y > 0 && l.y < 1))
  assert.equal(p.scenarioChart([], th, 30, now).points.length, 0)
  console.log('score graph: ok')
}

const install = k.findInstall()
console.log('install:', install || 'NOT FOUND')
if (!install) {
  console.log("\nno KovaaK's install here - pure checks passed, skipping the live ones")
  process.exit(0)
}

console.log('game running:', k.isGameRunning())

const active = k.readActive(install)
console.log('\nactive weapon (live: crosshair + combat sounds):')
console.log(JSON.stringify(active.weapon, null, 2))
console.log('\nactive theme name:', active.primary.stringSettings?.CurrentThemeName)
console.log(
  'theme fields captured:',
  Object.values(active.primary).reduce<number>((n, s) => n + Object.keys((s as Record<string, unknown>) || {}).length, 0)
)

const opts = k.listOptions(install)
console.log('\noptions available:')
console.log(`  crosshairs: ${opts.crosshairs.length}`)
console.log(`  sounds:     ${opts.sounds.length}`)
console.log(`  themes:     ${opts.themes.length}`)

const clone = JSON.parse(JSON.stringify(active)) as typeof active
clone.weapon.CrosshairFile = 'blank.png'
console.log('\nweaponDiffers vs tweaked clone:', k.weaponDiffers(install, clone.weapon))
console.log('primaryDiffers vs same snapshot:', k.primaryDiffers(install, active.primary))

const health = k.checkHealth(install, { probeWrites: false })
assert.ok(Array.isArray(health.checks) && health.checks.length)
assert.ok(['ok', 'warn', 'fail'].includes(health.status))
assert.equal(health.checks.find((x) => x.id === 'install')?.status, 'ok')
const missing = k.checkHealth(null)
assert.equal(missing.status, 'fail')
console.log('\nhealth:', health.status, '-', health.checks.map((x) => `${x.id}:${x.status}`).join(' '))

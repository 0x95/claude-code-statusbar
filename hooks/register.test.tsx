import { expect, mock, test } from 'claude-code/testing'

const NOW = 1_796_750_000 // epoch seconds
const GLINT = '#d0b4ff'
const RAINBOW = ['#eb5f57', '#f58b57', '#fac35f']

const MODE = {
  plugin: 'statusbar',
  component: 'SessionMode',
  requestId: 'mode',
  surface: 'terminal',
  props: { modes: [] },
} as const

// The mod's own status line text (model, effort, title, folder) is its data,
// so the hook draws in its place without next(e): what is beneath is left
// out on purpose, and the tests say so with keepsBeneath() false. Another
// command's text is passed on whole.
const statusLine = (text: string | null, isWorking = false, columns = 80) => ({
  plugin: 'statusbar',
  component: 'StatusLine',
  requestId: 'site:status-line',
  surface: 'terminal',
  props: { text, isManaged: false, isWorking, maxRows: 1, columns },
})

const reduced = { motion: false }
const compaction = { at: undefined as number | undefined, asked: 0 } // /autocompact
const SHARED = '/data/limits.json'
const at = (s: number) => new Date(s * 1000).toISOString()
const json = (five: unknown, seven: unknown, updated = NOW) =>
  `${JSON.stringify({ five_hour: five, seven_day: seven, updated_at: updated })}\n`

// What the session command was handed (CLAUDE_STATUSBAR), run by run, and
// how long each run takes
const handed: string[] = []
const runDelay = { ms: 0 }

const UNIX = { platform: 'macos', env: { HOME: '/home/me' } as Record<string, string> }

function engine(on: any, files: Map<string, string>, runs: string[][], host = UNIX) {
  reduced.motion = false
  compaction.at = undefined
  compaction.asked = 0
  on('env.get', (_: any, e: any) => ({ value: host.env[e.name] }))
  on('session.info', () => ({ value: { platform: host.platform } }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  const clock = mock.clock(on, { now: NOW * 1000 })
  on('fs.read', (_: any, e: any) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error('ENOENT')
    return { value: text }
  })
  on('fs.write', (_: any, e: any) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  handed.length = 0
  runDelay.ms = 0
  on('process.run', async (_: any, e: any) => {
    runs.push([...e.argv])
    const text = e.init?.env?.CLAUDE_STATUSBAR
    if (text !== undefined) {
      expect(e.init.stdin).toBe(text)
      // a slow command: what it was handed counts when it is done
      if (runDelay.ms > 0) await clock.sleep(runDelay.ms)
      handed.push(text)
    }
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('session.id', () => ({ value: 'session-1' }))
  on('session.end', (_: any, e: any) => ({ sessionId: e.sessionId }))
  on('settings.read', () => ({ value: { prefersReducedMotion: reduced.motion } }))
  on('classic.UserPromptSubmit', () => ({}))
  on('classic.Stop', () => ({}))
  // the status line's context is the one last measured
  let live: any = { window: 1_000_000 }
  on('session.measure', (_: any, e: any) => {
    if (e.context) live = e.context
    return { changed: e.changed }
  })
  on('session.usage', (_: any, e: any) => {
    if (e.breakdown) compaction.asked++
    return {
    value: {
      startedAt: 0,
      context: {
        ...live,
        ...(e.breakdown && compaction.at !== undefined && {
          breakdown: { rawMaxTokens: compaction.at, autocompactSource: 'settings' },
        }),
      },
      rateLimits: [],
      cost: { usd: 0 },
    },
    }
  })
  return clock
}

const measure = (rateLimits: unknown[], context: unknown = { window: 1_000_000 }) => ({
  context,
  rateLimits,
  changed: ['rateLimits', 'context'],
})

const REPORT = [
  { kind: 'five_hour', percentUsed: 84.4, resetsAt: at(NOW + 3600) },
  { kind: 'seven_day', percentUsed: 11, resetsAt: at(NOW + 200000) },
]

test('a report is drawn and shared with the other sessions', async ($, on) => {
  const files = new Map<string, string>()
  const runs: string[][] = []
  engine(on, files, runs)
  await ($.session as any).measure(measure(REPORT))

  expect(files.get(SHARED)).toBe(
    json({ used_percentage: 84, resets_at: NOW + 3600 }, { used_percentage: 11, resets_at: NOW + 200000 }),
  )
  expect(runs).toEqual([]) // nothing exported, nothing run

  const ui = await $.ui.mount(MODE as any)
  expect(await ui.find({ type: 'Text', text: /84%/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /━━━━━━━━━━/ })).toBeTruthy()
  const local = new Date((NOW + 200000) * 1000)
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][local.getDay()]
  expect(await ui.find({ type: 'Text', text: new RegExp(`${day} \\d\\d:\\d\\d`) })).toBeTruthy()
  await ui.unmount()
})

test(
  'exported to a file of the user, and a command run when a figure changes',
  { options: { exportFile: '~/limits.json', exportCommand: 'refresh-bar' } },
  async ($, on) => {
    const files = new Map<string, string>()
    const runs: string[][] = []
    engine(on, files, runs)

    await ($.session as any).measure(measure(REPORT))
    expect(files.get('/home/me/limits.json')).toBe(files.get(SHARED))
    expect(runs).toEqual([['/bin/sh', '-c', 'refresh-bar']])

    await ($.session as any).measure(measure(REPORT)) // the same figures
    expect(runs.length).toBe(1)
  },
)

test('a window left out keeps its last values', async ($, on) => {
  const files = new Map<string, string>([
    [SHARED, json({ used_percentage: 17, resets_at: NOW + 3600 }, { used_percentage: 11, resets_at: NOW + 200000 }, 1)],
  ])
  engine(on, files, [])
  await ($.session as any).measure(
    measure([{ kind: 'five_hour', percentUsed: 20, resetsAt: at(NOW + 3600) }]),
  )
  expect(files.get(SHARED)).toBe(
    json({ used_percentage: 20, resets_at: NOW + 3600 }, { used_percentage: 11, resets_at: NOW + 200000 }),
  )
})

test('nothing known: the engine draws the footer as it is', async ($, on) => {
  engine(on, new Map(), [])
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  const ui = await $.ui.mount(MODE as any)
  expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
  await ui.unmount()
})

// The status line hands the model and effort over, drawing nothing itself
async function feed($: any, clock: any, text: string, isWorking = false) {
  const line = await $.ui.mount(statusLine(text, isWorking) as any)
  expect(await line.keepsBeneath()).toBe(false)
  expect(await line.find({ type: 'Text' })).toBeFalsy()
  await clock.settle()
  return line
}

test('the right column: model, effort and context over the limits', async ($, on) => {
  const clock = engine(on, new Map(), [])
  await ($.session as any).measure(
    measure(
      [{ kind: 'five_hour', percentUsed: 86, resetsAt: at(NOW + 3600) }],
      { tokens: 241_700, window: 1_000_000, percent: 24 },
    ),
  )
  const line = await feed($, clock, 'Opus 5.5 (1M context)\thigh')

  const ui = await $.ui.mount(MODE as any)
  expect(await ui.find({ type: 'Text', text: /^Opus 5\.5$/ })).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /^high$/ }))?.props.color).toBe('permission')
  expect(await ui.find({ type: 'Text', text: /^242k$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^\/1m$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /86%/ })).toBeTruthy()
  const column = await ui.find({ type: 'Box' })
  expect(column?.props.flexDirection).toBe('column')
  await ui.unmount()
  await line.unmount()
})

test('the context is drawn against the window set with /autocompact', async ($, on) => {
  const clock = engine(on, new Map(), [])
  compaction.at = 400_000
  await ($.session as any).measure(measure([], { tokens: 120_000, window: 1_000_000, percent: 12 }))
  const line = await feed($, clock, 'Opus 5.5\txhigh')

  const ui = await $.ui.mount(MODE as any)
  expect(await ui.find({ type: 'Text', text: /^120k$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^\/400k$/ })).toBeTruthy()
  await ui.unmount()
  await line.unmount()
})

test(
  'startup: the compaction window is asked at the start and on a model change only',
  { options: { contextWindow: 'startup' } },
  async ($, on) => {
    const clock = engine(on, new Map(), [])
    on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
    compaction.at = 400_000
    await $.session.start({ cwd: '/', surface: null, isInteractive: false } as any)
    compaction.at = 300_000 // an /autocompact in the session: not seen yet
    const report = measure([], { tokens: 120_000, window: 1_000_000, percent: 12 })
    await ($.session as any).measure(report)
    await ($.session as any).measure(report)
    const line = await feed($, clock, 'Opus 5.5\thigh')

    let ui = await $.ui.mount(MODE as any)
    expect(await ui.find({ type: 'Text', text: /^\/400k$/ })).toBeTruthy()
    expect(compaction.asked).toBe(1)
    await ui.unmount()

    await line.redraw(statusLine('Sonnet 5.5\thigh').props as any) // /model
    await clock.settle()
    ui = await $.ui.mount(MODE as any)
    expect(await ui.find({ type: 'Text', text: /\/300k$/ })).toBeTruthy()
    expect(compaction.asked).toBe(2)
    await ui.unmount()
    await line.unmount()
  },
)

test('live: the compaction window is asked after every response', async ($, on) => {
  engine(on, new Map(), [])
  const report = measure([], { tokens: 120_000, window: 1_000_000, percent: 12 })
  await ($.session as any).measure(report)
  await ($.session as any).measure(report)
  expect(compaction.asked).toBe(2)
})

test('the model is drawn in its family colour, an unknown one grey', async ($, on) => {
  const clock = engine(on, new Map(), [])
  for (const [text, model, color] of [
    ['Opus 5.5\thigh', /^Opus 5\.5$/, '#d97757'],
    ['Fable 5.2\thigh', /^Fable 5\.2$/, '#c4553a'],
    ['Sonnet 5.5\thigh', /^Sonnet 5\.5$/, '#e3a983'],
    ['claude-haiku-5-5\t-', /^claude-haiku-5-5$/, '#e8cfb8'],
    ['Lyric 6\thigh', /^Lyric 6$/, '#c8c8c8'],
  ] as const) {
    const line = await feed($, clock, text)
    const ui = await $.ui.mount(MODE as any)
    expect((await ui.find({ type: 'Text', text: model }))?.props.color).toBe(color)
    await ui.unmount()
    await line.unmount()
  }
})

test('modelColors false: every model grey', { options: { modelColors: false } }, async ($, on) => {
  const clock = engine(on, new Map(), [])
  const line = await feed($, clock, 'Opus 5.5\thigh')
  const ui = await $.ui.mount(MODE as any)
  expect((await ui.find({ type: 'Text', text: /^Opus 5\.5$/ }))?.props.color).toBe('#c8c8c8')
  await ui.unmount()
  await line.unmount()
})

test('a model without effort, and a context not measured yet', async ($, on) => {
  const clock = engine(on, new Map(), [])
  await ($.session as any).measure(measure([], { window: 200_000 }))
  const line = await feed($, clock, 'claude-haiku-5-5\t-')

  const ui = await $.ui.mount(MODE as any)
  expect(await ui.find({ type: 'Text', text: /^claude-haiku-5-5$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^–\/200k$/ })).toBeTruthy()
  await ui.unmount()
  await line.unmount()
})

test('the session title is drawn over the hint line, the rest is read', async ($, on) => {
  const clock = engine(on, new Map(), [])
  const line = await $.ui.mount(
    statusLine('Opus 5.5\thigh\tFix the\u0007 footer   layout\t/home/me/code/app', false, 200) as any,
  )
  expect(await line.keepsBeneath()).toBe(false)
  expect(await line.find({ type: 'Text', text: /^Fix the footer layout$/ })).toBeTruthy()
  expect((await line.find({ type: 'Text', text: /^~\/code\/app$/ }))?.props.dimColor).toBe(true)
  expect(await line.find({ type: 'Text', text: /^ • $/ })).toBeTruthy()
  await clock.settle()
  const ui = await $.ui.mount(MODE as any)
  expect(await ui.find({ type: 'Text', text: /^Opus 5\.5$/ })).toBeTruthy()
  await ui.unmount()
  await line.unmount()

  const none = await $.ui.mount(statusLine('Opus 5.5\thigh\t-') as any)
  expect(await none.keepsBeneath()).toBe(false)
  expect(await none.find({ type: 'Text' })).toBeFalsy()
  await none.unmount()
})

test('the title and the folder take the room beside the right column', async ($, on) => {
  const clock = engine(on, new Map(), [])
  // nothing on the right yet: the room is the footer less a margin of 6
  await (await $.ui.mount(MODE as any)).unmount()
  await clock.settle()
  const drawn = async (text: string, columns: number) => {
    const ui = await $.ui.mount(statusLine(`Opus 5.5\thigh\t${text}`, false, columns) as any)
    expect(await ui.keepsBeneath()).toBe(false)
    const all = (await ui.find({ type: 'Text' }))?.text
    await ui.unmount()
    return all
  }
  const deep = 'Title\t/home/me/Development/.config/projects/statusbar'
  expect(await drawn(deep, 200)).toBe('Title • ~/Development/.config/projects/statusbar')
  // 30 to fill: the folders between cut to a letter
  expect(await drawn(deep, 36)).toBe('Title • ~/D/.c/p/statusbar')
  // 22: only the last folder
  expect(await drawn(deep, 28)).toBe('Title • …/statusbar')
  expect(await drawn('-\t/srv/app', 40)).toBe('/srv/app')
  expect(await drawn('word '.repeat(20), 40)).toBe(`${'word '.repeat(6)}wor…`)
})

for (const [options, drawn] of [
  [{ showTitle: false }, '~/code/app'],
  [{ showFolder: false }, 'Fix it'],
  [{ showTitle: false, showFolder: false }, undefined],
] as const) {
  test(`${JSON.stringify(options)}: ${drawn ?? 'nothing'} on the left`, { options }, async ($, on) => {
    engine(on, new Map(), [])
    const ui = await $.ui.mount(statusLine('Opus 5.5\thigh\tFix it\t/home/me/code/app', false, 200) as any)
    expect(await ui.keepsBeneath()).toBe(false)
    expect((await ui.find({ type: 'Text' }))?.text).toBe(drawn)
    await ui.unmount()
  })
}

test("another command's status line is drawn as Claude Code draws it", async ($, on) => {
  engine(on, new Map(), [])
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{`engine: ${e.props.text}`}</Text>
  })
  for (const text of ['main · 3 files', 'Opus 5.5\tultra', null]) {
    const ui = await $.ui.mount(statusLine(text) as any)
    expect(await ui.find({ type: 'Text', text: /^engine: / })).toBeTruthy()
    await ui.unmount()
  }
})

test('xhigh: the glint sweeps while a turn runs and stands at rest', async ($, on) => {
  const clock = engine(on, new Map(), [])
  const color = async (ui: any, ch: string) =>
    (await ui.find({ type: 'Text', text: new RegExp(`^${ch}$`) }))?.props.color

  const line = await feed($, clock, 'Opus 5.5\txhigh', true)
  const ui = await $.ui.mount(MODE as any)
  await clock.advance(200) // tick 2: the glint on "i"
  expect(await color(ui, 'i')).toBe(GLINT)
  await clock.advance(100) // tick 3: on "g"
  expect(await color(ui, 'i')).toBe('autoAccept')
  expect(await color(ui, 'g')).toBe(GLINT)

  await line.redraw(statusLine('Opus 5.5\txhigh', false).props as any) // the turn ended
  await clock.advance(500)
  for (const ch of ['x', 'i', 'g']) expect(await color(ui, ch)).toBe('autoAccept')
  await ui.unmount()
  await line.unmount()
})

test('max: rainbow letters that move only while a turn runs', async ($, on) => {
  const clock = engine(on, new Map(), [])
  const m = async (ui: any) => (await ui.find({ type: 'Text', text: /^m$/ }))?.props.color

  const line = await feed($, clock, 'Opus 5.5\tmax')
  const ui = await $.ui.mount(MODE as any)
  expect(await m(ui)).toBe(RAINBOW[0])
  await clock.advance(300)
  expect(await m(ui)).toBe(RAINBOW[0])

  await line.redraw(statusLine('Opus 5.5\tmax', true).props as any) // a turn started
  await clock.advance(100)
  expect(await m(ui)).toBe(RAINBOW[1])
  await clock.advance(100)
  expect(await m(ui)).toBe(RAINBOW[2])
  await ui.unmount()
  await line.unmount()
})

test('with reduced motion the effort stands still', async ($, on) => {
  const clock = engine(on, new Map(), [])
  reduced.motion = true

  const line = await feed($, clock, 'Opus 5.5\tmax', true)
  const ui = await $.ui.mount(MODE as any)
  await clock.advance(500)
  expect((await ui.find({ type: 'Text', text: /^m$/ }))?.props.color).toBe(RAINBOW[0])
  await ui.unmount()
  await line.unmount()
})

test("another session's report is taken up from the shared file", async ($, on) => {
  const files = new Map<string, string>([
    [SHARED, json({ used_percentage: 17, resets_at: NOW + 3600 }, null)],
  ])
  engine(on, files, [])
  let mtime = 1
  on('fs.stat', () => ({ value: { kind: 'file', size: 30, mtimeMs: mtime, isLink: false } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false } as any)

  files.set(SHARED, json({ used_percentage: 55, resets_at: NOW + 3600 }, null))
  mtime = 2
  await $.session.start({ cwd: '/', surface: null, isInteractive: false } as any)

  const ui = await $.ui.mount(MODE as any)
  expect(await ui.find({ type: 'Text', text: / 55%/ })).toBeTruthy()
  await ui.unmount()
})

// The reset after each bar: 5h in 1 h, 7d in 2 d 7 h 33 m 20 s
const resets = async (_: any, ui: any) => {
  const all = await ui.findAll({ type: 'Text', text: /^ {2}\S/ })
  return all.map((t: any) => t.text.trim())
}
const clockAt = (s: number, withDay: boolean) => {
  const d = new Date(s * 1000)
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return withDay ? `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${time}` : time
}

for (const [resetTime, drawn] of [
  [undefined, [`${clockAt(NOW + 3600, false)} (1h00m)`, `${clockAt(NOW + 200000, true)} (2d07h)`]],
  ['clock', [clockAt(NOW + 3600, false), clockAt(NOW + 200000, true)]],
  ['countdown', ['1h00m', '2d07h']],
  ['none', []],
] as const) {
  test(
    `resetTime ${resetTime ?? 'default'}: ${drawn.join(', ') || 'nothing'} after the bars`,
    { options: resetTime === undefined ? {} : { resetTime } },
    async ($, on) => {
      engine(on, new Map(), [])
      await ($.session as any).measure(measure(REPORT))
      const ui = await $.ui.mount(MODE as any)
      expect(await resets($, ui)).toEqual(drawn)
      await ui.unmount()
    },
  )
}

test('the countdown moves on the minute, and a reset window shows 0%', async ($, on) => {
  const clock = engine(on, new Map(), [])
  on('fs.stat', () => ({ value: { kind: 'file', size: 30, mtimeMs: 1, isLink: false } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: true } as any)
  await ($.session as any).measure(
    measure([{ kind: 'five_hour', percentUsed: 40, resetsAt: at(NOW + 3600) }]),
  )
  const ui = await $.ui.mount(MODE as any)
  expect(await resets($, ui)).toEqual([`${clockAt(NOW + 3600, false)} (1h00m)`])

  await clock.advance(40_000) // NOW is 20 s past a minute: 59 m 20 s left
  expect(await resets($, ui)).toEqual([`${clockAt(NOW + 3600, false)} (1h00m)`])
  await clock.advance(60_000) // 58 m 20 s
  expect(await resets($, ui)).toEqual([`${clockAt(NOW + 3600, false)} (59m)`])

  await clock.advance(3540_000) // the first minute past the reset
  expect(await resets($, ui)).toEqual([])
  expect(await ui.find({ type: 'Text', text: / 0%/ })).toBeTruthy()
  await ui.unmount()
})

test(
  'on Windows: the command runs in PowerShell, ~ is the user profile',
  { options: { exportFile: '~/limits.json', exportCommand: 'refresh-bar' } },
  async ($, on) => {
    const files = new Map<string, string>()
    const runs: string[][] = []
    engine(on, files, runs, { platform: 'windows', env: { USERPROFILE: 'C:\\Users\\me' } })
    await ($.session as any).measure(measure(REPORT))
    // the test host is no Windows: there the path is absolute, here under the cwd
    const written = [...files.keys()].find(path => path.endsWith('C:\\Users\\me/limits.json'))
    expect(written && files.get(written)).toBe(files.get(SHARED))
    expect(runs).toEqual([['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', 'refresh-bar']])
  },
)

test('on Windows: the folder is shortened at its backslashes', async ($, on) => {
  const clock = engine(on, new Map(), [], { platform: 'windows', env: { USERPROFILE: 'C:\\Users\\Me' } })
  await (await $.ui.mount(MODE as any)).unmount() // nothing on the right
  await clock.settle()
  const drawn = async (columns: number) => {
    const line = 'Opus 5.5\thigh\tTitle\tC:\\Users\\me\\Development\\.config\\projects\\statusbar'
    const ui = await $.ui.mount(statusLine(line, false, columns) as any)
    expect(await ui.keepsBeneath()).toBe(false)
    const text = (await ui.find({ type: 'Text' }))?.text
    await ui.unmount()
    return text
  }
  expect(await drawn(200)).toBe('Title • ~\\Development\\.config\\projects\\statusbar')
  expect(await drawn(36)).toBe('Title • ~\\D\\.c\\p\\statusbar')
  expect(await drawn(28)).toBe('Title • …\\statusbar')
})

test('after a /resume the state starts over, and the footer fills it in again', async ($, on) => {
  const files = new Map([[SHARED, json({ used_percentage: 17, resets_at: NOW + 3600 }, null)]])
  const clock = engine(on, files, [])
  on('fs.stat', () => ({ value: { kind: 'file', size: 30, mtimeMs: 1, isLink: false } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  // A /resume: the mod's values read as never written (at their versions, so
  // writes still land), and no session.start fires
  const wiped = new Set<string>()
  on('state.get', async (_: any, e: any, next: any) => {
    const got = await next(e)
    return e.plugin === 'statusbar' && wiped.has(e.key) ? { value: { version: got.value.version } } : got
  })
  on('state.set', (_: any, e: any, next: any) => {
    wiped.delete(e.key)
    return next(e)
  })
  const drawn = async () => {
    const ui = await $.ui.mount(MODE as any)
    await clock.settle()
    const texts = await Promise.all(
      [/^Opus 5\.5$/, /^high$/, /^120k$/, / 17%/].map(async text => !!(await ui.find({ type: 'Text', text }))),
    )
    await ui.unmount()
    return texts
  }

  await $.session.start({ cwd: '/', surface: null, isInteractive: false } as any)
  await ($.session as any).measure(measure([], { tokens: 120_000, window: 1_000_000, percent: 12 }))
  let line = await feed($, clock, 'Opus 5.5\thigh')
  expect(await drawn()).toEqual([true, true, true, true])
  await line.unmount()

  for (const key of ['limits', 'context', 'status', 'seeded']) wiped.add(key)
  line = await feed($, clock, 'Opus 5.5\thigh') // the same text as before
  expect(await drawn()).toEqual([true, true, true, true])
  await line.unmount()
})

test('a narrow terminal: the rows give up parts rather than wrap', async ($, on) => {
  const clock = engine(on, new Map(), [])
  await ($.session as any).measure(
    measure(REPORT, { tokens: 241_700, window: 1_000_000, percent: 24 }),
  )
  const line = await feed($, clock, 'Opus 5.5\thigh')
  // the default mode, "⏸ manual mode on" (16) and no hint: the title's 20
  // columns are the left's
  await prompted($, 'default')
  const at = async (columns: number) => {
    const ui = await $.ui.mount({ ...MODE, viewport: { columns, rows: 40 } } as any)
    const texts: string[] = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text)
    await ui.unmount()
    const has = (re: RegExp) => texts.some(t => re.test(t))
    return {
      bar: texts.filter(t => /^━+$/.test(t)).join('').length / 2,
      resets: texts.filter(t => /^ {2}\S/.test(t)).map(t => t.trim()),
      week: has(/^11%$|^ 11%$/),
      effort: has(/^high$/),
      context: has(/^242k$/),
      window: has(/^\/1m$/),
    }
  }
  // the whole right column fits
  expect(await at(120)).toMatchObject({
    bar: 10,
    resets: [`${clockAt(NOW + 3600, false)} (1h00m)`, `${clockAt(NOW + 200000, true)} (2d07h)`],
    week: true,
    window: true,
  })
  // countdowns alone, half bars
  expect(await at(70)).toMatchObject({ bar: 5, resets: ['1h00m', '2d07h'], week: true, window: true })
  // percentages alone; the context without its window
  expect(await at(45)).toMatchObject({ bar: 0, resets: [], week: true, effort: true, context: true, window: false })
  // the 5h alone; the model alone
  expect(await at(30)).toMatchObject({ bar: 0, week: false, effort: false, context: false })
  await line.unmount()
})

// The hint line under the prompt; its text leaves out the mode's label
const promptHint = ($: any, hint: string, isWorking = false) =>
  $.ui.mount({
    plugin: 'statusbar',
    component: 'PromptHint',
    requestId: 'hint',
    surface: 'terminal',
    props: { isDraft: false, isWorking, hint },
  })
const prompted = (
  $: any,
  permission_mode: string,
  agent_id?: string,
) => $.classic.UserPromptSubmit({ prompt: 'hi', permission_mode, ...(agent_id && { agent_id }) })
// How many reset times the right column draws, the terminal this wide
const resetsAt = async ($: any, columns: number) => {
  const ui = await $.ui.mount({ ...MODE, viewport: { columns, rows: 40 } })
  const texts: string[] = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text)
  await ui.unmount()
  return texts.filter(t => /^ {2}\S/.test(t)).length
}

test('the right column takes only the room the hint line leaves', async ($, on) => {
  const clock = engine(on, new Map(), [])
  await ($.session as any).measure(measure(REPORT))
  // drawn as "⏵⏵ auto mode on (shift+tab to cycle)": 15 + 1 + 20
  const hint = await promptHint($, '(shift+tab to cycle)')
  expect(await hint.keepsBeneath()).toBe(true)
  await prompted($, 'auto')
  await clock.settle()
  // 82 columns: 36 the hint line's, 5 the padding and the gap; 41 left, the
  // bars halved, the countdowns alone (41 wide)
  const ui = await $.ui.mount({ ...MODE, viewport: { columns: 82, rows: 40 } } as any)
  const texts: string[] = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text)
  expect(texts.filter(t => /^━+$/.test(t)).join('').length).toBe(10)
  expect(texts.filter(t => /^ {2}\S/.test(t)).map(t => t.trim())).toEqual(['1h00m', '2d07h'])
  await ui.unmount()
  // a column less: the reset times go
  expect(await resetsAt($, 81)).toBe(0)
  await hint.unmount()
})

test('while a turn runs: "esc to interrupt" follows the mode after " · "', async ($, on) => {
  const clock = engine(on, new Map(), [])
  await ($.session as any).measure(measure(REPORT))
  // drawn as "⏵⏵ auto mode on · esc to interrupt": 15 + 3 + 16
  const hint = await promptHint($, 'esc to interrupt', true)
  await prompted($, 'auto')
  await clock.settle()
  // 34 + 5 + 41 = 80 columns: the countdowns fit, a column less they go
  expect(await resetsAt($, 80)).toBe(2)
  expect(await resetsAt($, 79)).toBe(0)
  await hint.unmount()
})

test("the mode's label: the longest until the main thread names the mode", async ($, on) => {
  const clock = engine(on, new Map(), [])
  await ($.session as any).measure(measure(REPORT))
  const hint = await promptHint($, '(shift+tab to cycle)')
  await clock.settle()
  // no prompt yet: "⏵⏵ bypass permissions on" (24) + 21, 91 columns wanted
  expect(await resetsAt($, 91)).toBe(2)
  expect(await resetsAt($, 90)).toBe(0)
  // a subagent's mode is not the session's
  await prompted($, 'auto', 'agent-1')
  expect(await resetsAt($, 90)).toBe(0)
  // the end of a turn names it: "⏵⏵ auto mode on" (15), 82 wanted
  await ($ as any).classic.Stop({ stop_hook_active: false, permission_mode: 'auto' })
  expect(await resetsAt($, 82)).toBe(2)
  // a mode not known (a later one): the longest again
  await prompted($, 'toString')
  expect(await resetsAt($, 90)).toBe(0)
  await hint.unmount()
})

test("the title is drawn again when the right column's width changes", async ($, on) => {
  const clock = engine(on, new Map(), [])
  await (await $.ui.mount(MODE as any)).unmount()
  await clock.settle()
  const line = await $.ui.mount(
    statusLine('Opus 5.5\thigh\tA long session title here\t/srv/app', false, 77) as any,
  )
  expect(await line.keepsBeneath()).toBe(false)
  const drawn = async () => (await line.find({ type: 'Text' }))?.text ?? ''
  expect(await drawn()).toBe('A long session title here • /srv/app')
  // the whole limits row: 71 columns, 12 left; the title and the folder at
  // their shortest
  await ($.session as any).measure(measure(REPORT))
  const ui = await $.ui.mount({ ...MODE, viewport: { columns: 120, rows: 40 } } as any)
  await clock.settle()
  expect(await drawn()).toBe('A long… • /s/app')
  await ui.unmount()
  await line.unmount()
})

test('a plan without the 5h limit: the week stays in the narrowest terminal', async ($, on) => {
  engine(on, new Map(), [])
  await ($.session as any).measure(measure([REPORT[1]]))
  const ui = await $.ui.mount({ ...MODE, viewport: { columns: 30, rows: 40 } } as any)
  expect(await ui.find({ type: 'Text', text: /^7d $/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^11%$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^5h $/ })).toBeFalsy()
  await ui.unmount()
})

// The session export: what the footer shows, handed to a command
const FEED = 'Opus 5.5\thigh\tFix it\t/home/me/code/app'
// past the session export's 25 ms
const SOON = 50
const handedJson = () => handed.map(t => (t === '' ? '' : JSON.parse(t)))
const fed = async ($: any, clock: any, text: string) => {
  const line = await $.ui.mount(statusLine(text) as any)
  expect(await line.keepsBeneath()).toBe(false)
  await clock.settle()
  return line
}

test(
  'the session command is handed what the footer shows, once per change',
  { options: { sessionCommand: 'show-it' } },
  async ($, on) => {
    const runs: string[][] = []
    const clock = engine(on, new Map(), runs)
    on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: '/', surface: null, isInteractive: true } as any)
    const line = await fed($, clock, FEED)
    await ($ as any).classic.UserPromptSubmit({ prompt: 'hi', permission_mode: 'auto' })
    await clock.advance(SOON)
    const before = handed.length
    // one response: its context and its limits go in one run
    await ($.session as any).measure(measure(REPORT, { tokens: 241_700, window: 1_000_000 }))
    await clock.advance(SOON)
    expect(handed.length).toBe(before + 1)
    expect(runs.at(-1)).toEqual(['/bin/sh', '-c', 'show-it'])
    expect(handedJson().at(-1)).toEqual({
      v: 1,
      session: 'session-1',
      model: 'Opus 5.5',
      effort: 'high',
      mode: 'auto',
      title: 'Fix it',
      folder: '/home/me/code/app',
      context: { tokens: 241_700, window: 1_000_000 },
      five_hour: { used_percentage: 84, resets_at: NOW + 3600 },
      seven_day: { used_percentage: 11, resets_at: NOW + 200000 },
    })
    const after = handed.length

    // the same figures: nothing run
    await ($.session as any).measure(measure(REPORT, { tokens: 241_700, window: 1_000_000 }))
    await clock.advance(SOON)
    expect(handed.length).toBe(after)

    // another effort: run at once, with it
    await line.unmount()
    const again = await fed($, clock, FEED.replace('high', 'max'))
    await clock.advance(SOON)
    expect(handed.length).toBe(after + 1)
    expect(handedJson().at(-1).effort).toBe('max')

    // the session ends: handed nothing, for its reader to clear
    await ($.session as any).end({ reason: 'prompt_input_exit', sessionId: 'session-1' })
    expect(handed.at(-1)).toBe('')
    await again.unmount()
  },
)

test(
  'a non-interactive session (claude -p) never runs the session command',
  { options: { sessionCommand: 'show-it' } },
  async ($, on) => {
    const runs: string[][] = []
    const clock = engine(on, new Map(), runs)
    on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: '/', surface: null, isInteractive: false } as any)
    const line = await fed($, clock, FEED)
    await ($ as any).classic.UserPromptSubmit({ prompt: 'hi', permission_mode: 'default' })
    await ($.session as any).measure(measure(REPORT, { tokens: 66_456, window: 200_000 }))
    await clock.advance(SOON)
    await ($.session as any).end({ reason: 'other', sessionId: 'session-1' })
    expect(handed).toEqual([])
    expect(runs.filter(r => r.includes('show-it'))).toEqual([])
    await line.unmount()
  },
)

test(
  'what the status line read before the session started is handed over at the start',
  { options: { sessionCommand: 'show-it' } },
  async ($, on) => {
    const clock = engine(on, new Map(), [])
    on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
    // drawn before session.start: not handed over yet
    const line = await fed($, clock, FEED)
    await clock.advance(SOON)
    expect(handed).toEqual([])
    await $.session.start({ cwd: '/', surface: null, isInteractive: true } as any)
    await clock.advance(SOON)
    expect(handed.length).toBe(1)
    expect(handedJson()[0]).toMatchObject({ model: 'Opus 5.5', effort: 'high', title: 'Fix it' })
    await line.unmount()
  },
)

test(
  "the session's end goes last: after a run still going, never before",
  { options: { sessionCommand: 'show-it' } },
  async ($, on) => {
    const clock = engine(on, new Map(), [])
    on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: '/', surface: null, isInteractive: true } as any)
    runDelay.ms = 1000
    const line = await fed($, clock, FEED)
    await clock.advance(SOON) // its first run starts, and takes a second
    expect(handed).toEqual([])
    const ending = ($.session as any).end({ reason: 'prompt_input_exit', sessionId: 'session-1' })
    await clock.advance(2000)
    await ending
    expect(handed.length).toBe(2)
    expect(handed.at(-1)).toBe('')
    await line.unmount()
  },
)

test(
  'a change queued as the session ends is dropped',
  { options: { sessionCommand: 'show-it' } },
  async ($, on) => {
    const clock = engine(on, new Map(), [])
    on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: '/', surface: null, isInteractive: true } as any)
    const line = await fed($, clock, FEED)
    await clock.advance(SOON)
    // a turn ends, and the session with it before its change goes out
    await ($ as any).classic.Stop({ stop_hook_active: false, permission_mode: 'plan' })
    await ($.session as any).end({ reason: 'prompt_input_exit', sessionId: 'session-1' })
    await clock.advance(SOON)
    expect(handed.at(-1)).toBe('')
    expect(handedJson().filter(h => h !== '' && h.mode === 'plan')).toEqual([])
    await line.unmount()
  },
)

test('no session command: nothing run', async ($, on) => {
  const runs: string[][] = []
  const clock = engine(on, new Map(), runs)
  const line = await fed($, clock, FEED)
  await ($.session as any).measure(measure(REPORT))
  await clock.advance(SOON)
  expect(runs).toEqual([])
  await line.unmount()
})

// Hidden, the status line's row is answered with an empty Box, the API's
// way to hide it (gone outside fullscreen; in fullscreen Claude Code keeps a
// command's row, blank), and the text is still read for the export
test(
  'footer hidden: an empty status line row, its text still handed over',
  { options: { footer: 'hidden', sessionCommand: 'show-it' } },
  async ($, on) => {
    const clock = engine(on, new Map(), [])
    on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: '/', surface: null, isInteractive: true } as any)
    const line = await $.ui.mount(statusLine(FEED) as any)
    expect(await line.keepsBeneath()).toBe(false)
    const drawn = (await line.find({ type: 'Box' })) as any
    expect(drawn?.children ?? []).toEqual([])
    expect(await line.findAll({ type: 'Text' })).toEqual([])
    await clock.advance(SOON)
    expect(handedJson().at(-1)).toMatchObject({
      model: 'Opus 5.5',
      effort: 'high',
      title: 'Fix it',
      folder: '/home/me/code/app',
    })
    await line.unmount()
  },
)

// The footer left to what the session command feeds: the option, or the
// environment over it
for (const [name, options, env, isHidden] of [
  ['the option', { footer: 'hidden' }, {}, true],
  ['the environment', {}, { CLAUDE_STATUSBAR_FOOTER: 'hidden' }, true],
  ['the environment over the option', { footer: 'hidden' }, { CLAUDE_STATUSBAR_FOOTER: 'shown' }, false],
] as const) {
  test(`footer ${isHidden ? 'hidden' : 'shown'} by ${name}`, { options }, async ($, on) => {
    const clock = engine(on, new Map(), [], { platform: 'macos', env: { HOME: '/home/me', ...env } })
    const line = await $.ui.mount(statusLine(FEED) as any)
    expect(await line.keepsBeneath()).toBe(false)
    await clock.settle()
    await ($.session as any).measure(measure(REPORT))
    const ui = await $.ui.mount(MODE as any)
    const ours = async () => [
      ...((await line.findAll({ type: 'Text' })) as any[]),
      ...((await ui.findAll({ type: 'Text' })) as any[]),
    ]
    if (isHidden) expect(await ours()).toEqual([])
    else expect((await ours()).length).toBeGreaterThan(0)
    await ui.unmount()
    await line.unmount()
  })
}

import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { ContextFill, Limits, Status, Window } from '../types'

// Fills the empty footer: the session's title on the left, two rows on the
// right:
//
//   Fix footer layout • ~/.config/sketchybar        Opus 5.5 xhigh   242k/400k
//   ⏵⏵ auto mode on   5h ━━━━━━━━━━ 17%  19:02   7d ━━━━━━━━━━ 11%  Fri 10:00
//
// The title and the folder are drawn in the status line's row, over the hint
// line, a bullet between them. The two
// rows are drawn at the `SessionMode` site, the footer's right column, which
// stands beside the status line's row and the hint line, top-aligned.
//
// The model and its effort come from the status line, the one place Claude
// Code hands out the session's effort before a request (the mod API has no
// such read). It reruns the status line command the moment the effort, the
// model or the mode changes, and after each response, passing it the level
// the next request will carry. The command (see the README) prints
// "Opus 5.5<TAB>xhigh<TAB>Fix footer layout<TAB>/Users/me/project": the
// effort "-" for a model without one, the session's title ("-" for none), the
// one the terminal's tab shows: its /rename name, else the title Claude Code
// gave it, and the folder the session works in (rerun on /cd too). The mod
// draws only the title and the folder there; any other output is drawn as
// Claude Code would. Shorter outputs (no folder, no title) are read too.
//
// The context fill and the limits are Claude Code's own measurements
// (`session.measure`), pushed with no process started; the fill is drawn
// against the window compaction starts at. The limits are the
// account's: every session writes the last report to a file in the plugin's
// data folder, and an idle session takes up what the others reported within
// a minute. The same JSON can be exported to a file of the user's and a
// command run when a figure changes (options `exportFile`, `exportCommand`).
//
// Everything the footer shows can also be handed to a command of the user's
// whenever it changes (option `sessionCommand`, see "Session export"), and
// the footer left to whatever that command feeds (option `footer`, or
// CLAUDE_STATUSBAR_FOOTER in the environment).
//
// Cost: one `jq` per status line run (Claude Code's schedule, debounced by
// 300 ms); a stat of the shared file once a minute in an interactive session;
// the export command only when a figure changes; the session command only
// when what it is handed changes, one run at a time. The effort's animation
// ticks every 100 ms only while a turn runs at xhigh or max, and redraws the
// footer's right only when a letter changes colour.

const limits = atom({ plugin: 'statusbar', key: 'limits' } as const, null)
const context = atom({ plugin: 'statusbar', key: 'context' } as const, null)
const status = atom({ plugin: 'statusbar', key: 'status' } as const, null)
const frame = atom({ plugin: 'statusbar', key: 'frame' } as const, -1)
const minute = atom({ plugin: 'statusbar', key: 'minute' } as const, 0)
const seeded = atom({ plugin: 'statusbar', key: 'seeded' } as const, false)
const hint = atom({ plugin: 'statusbar', key: 'hint' } as const, 0)
const mode = atom({ plugin: 'statusbar', key: 'mode' } as const, null)
const right = atom({ plugin: 'statusbar', key: 'right' } as const, 64)
const place = atom({ plugin: 'statusbar', key: 'place' } as const, null)

// ---------------------------------------------------------------------------
// Model and effort

type Line = Status & { title: string | null; folder: string | null }

// One line of the person's or a model's words: no control characters
const oneLine = (text: string) =>
  text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
const orNull = (text: string) => (text === '' || text === '-' ? null : text)

// "Opus 5.5\txhigh\tFix footer layout\t/Users/me/project" -> the model, its
// effort, the session's title and folder; null for any other output
// (another command's), which Claude Code then draws as it is
function parseStatus(text: string | null): Line | null {
  const m =
    text === null
      ? null
      : /^([^\t\n]+)\t(low|medium|high|xhigh|max|-)(?:\t([^\t\n]*)(?:\t([^\t\n]*))?)?$/.exec(
          text,
        )
  if (m === null) return null
  const [, name = '', level = '-', title = '-', folder = '-'] = m
  return {
    // "Opus 5.5 (1M context)": the window is drawn beside it
    model: name.replace(/\s*\([^)]*context\)$/i, '').trim(),
    effort: level === '-' ? null : level,
    title: orNull(oneLine(title)),
    folder: orNull(oneLine(folder)),
  }
}

// Cut to `max` characters, with an ellipsis
function clip(text: string, max: number): string {
  const chars = [...text]
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('').trimEnd()}…`
}

// "/Users/me/.config/sketchybar" -> "~/.config/sketchybar"; past `max`, the
// folders between the first and the last cut to their first letter
// ("~/D/C/claude-code-statusbar"), then only the last ("…/claude-code-statusbar")
function shortPath(path: string, home: string | null, max: number): string {
  // "C:\Users\me\code" on Windows: its separator, and no case in its names
  const sep = path.includes('\\') && !path.includes('/') ? '\\' : '/'
  const fold = (text: string) => (sep === '\\' ? text.toLowerCase() : text)
  const isHome =
    home !== null && home !== '' && (fold(path) === fold(home) || fold(path).startsWith(fold(`${home}${sep}`)))
  const tilde = isHome ? `~${path.slice(home.length)}` : path
  if ([...tilde].length <= max) return tilde
  const parts = tilde.split(sep)
  if (parts.length > 2) {
    const short = parts
      .map((part, i) =>
        i === 0 || i === parts.length - 1 ? part : [...part].slice(0, part.startsWith('.') ? 2 : 1).join(''),
      )
      .join(sep)
    if ([...short].length <= max) return short
  }
  return clip(`…${sep}${parts[parts.length - 1] ?? tilde}`, max)
}

// HOME, or on Windows (where it is mostly unset) USERPROFILE
let homeDir: Promise<string | null> | undefined
const homeOf = ($: Engine) =>
  (homeDir ??= (async () =>
    (await $.env.get('HOME').catch(() => undefined)) ||
    (await $.env.get('USERPROFILE').catch(() => undefined)) ||
    null)())

// The command line exportCommand runs in: sh, or PowerShell on Windows
let shellOf: Promise<readonly string[]> | undefined
const shell = ($: Engine) =>
  (shellOf ??= $.session.info().then(
    info =>
      info.platform === 'windows'
        ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command']
        : ['/bin/sh', '-c'],
    () => ['/bin/sh', '-c'],
  ))

const GAP = '   '
// Between the title and the folder
const SEP = ' • '
// The title and the folder take what the footer's right column (the `right`
// atom) leaves beside them, less a margin: the footer's padding and the gap
// between its two sides (5), and one to spare
const MARGIN = 6
const width = (text: string) => [...text].length

// The model's name in its family's shade of Claude's clay, pale to deep with
// the tier; a family not listed here (a new one) stays grey
const PLAIN = '#c8c8c8'
const MODEL_COLOR: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bhaiku\b/i, '#e8cfb8'], // sand
  [/\bsonnet\b/i, '#e3a983'], // peach
  [/\bopus\b/i, '#d97757'], // clay
  [/\bfable\b/i, '#c4553a'], // terracotta
]
// Option `modelColors`: false draws every model grey
let isModelColored = true
// Options `showTitle`, `showFolder`: false leaves either out of the left
let isTitleShown = true
let isFolderShown = true
const modelColor = (model: string) =>
  (isModelColored ? MODEL_COLOR.find(([family]) => family.test(model))?.[1] : undefined) ?? PLAIN

// The effort label as the /effort picker draws a chosen level: low, medium
// and high in a theme colour; xhigh in autoAccept with a lighter glint
// sweeping across it; max in rainbow letters that move. The two animations
// run only while a turn runs and stand still at rest or with
// prefersReducedMotion on.
const FRAME_MS = 100 // the picker's step
const EFFORT_COLOR: Record<string, string> = {
  low: 'warning',
  medium: 'success',
  high: 'permission',
}
const GLINT = '#d0b4ff' // autoAcceptShimmer, the same in every theme
const RAINBOW = [
  '#eb5f57', '#f58b57', '#fac35f', '#91c882', '#82aadc', '#9b82c8', '#c882b4',
]
const isAnimated = (effort: string | null): effort is string =>
  effort === 'xhigh' || effort === 'max'

// The animation's picture at tick `t`: for max the rainbow's shift, for xhigh
// the letter under the glint, -1 while it is past the word (four ticks that
// look the same). Only a change of picture is written.
function frameOf(effort: string, t: number): number {
  if (effort === 'max') return t % RAINBOW.length
  const at = t % (effort.length + 4)
  return at < effort.length ? at : -1
}

let ticker: { cancel: () => void } | null = null
let isTickerWanted = false
let animatedEffort = ''
let writtenFrame = Number.NaN
// A turn whose end never came (it should always come) stops animating anyway
const ANIMATION_CAP_MS = 30 * 60 * 1000

function stopTicker($: Engine): void {
  isTickerWanted = false
  ticker?.cancel()
  ticker = null
  // back to the picture at rest; written after the drawing that stops it
  if (writtenFrame !== -1) {
    writtenFrame = -1
    $.clock.after(0, () => void update($, frame, () => -1))
  }
}

// Runs the ticker while a turn runs at an animated level. Called on each
// drawing of the status line, which Claude Code draws again when a turn
// starts or ends and when the effort changes.
function syncTicker($: Engine, effort: string | null, isWorking: boolean): void {
  if (!isWorking || !isAnimated(effort)) {
    stopTicker($)
    return
  }
  animatedEffort = effort
  if (isTickerWanted) return
  isTickerWanted = true
  void $.settings
    .read({ key: 'prefersReducedMotion' })
    .catch(() => undefined)
    .then(reduced => {
      if (!isTickerWanted || ticker !== null || reduced === true) return
      let tick = 0
      ticker = $.clock.every(FRAME_MS, () => {
        if (++tick * FRAME_MS > ANIMATION_CAP_MS) {
          stopTicker($)
          return
        }
        const next = frameOf(animatedEffort, tick)
        if (next === writtenFrame) return
        writtenFrame = next
        void update($, frame, () => next)
      })
    })
}

// ---------------------------------------------------------------------------
// Context

// 241700 -> "242k", 1000000 -> "1m", 1500000 -> "1.5m"
function compact(n: number): string {
  const k = Math.round(n / 1000)
  if (k < 1000) return n < 1000 ? String(n) : `${k}k`
  return `${+(n / 1_000_000).toFixed(1)}m`
}

// The window compaction starts at: the model's, or the smaller one set with
// /autocompact. Only the context breakdown has it; its local estimate
// ('summary', no token-count API call) took 7-11 ms at 120k tokens.
// Option `contextWindow`: "live" (default) asks after every response,
// "startup" when the session starts and when the model changes, so an
// /autocompact in between shows after a restart or /reload-plugins.
let isLiveWindow = true
// The answer last asked: tokens, null for none (the model's own window),
// undefined until asked (or when the asking failed)
let compactAt: number | null | undefined

async function askCompaction($: Engine): Promise<void> {
  const usage = await $.session.usage({ breakdown: 'summary' }).catch(() => null)
  const breakdown = usage?.context.breakdown
  if (breakdown === undefined) {
    compactAt = undefined
    return
  }
  const at = breakdown.rawMaxTokens
  compactAt = typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : null
}

async function setContext(
  $: Engine,
  measured: { tokens?: number; window: number },
): Promise<void> {
  if (isLiveWindow || compactAt === undefined) await askCompaction($)
  const fill: ContextFill = {
    tokens: measured.tokens ?? null,
    window: compactAt != null && compactAt < measured.window ? compactAt : measured.window,
  }
  const old = await read($, context)
  if (old?.tokens === fill.tokens && old.window === fill.window) return
  await update($, context, () => fill)
  queueSession($)
}

// The context as the status line has it now (no measuring: 0-1 ms)
async function refreshContext($: Engine): Promise<void> {
  const now = await $.session.usage().catch(() => null)
  if (now !== null) await setContext($, now.context)
}

// ---------------------------------------------------------------------------
// Limits: the shared file and the export
//
// {"five_hour":{"used_percentage":17,"resets_at":1796766000},
//  "seven_day":{"used_percentage":11,"resets_at":1797159600},
//  "updated_at":1796750000}
// (epoch seconds; a window never reported is null). Rewritten on every
// report, so its mtime says when the last one came.

const SHARED = 'limits.json' // in the plugin's data folder
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const BAR = 10
const TRACK = '#3a3a3a' // the unused part of the bar

// Grey (#6c6c6c) at 0% up to white (#ffffff) at 100%
function shade(used: number): string {
  const t = Math.min(1, Math.max(0, used / 100))
  const v = Math.round(0x6c + (0xff - 0x6c) * t)
  const hex = v.toString(16).padStart(2, '0')
  return `#${hex}${hex}${hex}`
}

// "19:02", or "Fri 10:00" with the day, in local time
function clockLabel(epoch: number, withDay: boolean): string {
  const d = new Date(epoch * 1000)
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return withDay ? `${DAYS[d.getDay()]} ${time}` : time
}

// How long until then, in whole minutes rounded up: "2d07h", "2h14m", "9m"
function countdownLabel(seconds: number): string {
  const total = Math.max(1, Math.ceil(seconds / 60))
  const days = Math.floor(total / 1440)
  const hours = Math.floor((total % 1440) / 60)
  const minutes = total % 60
  if (days > 0) return `${days}d${String(hours).padStart(2, '0')}h`
  if (hours > 0) return `${hours}h${String(minutes).padStart(2, '0')}m`
  return `${minutes}m`
}

// What follows a bar: "19:02 (2h14m)", one of the two, or nothing
type ResetShown = 'both' | 'clock' | 'countdown' | 'none'
let resetShown: ResetShown = 'both'
const isCountdownShown = () => resetShown === 'both' || resetShown === 'countdown'

function resetLabel(
  epoch: number,
  withDay: boolean,
  now: number,
  shown: ResetShown = resetShown,
): string | null {
  switch (shown) {
    case 'none':
      return null
    case 'clock':
      return clockLabel(epoch, withDay)
    case 'countdown':
      return countdownLabel(epoch - now)
    default:
      return `${clockLabel(epoch, withDay)} (${countdownLabel(epoch - now)})`
  }
}

// A narrow terminal: the right column gives up parts, one step at a time.
// The footer is a wrapping row (2 columns of padding each side, 1 between
// its two sides), the title and the hint line on its left: a right column
// wider than what they leave is pushed under them whole (two rows become
// four). The left keeps the hint line's width and at least LEFT_ROOM columns
// for the title.
const LEFT_ROOM = 20
const FOOTER_PAD = 2 * 2 + 1

// The hint line opens with the permission mode's label, which the PromptHint
// site leaves out of its text: a symbol, the mode's name and "on", as Claude
// Code (2.1, in English) draws them. A mode not known yet (before the first
// prompt) or not listed is given the longest, so the right column never
// counts on room the line may take.
const MODE_LABEL = new Map([
  ['default', '⏸ manual mode on'],
  ['plan', '⏸ plan mode on'],
  ['acceptEdits', '⏵⏵ accept edits on'],
  ['auto', '⏵⏵ auto mode on'],
  ['dontAsk', "⏵⏵ don't ask on"],
  ['bypassPermissions', '⏵⏵ bypass permissions on'],
])
const LONGEST_LABEL = Math.max(...[...MODE_LABEL.values()].map(width))
const labelWidth = (permission: string | null) => {
  const label = permission === null ? undefined : MODE_LABEL.get(permission)
  return label === undefined ? LONGEST_LABEL : width(label)
}

// What the hint line's text adds after the mode's label: Claude Code puts a
// part in parentheses ("(shift+tab to cycle)") after a space, any other
// after " · " ("esc to interrupt"); a hook's tail after a space
function hintWidth(text: string, tail: string | undefined): number {
  const drawn = width(text) + (tail ? 1 + width(tail) : 0)
  if (drawn === 0) return 0
  return (text.startsWith('(') ? 1 : 3) + drawn
}

// The mode, from a classic hook's input: the main thread's alone
async function keepMode($: Engine, e: { permission_mode?: string; agent_id?: string }): Promise<void> {
  const permission = e.permission_mode
  if (e.agent_id !== undefined || typeof permission !== 'string') return
  if (permission === (await read($, mode))) return
  await update($, mode, () => permission)
  queueSession($)
}

// The widths each side of the footer draws by, kept for the other side's
// next drawing; a drawing writes no state: after it
async function keepHintWidth($: Engine, drawn: number): Promise<void> {
  if (drawn !== (await read($, hint))) $.clock.after(0, () => void update($, hint, () => drawn))
}
async function keepRightWidth($: Engine, drawn: number): Promise<void> {
  if (drawn !== (await read($, right))) $.clock.after(0, () => void update($, right, () => drawn))
}
type BottomFit = { bar: number; reset: ResetShown; isWeekShown: boolean }
// "19:02 (2h14m)" shortened to the countdown (or the clock, if only it is
// shown), then the bars halved, then no reset times, no bars, the 5h alone
const bottomFits = (): BottomFit[] => {
  const short: ResetShown = resetShown === 'both' ? 'countdown' : resetShown
  return [
    { bar: BAR, reset: resetShown, isWeekShown: true },
    { bar: BAR, reset: short, isWeekShown: true },
    { bar: BAR / 2, reset: short, isWeekShown: true },
    { bar: BAR / 2, reset: 'none', isWeekShown: true },
    { bar: 0, reset: 'none', isWeekShown: true },
    { bar: 0, reset: 'none', isWeekShown: false },
  ]
}
type TopFit = { context: 'whole' | 'used' | 'none'; isEffortShown: boolean }
// "242k/400k" shortened to "242k", then no context, then the model alone
const TOP_FITS: readonly TopFit[] = [
  { context: 'whole', isEffortShown: true },
  { context: 'used', isEffortShown: true },
  { context: 'none', isEffortShown: true },
  { context: 'none', isEffortShown: false },
]

// The countdowns move once a minute, on the minute: one redraw of the
// footer's right, only in a session that shows them
const MINUTE_MS = 60 * 1000
let isMinuteTicking = false

async function startMinuteTick($: Engine): Promise<void> {
  if (isMinuteTicking || !isCountdownShown()) return
  isMinuteTicking = true
  const tick = () => void update($, minute, n => n + 1)
  const now = await $.clock.now()
  $.clock.after(MINUTE_MS - (now % MINUTE_MS), () => {
    tick()
    $.clock.every(MINUTE_MS, tick)
  })
}

type Options = {
  exportFile: string
  exportCommand: string
  contextWindow: string
  modelColors: boolean
  showTitle: boolean
  showFolder: boolean
  resetTime: string
  sessionCommand: string
  footer: string
}

function windowOfJson(value: unknown): Window | null {
  if (value === null || typeof value !== 'object') return null
  const { used_percentage: used, resets_at: resetsAt } = value as Record<string, unknown>
  // the file is input (another process may write it): only finite figures
  if (typeof used !== 'number' || !Number.isFinite(used)) return null
  return {
    used: Math.min(100, Math.max(0, Math.round(used))),
    resetsAt: typeof resetsAt === 'number' && Number.isFinite(resetsAt) ? resetsAt : null,
  }
}

function parseLimits(text: string): Limits | null {
  try {
    const json = JSON.parse(text) as Record<string, unknown>
    const fiveHour = windowOfJson(json.five_hour)
    const sevenDay = windowOfJson(json.seven_day)
    return fiveHour === null && sevenDay === null ? null : { fiveHour, sevenDay }
  } catch {
    return null
  }
}

function limitsJson(l: Limits, now: number): string {
  const w = (x: Window | null) =>
    x === null ? null : { used_percentage: x.used, resets_at: x.resetsAt }
  return JSON.stringify({ five_hour: w(l.fiveHour), seven_day: w(l.sevenDay), updated_at: now })
}

const sameWindow = (a: Window | null, b: Window | null) =>
  a === null || b === null ? a === b : a.used === b.used && a.resetsAt === b.resetsAt
const sameLimits = (a: Limits | null, b: Limits | null) =>
  a === null || b === null
    ? a === b
    : sameWindow(a.fiveHour, b.fiveHour) && sameWindow(a.sevenDay, b.sevenDay)

async function readText($: Engine, path: string): Promise<string> {
  try {
    return await $.fs.read(path)
  } catch {
    return ''
  }
}

// Paths worked out once per load
let sharedPath: Promise<string | null> | undefined
function sharedFile($: Engine): Promise<string | null> {
  sharedPath ??= $.process
    .hookEnv()
    .then(env => (env.CLAUDE_PLUGIN_DATA ? `${env.CLAUDE_PLUGIN_DATA}/${SHARED}` : null))
    .catch(() => null)
  return sharedPath
}

async function expand($: Engine, path: string): Promise<string | null> {
  const trimmed = path.trim()
  if (trimmed === '') return null
  if (!trimmed.startsWith('~/') && !trimmed.startsWith('~\\')) return trimmed
  const home = await homeOf($)
  return home ? `${home}${trimmed.slice(1)}` : null
}

// Take up what another session reported: a stat of one small file, read only
// when it changed
let sharedSeenMtime = 0
const SHARED_CHECK_MS = 60 * 1000

async function refreshFromShared($: Engine): Promise<void> {
  const path = await sharedFile($)
  if (path === null) return
  const stat = await $.fs.stat(path).catch(() => null)
  if (stat === null || stat.mtimeMs === sharedSeenMtime) return
  sharedSeenMtime = stat.mtimeMs
  const fresh = parseLimits(await readText($, path))
  if (fresh === null || sameLimits(await read($, limits), fresh)) return
  await update($, limits, () => fresh)
  queueSession($)
}

// What a session starts with: the last known limits until its first report,
// and the context its transcript left. On session.start, and again whenever
// the state is found empty: it is the session's, and starts over on a
// /resume or /clear, where no session.start fires.
async function seed($: Engine): Promise<void> {
  await update($, seeded, () => true)
  compactAt = undefined
  await refreshContext($)
  sharedSeenMtime = 0
  await refreshFromShared($)
}

let isSeeding = false
async function seedIfEmpty($: Engine): Promise<void> {
  if (isSeeding || (await read($, seeded))) return
  isSeeding = true
  // a drawing writes no state: after it
  $.clock.after(0, () => void seed($).finally(() => (isSeeding = false)))
}

// ---------------------------------------------------------------------------
// Session export: what the footer shows, for anything else to show
//
// {"v":1,"session":"…","model":"Opus 5.5","effort":"xhigh","mode":"auto",
//  "title":"Fix footer layout","folder":"/Users/me/project",
//  "context":{"tokens":241700,"window":400000},
//  "five_hour":{"used_percentage":17,"resets_at":1796766000},
//  "seven_day":{"used_percentage":11,"resets_at":1797159600}}
//
// (a part not known yet is null). Option `sessionCommand` runs in sh (or
// PowerShell) with it in CLAUDE_STATUSBAR and on its standard input, in the
// environment Claude Code runs in, whenever it changes: SESSION_DELAY_MS
// after the change, so that a response's context and limits go in one run,
// one run at a time, and never twice with the same text. When the session
// ends it runs once more with CLAUDE_STATUSBAR empty, for its reader to
// clear what it shows. Only an interactive session runs it: a `claude -p`
// started from one inherits its environment, and would overwrite what the
// interactive one handed over.

const SESSION_DELAY_MS = 25
let sessionCommand = ''
// Set by session.start (once per process, and on every reload of the mod);
// until then nothing is handed over
let isInteractiveSession = false

async function sessionJson($: Engine): Promise<string> {
  const shown = await read($, status)
  const placed = await read($, place)
  const fill = await read($, context)
  const current = await read($, limits)
  const w = (x: Window | null | undefined) =>
    x == null ? null : { used_percentage: x.used, resets_at: x.resetsAt }
  return JSON.stringify({
    v: 1,
    session: await $.session.id().catch(() => null),
    model: shown?.model ?? null,
    effort: shown?.effort ?? null,
    mode: await read($, mode),
    title: placed?.title ?? null,
    folder: placed?.folder ?? null,
    context: fill === null ? null : { tokens: fill.tokens, window: fill.window },
    five_hour: w(current?.fiveHour),
    seven_day: w(current?.sevenDay),
  })
}

// The text the command was last handed and took (exit code 0). Runs go one
// after another, in the order they were asked for, so the empty text of a
// session's end is never overtaken by an earlier one still running.
let sessionSent: string | undefined
let sessionRuns: Promise<void> = Promise.resolve()
// Bumped when a session ends: a change queued before it is dropped
let sessionEpoch = 0
let isSessionQueued = false

function handOver($: Engine, textOf: () => Promise<string>, timeoutMs = 5000): Promise<void> {
  sessionRuns = sessionRuns.then(async () => {
    const text = await textOf()
    // the end's empty text only clears what was handed over
    if (text === sessionSent || (text === '' && sessionSent === undefined)) return
    const argv = [...(await shell($)), sessionCommand]
    const done = await $.process
      .run(argv, { env: { CLAUDE_STATUSBAR: text }, stdin: text, timeoutMs })
      .catch(() => null)
    if (done?.exitCode === 0) sessionSent = text
  })
  return sessionRuns
}

// After a change to anything the export holds: the text is made when its run
// comes, so it is the latest
function queueSession($: Engine): void {
  if (sessionCommand === '' || !isInteractiveSession || isSessionQueued) return
  isSessionQueued = true
  const epoch = sessionEpoch
  $.clock.after(SESSION_DELAY_MS, () => {
    if (epoch !== sessionEpoch) return
    isSessionQueued = false
    void handOver($, () => sessionJson($))
  })
}

async function endSession($: Engine): Promise<void> {
  sessionEpoch++
  isSessionQueued = false
  if (sessionCommand === '' || !isInteractiveSession) return
  // short: Claude Code waits on it to exit
  await handOver($, async () => '', 2000)
}

// The footer: drawn, or left to what the session command feeds. The
// environment's CLAUDE_STATUSBAR_FOOTER ("shown" or "hidden") wins over the
// option, so a terminal app can claim it for the sessions it runs.
let footerOption = 'shown'
let footerHidden: Promise<boolean> | undefined
const isFooterHidden = ($: Engine) =>
  (footerHidden ??= $.env
    .get('CLAUDE_STATUSBAR_FOOTER')
    .catch(() => undefined)
    .then(value => {
      const chosen = value?.trim().toLowerCase()
      return (chosen === 'shown' || chosen === 'hidden' ? chosen : footerOption) === 'hidden'
    }))

export const register: Register = (on, options) => {
  const {
    exportFile = '',
    exportCommand = '',
    contextWindow = 'live',
    modelColors = true,
    showTitle = true,
    showFolder = true,
    resetTime = 'both',
    sessionCommand: command = '',
    footer = 'shown',
  } = options as Partial<Options>
  sessionCommand = command.trim()
  footerOption = footer.trim().toLowerCase() === 'hidden' ? 'hidden' : 'shown'
  isLiveWindow = contextWindow.trim().toLowerCase() !== 'startup'
  // booleans: Claude Code refuses any other value for them
  isModelColored = modelColors !== false
  isTitleShown = showTitle !== false
  isFolderShown = showFolder !== false
  const reset = resetTime.trim().toLowerCase()
  resetShown = reset === 'clock' || reset === 'countdown' || reset === 'none' ? reset : 'both'

  // Run again on every reload of the mod
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    isInteractiveSession = e.isInteractive
    // What changed before this (the status line drawn first) was not handed
    // over: hand the whole of it now, once (the same text is never sent twice)
    queueSession($)
    await seed($)
    // A reload stops the timers of the code it replaces
    if (e.isInteractive) {
      $.clock.every(SHARED_CHECK_MS, () => void refreshFromShared($))
      if (!(await isFooterHidden($))) await startMinuteTick($)
    }
    return result
  })

  on('session.end', async ($, e, next) => {
    stopTicker($)
    await endSession($)
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    await setContext($, e.context)

    const reported = (kind: string): Window | null => {
      const limit = e.rateLimits.find(l => l.kind === kind)
      if (limit === undefined || !Number.isFinite(limit.percentUsed)) return null
      const resetsAt = limit.resetsAt === undefined ? NaN : Date.parse(limit.resetsAt)
      return {
        used: Math.min(100, Math.max(0, Math.round(limit.percentUsed))),
        resetsAt: Number.isFinite(resetsAt) ? Math.floor(resetsAt / 1000) : null,
      }
    }
    const five = reported('five_hour')
    const seven = reported('seven_day')
    if (five === null && seven === null) return result // e.g. a spend limit only

    // A window left out of a report keeps its last values: Claude Code leaves
    // one out once it has reset, which the footer shows as 0%
    const path = await sharedFile($)
    const before =
      (path === null ? null : parseLimits(await readText($, path))) ?? (await read($, limits))
    const fresh: Limits = {
      fiveHour: five ?? before?.fiveHour ?? null,
      sevenDay: seven ?? before?.sevenDay ?? null,
    }
    const isChanged = !sameLimits(before, fresh)

    // Rewritten even when unchanged: the mtime is the time of the last report
    const json = `${limitsJson(fresh, Math.floor((await $.clock.now()) / 1000))}\n`
    if (path !== null) await $.fs.write(path, json).catch(() => undefined)
    const exported = await expand($, exportFile)
    if (exported !== null) await $.fs.write(exported, json).catch(() => undefined)

    if (isChanged || (await read($, limits)) === null) {
      await update($, limits, () => fresh)
      queueSession($)
    }
    // Not awaited: a slow command never holds up the hook. The options come
    // only from user, flag or policy settings, never a project's.
    if (isChanged && exportCommand.trim() !== '') {
      const argv = [...(await shell($)), exportCommand]
      void $.process.run(argv, { timeoutMs: 5000 }).catch(() => undefined)
    }
    return result
  })

  // The status line: read, and only the session's title and folder shown,
  // over the hint line. Its row stays even without them (fullscreen keeps one
  // for a command); the footer's right column draws beside it. Together at
  // most a third of the footer, so that column stays beside it.
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const read_ =
      e.surface === 'terminal' && !e.props.isManaged ? parseStatus(e.props.text) : null
    if (read_ === null) return next(e)
    syncTicker($, read_.effort, e.props.isWorking)
    await seedIfEmpty($)
    // Compared with the state, not a copy of it here: a session's state starts
    // empty, the status line's text the same as before
    const written = await read($, status)
    const placed = await read($, place)
    const isStatusNew = written?.model !== read_.model || written.effort !== read_.effort
    const isPlaceNew = placed?.title !== read_.title || placed.folder !== read_.folder
    // Another model: another window and compaction window, asked at once
    // rather than after the next response
    const isModelNew = written !== null && read_.model !== written.model
    if (isStatusNew || isPlaceNew) {
      const shown: Status = { model: read_.model, effort: read_.effort }
      const at = { title: read_.title, folder: read_.folder }
      // a drawing writes no state: after it
      $.clock.after(0, async () => {
        if (isStatusNew) await update($, status, () => shown)
        if (isPlaceNew) await update($, place, () => at)
        queueSession($)
        if (isModelNew) {
          compactAt = undefined
          await refreshContext($)
        }
      })
    }
    const { Box, Text } = $.ui.resolve(e)
    // Left to what the session command feeds: an empty Box, the API's way to
    // hide the row. In fullscreen Claude Code keeps one row for a command of
    // the person's settings, blank, whatever a hook answers (minHeight 1 for
    // a plugin's drawing, a blank row for the engine's own); nothing removes it.
    if (await isFooterHidden($)) return <Box />
    const fullTitle = isTitleShown ? read_.title : null
    const fullFolder = isFolderShown ? read_.folder : null
    if (fullTitle === null && fullFolder === null) return <Box />
    const room = Math.max(12, e.props.columns - (await read($, right)) - MARGIN)
    const home = await homeOf($)
    // Both whole when they fit; else the folder keeps at least half the room
    // (shortened), the title the rest
    const wanted = fullTitle === null ? 0 : width(fullTitle) + SEP.length
    const folder =
      fullFolder === null
        ? null
        : shortPath(fullFolder, home, Math.max(Math.floor(room / 2), room - wanted))
    const title =
      fullTitle === null
        ? null
        : clip(fullTitle, Math.max(8, room - (folder === null ? 0 : width(folder) + SEP.length)))
    return (
      <Box>
        <Text wrap="truncate-end">
          {title !== null && <Text color={PLAIN}>{title}</Text>}
          {title !== null && folder !== null && <Text dimColor>{SEP}</Text>}
          {folder !== null && <Text dimColor>{folder}</Text>}
        </Text>
      </Box>
    )
  })

  // The permission mode, for the width of its label on the hint line: the
  // mod API has no read of it, a classic hook's input carries it, as of each
  // prompt and the end of each turn (not session start). A change with
  // shift+tab is known at the next of them.
  on('classic.UserPromptSubmit', async ($, e, next) => {
    await keepMode($, e)
    return next(e)
  })
  on('classic.Stop', async ($, e, next) => {
    await keepMode($, e)
    return next(e)
  })

  // The hint line ("⏵⏵ auto mode on (shift+tab to cycle)") is drawn as the
  // engine draws it; only its width is kept, for the right column's room
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || (await isFooterHidden($))) return next(e)
    await keepHintWidth($, hintWidth(e.props.hint, e.props.tail))
    return next(e)
  })

  // The footer's right column, two rows, then the engine's own mode labels
  // (focus, memory paused...). Monochrome bars: the used part and its
  // percentage go from grey to white the more is used; the context's too.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    await seedIfEmpty($)
    // left to what the session command feeds: the engine's own labels alone
    if (await isFooterHidden($)) return next(e)
    const current = await read($, limits)
    const shown = await read($, status)
    if (current === null && shown === null) {
      await keepRightWidth($, e.props.modes.reduce((sum, m) => sum + GAP.length + width(m), 0))
      return next(e)
    }
    const fill = await read($, context)
    const { Box, Text } = $.ui.resolve(e)
    // read so that the countdowns, and a window that resets, redraw on the minute
    if (isCountdownShown()) await read($, minute)
    const now = (await $.clock.now()) / 1000
    // the frame is read only at an animated level, so nothing else redraws on it
    const at = isAnimated(shown?.effort ?? null) ? await read($, frame) : -1

    const effortLabel = (level: string) => {
      const letters = [...level]
      if (level === 'max') {
        const shift = Math.max(0, at)
        return (
          <Text bold>
            {letters.map((ch, i) => (
              <Text color={RAINBOW[(i + shift) % RAINBOW.length]}>{ch}</Text>
            ))}
          </Text>
        )
      }
      if (level === 'xhigh') {
        return (
          <Text bold>
            {letters.map((ch, i) => (
              <Text color={i === at ? GLINT : 'autoAccept'}>{ch}</Text>
            ))}
          </Text>
        )
      }
      const color = EFFORT_COLOR[level]
      return color === undefined ? (
        <Text dimColor>{level}</Text>
      ) : (
        <Text bold color={color}>
          {level}
        </Text>
      )
    }

    // The context as "242k/400k", or "242k" alone once room runs short
    const contextText = (c: ContextFill, isWhole: boolean) =>
      `${c.tokens === null ? '–' : compact(c.tokens)}${isWhole ? `/${compact(c.window)}` : ''}`
    const contextLabel = (c: ContextFill, isWhole: boolean) => {
      const max = isWhole ? `/${compact(c.window)}` : ''
      if (c.tokens === null) return <Text dimColor>{`–${max}`}</Text>
      return (
        <Text>
          <Text color={shade((c.tokens / c.window) * 100)}>{compact(c.tokens)}</Text>
          {isWhole && <Text dimColor>{max}</Text>}
        </Text>
      )
    }

    const windowShown = (w: Window) => {
      const isReset = w.resetsAt !== null && w.resetsAt <= now
      return { isReset, used: isReset ? 0 : w.used }
    }
    const resetText = (w: Window, withDay: boolean, fit: BottomFit) => {
      const { isReset } = windowShown(w)
      return isReset || w.resetsAt === null ? null : resetLabel(w.resetsAt, withDay, now, fit.reset)
    }
    const part = (label: string, w: Window, withDay: boolean, fit: BottomFit) => {
      const { used } = windowShown(w)
      const color = shade(used)
      const filled = Math.min(fit.bar, Math.max(0, Math.round((used / 100) * fit.bar)))
      const reset = resetText(w, withDay, fit)
      return (
        <Text>
          <Text dimColor>{label} </Text>
          {fit.bar > 0 && <Text color={color}>{'━'.repeat(filled)}</Text>}
          {fit.bar > 0 && <Text color={TRACK}>{'━'.repeat(fit.bar - filled)}</Text>}
          <Text color={color}>{`${fit.bar > 0 ? ' ' : ''}${used}%`}</Text>
          {reset !== null && <Text dimColor>{`  ${reset}`}</Text>}
        </Text>
      )
    }
    const partWidth = (w: Window, withDay: boolean, fit: BottomFit) => {
      const { used } = windowShown(w)
      const reset = resetText(w, withDay, fit)
      return (
        3 +
        fit.bar +
        width(`${fit.bar > 0 ? ' ' : ''}${used}%`) +
        (reset === null ? 0 : 2 + width(reset))
      )
    }

    type Shown = readonly [label: string, w: Window, withDay: boolean]
    const windows = (fit: BottomFit): Shown[] => {
      const five = current?.fiveHour ?? null
      // the week gives way to the 5h only: a plan without one keeps it
      const week = fit.isWeekShown || five === null ? (current?.sevenDay ?? null) : null
      return [
        ...(five === null ? [] : [['5h', five, false] as const]),
        ...(week === null ? [] : [['7d', week, true] as const]),
      ]
    }

    // Each row stays one row: the first of its fits, the fullest first, that
    // leaves the title its room beside it
    const engine = await next(e)
    const modes = e.props.modes.reduce((sum, m) => sum + GAP.length + width(m), 0)
    const left = Math.max(LEFT_ROOM, labelWidth(await read($, mode)) + (await read($, hint)))
    const room = e.viewport === undefined ? Infinity : e.viewport.columns - FOOTER_PAD - left
    const bottomWidth = (fit: BottomFit) => {
      const shownWindows = windows(fit)
      if (shownWindows.length === 0) return modes
      return (
        shownWindows.reduce(
          (sum, [, w, withDay], i) => sum + (i === 0 ? 0 : GAP.length) + partWidth(w, withDay, fit),
          0,
        ) + modes
      )
    }
    const fits = bottomFits()
    const bottomFit = fits.find(fit => bottomWidth(fit) <= room) ?? fits.at(-1)!
    const topWidth = (fit: TopFit) =>
      shown === null
        ? 0
        : width(shown.model) +
          (fit.isEffortShown && shown.effort !== null ? 1 + width(shown.effort) : 0) +
          (fit.context !== 'none' && fill !== null
            ? GAP.length + width(contextText(fill, fit.context === 'whole'))
            : 0)
    const topFit = TOP_FITS.find(fit => topWidth(fit) <= room) ?? TOP_FITS.at(-1)!
    // How wide this draws, for the title beside it (StatusLine)
    await keepRightWidth($, Math.max(topWidth(topFit), bottomWidth(bottomFit)))

    const bars = windows(bottomFit).map(([label, w, withDay]) => part(label, w, withDay, bottomFit))
    const effort = topFit.isEffortShown ? (shown?.effort ?? null) : null
    const shownFill = topFit.context === 'none' ? null : fill
    return (
      <Box flexDirection="column" alignItems="flex-end">
        {shown !== null && (
          <Text wrap="truncate-end">
            <Text color={modelColor(shown.model)}>{shown.model}</Text>
            {effort !== null && <Text> </Text>}
            {effort !== null && effortLabel(effort)}
            {shownFill !== null && <Text>{GAP}</Text>}
            {shownFill !== null && contextLabel(shownFill, topFit.context === 'whole')}
          </Text>
        )}
        <Box flexDirection="row">
          {bars.length > 0 && (
            <Text wrap="truncate-end">
              {bars.flatMap((p, i) => (i === 0 ? [p] : [<Text>{GAP}</Text>, p]))}
            </Text>
          )}
          {bars.length > 0 && e.props.modes.length > 0 && <Text dimColor>{GAP}</Text>}
          {engine}
        </Box>
      </Box>
    )
  })
}

/**
 * Builds paceline's line from a status payload.
 *
 * The line is a list of segments, each a list of colored spans, so the same
 * result can be drawn as elements in the band above the prompt (band.ts) or
 * as ANSI text (`toAnsi`). In the Go layout, the tests compare that text byte
 * for byte with what the Go paceline prints; the compact layout is the mod's
 * own.
 */

import { batchSegment, type BatchState } from './batch.ts'
import { headroomLevel, projectSlot, slotColor, type RGB } from './color.ts'
import type { Place } from './gitinfo.ts'
import type { Config, LinePart } from './config.ts'
import { issuesText } from './issues.ts'
import { loopSegment, type LoopFile } from './loop.ts'
import { computeBudget, EVEN_PACE, type Budget, type Snapshot } from './pace.ts'
import type { Payload } from './payload.ts'
import {
  activeIndex,
  isPaused,
  isPlanned,
  isVisible,
  percent,
  settledCount,
  type Run,
  type Status,
} from './progress.ts'
import { clean } from './sanitize.ts'
import { renderTemplate, type UsageVar } from './template.ts'
import {
  clock,
  duration,
  floorInDay,
  minuteOfDay,
  startOfDay,
  startOfNextDay,
  weekday,
  type Zone,
} from './timefmt.ts'

const MIDDLE_DOT = '\u00b7'
const CELL_FULL = '\u25b0'
const CELL_EMPTY = '\u25b1'
const CHECK_MARK = '\u2713'
const ELLIPSIS = '\u2026'
const RIGHT_ARROW = '\u2192'
// Keeps a long run from pushing the rest of the line off-screen.
const MAX_CELLS = 20
// Today's bar: budget left (or overage), budget spent, the part of the daily
// base below a smaller budget, the base marker, and the bar's ends.
const BAR_FULL = '\u2588'
const BAR_DRAINED = '\u2591'
const BAR_BELOW = '\u2592'
const BAR_MARKER = '\u2502'
const BAR_LEFT = '\u2595'
const BAR_RIGHT = '\u258f'
// Twice the daily base, so a big carryover late in the week doesn't push the
// rest of the line off-screen.
const MAX_BAR_CELLS = 28
// The usage gauges (`{today.bar}`, `{week.bar}`, `{session.bar}`): a fixed
// width, so each cell is a tenth of its limit and the gauges line up.
const GAUGE_CELLS = 10
const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
/**
 * A session's out time is shown to the quarter hour: a session always runs
 * out within five hours of now, so a finer time is worth showing.
 */
const SESSION_OUT_STEP_MS = 15 * MINUTE_MS
/** A week's out time is shown to the hour. */
const WEEK_OUT_STEP_MS = HOUR_MS
/**
 * On the week's last day, a run-out time is colored by the local clock time
 * it shows: red before LAST_DAY_YELLOW_FROM (the week runs dry inside the
 * workday), yellow until LAST_DAY_GREEN_FROM, and green from then on, the
 * target of a week used up in the evening. Both are minutes of the day and
 * provisional: move them if last days that feel on target keep landing in
 * yellow, or ones that cut the evening short show green.
 */
const LAST_DAY_YELLOW_FROM = 17 * 60
const LAST_DAY_GREEN_FROM = 20 * 60

/** Windows Terminal's default red with 15% less chroma, easier on the eyes. */
export const MUTED_RED: RGB = [185, 47, 47]

/**
 * A darker, grayer MUTED_RED for the part of the daily base that earlier
 * overspending took from today's budget: where the day started, not a
 * warning.
 */
const FAINT_RED: RGB = [136, 66, 66]

/** How a span is colored. A named tone follows the terminal's own palette. */
export type Tone = 'plain' | 'cyan' | 'green' | 'yellow' | 'red' | 'dim' | RGB

export type Span = { text: string; tone: Tone; bold?: boolean }
export type Segment = Span[]
export type Line = Segment[]

/** Everything the renderer needs besides the payload. */
export type RenderContext = {
  nowMs: number
  zone: Zone
  config: Config
  readSnapshot?: () => Snapshot | null
  saveSnapshot?: (s: Snapshot) => void
  /** The git branch of the repository holding `dir`, or `''`. */
  branch?: (dir: string) => string
  /** The repository to name in place of the session's folder, or null. Only the compact layout draws it. */
  place?: () => Place | null
  /** The progress run of the repository holding `dir`, or null. */
  progress?: (dir: string) => Run | null
  /** The `/orc-loop` state file of the session's repository, or null. Only the compact layout draws it. */
  loop?: () => LoopFile | null
  /** Where the session's dev -> main batch stands in review, or null. Only the compact layout draws it. */
  batch?: () => BatchState | null
  /** The open issues on the session's GitHub repository, or null. Only the compact layout draws it. */
  issues?: () => number | null
  /**
   * When set, the line uses the mod's compact layout: the segments in the
   * config's `line` order, effort as the bare level, and one usage segment
   * drawn from the config's `usage` template in place of the session, today,
   * and the week. Absent, the line is the Go paceline's, byte for byte.
   */
  compact?: boolean
  /**
   * Which usage limit the forecast picked. Only the compact layout reads it:
   * when the pick runs out before it resets, the usage template's `{out}`
   * says when ("out ~Tue").
   */
  limits?: LimitPick
}

/** The usage limit the forecast picked, and when it is forecast to run out, if before it resets. */
export type LimitPick = {
  show: 'session' | 'week'
  /** Epoch seconds when the picked limit is forecast to run out. Absent when it lasts until it resets. */
  outAt?: number
}

/** The pieces of the line. Each layout draws them in its own order. */
type Part =
  | 'project'
  | 'model'
  | 'effort'
  | 'fastMode'
  | 'session'
  | 'today'
  | 'week'
  | 'usage'
  | 'context'
  | 'cache'
  | 'progress'
  | 'loop'
  | 'batch'
  | 'issues'
  | 'duration'

/** A segment and the `line` name of the part that drew it, so the band can drop it by name. */
export type NamedSegment = { part: LinePart; segment: Segment }

const GO_ORDER: readonly Part[] = [
  'model',
  'effort',
  'fastMode',
  'project',
  'session',
  'today',
  'week',
  'context',
  'cache',
  'progress',
  'duration',
]

// The part each `line` name draws.
const LINE_PART: Record<LinePart, Part> = {
  project: 'project',
  issues: 'issues',
  model: 'model',
  effort: 'effort',
  fast: 'fastMode',
  usage: 'usage',
  context: 'context',
  cache: 'cache',
  progress: 'progress',
  loop: 'loop',
  batch: 'batch',
  duration: 'duration',
}

const span = (text: string, tone: Tone = 'plain'): Span => ({ text, tone })
const spaced = (pieces: Span[][]) => pieces.flatMap((piece, i) => (i === 0 ? piece : [span(' '), ...piece]))
const present = (segment: Segment | null): Segment[] => (segment ? [segment] : [])

/** Rounds halves up, as the Go paceline (and its JavaScript 1.0) does. */
export const round = (v: number) => Math.floor(v + 0.5)

// Go's \s is ASCII whitespace only; JavaScript's would also match Unicode spaces.
const MODEL_SUFFIX = /[\t\n\f\r ]*\(.*\)$/

/** Gets the last path segment, for either separator style. */
function leaf(p: string): string {
  const s = p.replace(/[\\/]+$/, '').replaceAll('\\', '/')
  if (s === '') return '.'
  return s.slice(s.lastIndexOf('/') + 1)
}

function workDir(p: Payload): string {
  return p.workspace?.currentDir || p.cwd || ''
}

/** Picks the short label, or the long one when the config is verbose. */
function label(ctx: RenderContext, short: string, long: string): string {
  return ctx.config.verbose ? long : short
}

/** Colors `text` in the headroom tone for `left` percent left. */
function headroom(ctx: RenderContext, left: number, text: string): Span {
  const th = ctx.config.thresholds
  return span(text, headroomLevel(left, th.headroomGreen, th.headroomYellow))
}

/** Formats epoch seconds as a clock time, in the config's 12- or 24-hour style. */
function clockAt(ctx: RenderContext, epochSeconds: number): string {
  return clock(epochSeconds, ctx.nowMs, ctx.zone, ctx.config.clock === '24h')
}

/** Returns the line for `p`, in the Go layout unless `ctx.compact` is set. */
export function render(p: Payload, ctx: RenderContext): Line {
  return renderNamed(p, ctx).map(s => s.segment)
}

/**
 * Returns the line for `p` with each segment's part named. The Go layout's
 * session, today, and week segments are all named `usage`.
 */
export function renderNamed(p: Payload, ctx: RenderContext): NamedSegment[] {
  const on = ctx.config.segments
  const pick = ctx.compact ? ctx.limits : undefined
  const sd = p.rateLimits?.sevenDay
  const r = (ctx.compact || on.today || on.week) && sd ? budgetFor(sd, ctx) : null
  const parts: Record<Part, Segment[]> = {
    project: on.project ? present(project(p, ctx)) : [],
    model: on.model ? present(model(p)) : [],
    effort: on.effort ? present(effort(p, ctx)) : [],
    fastMode: on.fastMode && p.fastMode === true ? [[span('fast mode', 'yellow')]] : [],
    session: on.session && !ctx.compact ? session(p, ctx, null) : [],
    today: on.today && r && !ctx.compact ? [today(r, ctx)] : [],
    week: on.week && sd?.usedPercentage !== undefined && !ctx.compact ? week(sd.usedPercentage, r, ctx, null) : [],
    usage: ctx.compact ? usage(p, ctx, r, pick) : [],
    context: on.context ? present(contextWarning(p, ctx)) : [],
    cache: on.cache ? present(cacheWarning(p, ctx)) : [],
    progress: on.progress ? present(progress(p, ctx)) : [],
    loop: on.loop ? present(loop(ctx)) : [],
    batch: on.batch ? present(batch(ctx)) : [],
    issues: on.issues ? present(issues(ctx)) : [],
    duration: on.duration ? present(elapsed(p)) : [],
  }
  const named = (part: Part, name: LinePart) => parts[part].map(segment => ({ part: name, segment }))
  if (ctx.compact) return ctx.config.line.flatMap(name => named(LINE_PART[name], name))
  const goName = (part: Part): LinePart =>
    part === 'fastMode' ? 'fast' : part === 'session' || part === 'today' || part === 'week' ? 'usage' : (part as LinePart)
  return GO_ORDER.flatMap(part => named(part, goName(part)))
}

// The project and its branch. The Go layout names the folder, colored by the
// project root. The compact layout names the repository, colored by that name,
// and falls back to the folder outside one.
function project(p: Payload, ctx: RenderContext): Segment | null {
  const dir = workDir(p)
  if (dir === '') return null
  const place = (ctx.compact && ctx.place?.()) || null
  const slot = projectSlot(place?.name ?? leaf(p.workspace?.projectDir || dir), ctx.config.projectSlots)
  const segment: Segment = [span(clean(place?.name ?? leaf(dir), 64), slotColor(slot))]
  if (ctx.config.segments.branch && ctx.branch) {
    const branch = clean(ctx.branch(dir), 40)
    if (place?.worktree) segment.push(span(' '), ...worktreeLabel(branch))
    else if (branch !== '') segment.push(span(' '), span('(', 'dim'), span(branch), span(')', 'dim'))
  }
  return segment
}

// Claude Code names a worktree's branch `worktree-<name>`, and an isolated
// agent's worktree `agent-<hex id>`.
const WORKTREE_BRANCH = /^worktree-(?=.)/
const AGENT_WORKTREE = /^(agent-[0-9a-f]{4})[0-9a-f]{4,}$/

// "(worktree: agent-a40f)": the branch without the prefix the label already
// says, and an agent's id cut to enough digits to tell agents apart.
function worktreeLabel(branch: string): Span[] {
  const name = branch.replace(WORKTREE_BRANCH, '').replace(AGENT_WORKTREE, '$1')
  if (name === '') return [span('(worktree)', 'dim')]
  return [span('(worktree: ', 'dim'), span(name), span(')', 'dim')]
}

// The model, minus any "(1M context)"-style suffix.
function model(p: Payload): Segment | null {
  if (!p.model) return null
  const name = clean(p.model.displayName, 64).replace(MODEL_SUFFIX, '')
  return name === '' ? null : [span(name, 'cyan')]
}

// Effort, only above the everyday levels. The compact layout shows the level
// alone ("high") unless the config is verbose.
function effort(p: Payload, ctx: RenderContext): Segment | null {
  if (!p.effort) return null
  const level = clean(p.effort.level, 16)
  if (level === '' || ctx.config.quietEfforts.includes(level)) return null
  const text = ctx.compact ? label(ctx, level, level + ' effort') : level + ' effort'
  return [span(text, 'dim')]
}

// The five-hour limit. It counts up what's used from 0%, or down what's left
// from 100% when its countDirection is "down". Color always follows what's
// left, so either way the segment turns red near the limit. A reading past
// 100% shows 100% used or 0% left, never more or negative. When the session
// runs out before it resets, `out` follows in place of the reset time.
function session(p: Payload, ctx: RenderContext, out: Span | null): Segment[] {
  const fh = p.rateLimits?.fiveHour
  if (fh?.usedPercentage === undefined) return []
  const used = round(fh.usedPercentage)
  const left = Math.max(0, 100 - used)
  const shown = ctx.config.countDown.session
    ? `${left}%${label(ctx, '', ' left')}`
    : `${Math.min(Math.max(used, 0), 100)}%${label(ctx, '', ' used')}`
  const name = label(ctx, 's', 'session')
  if (out) return [[headroom(ctx, left, `${name} ${shown}`)], [out]]
  const when =
    left < ctx.config.thresholds.headroomGreen && fh.resetsAt !== undefined
      ? ` (resets ${clockAt(ctx, fh.resetsAt)})`
      : ''
  return [[headroom(ctx, left, `${name} ${shown}${when}`)]]
}

// Colors a last-day run-out time, in epoch seconds, by the clock time it
// shows. Seconds are dropped as `clock` drops them, so the color agrees with
// the text.
function lastDayTone(epochSeconds: number, zone: Zone): Tone {
  const minute = minuteOfDay(Math.trunc(epochSeconds) * 1000, zone)
  if (minute >= LAST_DAY_GREEN_FROM) return 'green'
  return minute >= LAST_DAY_YELLOW_FROM ? 'yellow' : 'red'
}

// When the forecast says `limit` runs out before it resets, when: the weekday
// alone ("out ~Tue") in yellow while that is more than a day away, then the
// time ("out ~9pm") in red. A week that runs out on its last day, the last
// local day before `weekResetsAt` (the day before, for a reset at midnight), is
// colored by `lastDayTone` instead, since it costs hours, not days. A session is always within five hours, so it always
// shows the time, in red. The time rounds down, to the hour for the week and
// the quarter hour for the session, so it never promises more time than the
// forecast gives, unless rounding would land before now: then it shows the
// exact minute instead of a time already passed. The "~" marks an estimate,
// as on today's last-day "out ~4pm".
function runOut(
  pick: LimitPick | undefined,
  limit: LimitPick['show'],
  ctx: RenderContext,
  weekResetsAt?: number,
): Span | null {
  if (pick?.show !== limit || pick.outAt === undefined) return null
  const outMs = pick.outAt * 1000
  const isSession = limit === 'session'
  if (!isSession && outMs - ctx.nowMs > DAY_MS) return span(`out ~${weekday(outMs, ctx.zone)}`, 'yellow')
  const step = isSession ? SESSION_OUT_STEP_MS : WEEK_OUT_STEP_MS
  const rounded = floorInDay(outMs, step, startOfDay(outMs, ctx.zone))
  const at = rounded < ctx.nowMs ? outMs : rounded
  // The same test as computeBudget's lastDay, asked of the run-out's day
  // rather than today's, so a reset at midnight makes the day before it last.
  const onLastDay =
    !isSession && weekResetsAt !== undefined && Math.trunc(weekResetsAt) * 1000 <= startOfNextDay(at, ctx.zone)
  return span(`out ~${clockAt(ctx, at / 1000)}`, onLastDay ? lastDayTone(at / 1000, ctx.zone) : 'red')
}

// Today's budget, from the weekly limit, or null without a reset time or once
// it has passed. Reading it may re-anchor the day, so the snapshot is saved
// here, for a week-only line too: the week needs the day count, and computing
// it anchors the day.
function budgetFor(sd: { usedPercentage?: number; resetsAt?: number }, ctx: RenderContext): Budget | null {
  if (sd.usedPercentage === undefined || sd.resetsAt === undefined) return null
  const r = computeBudget(sd.usedPercentage, sd.resetsAt, ctx.nowMs, ctx.readSnapshot?.() ?? null, ctx.zone)
  if (r?.snapshotChanged) ctx.saveSnapshot?.(r.snapshot)
  return r
}

/** The even daily budget in whole weekly points, where today's bar puts its marker. */
const DAILY_BASE = round(EVEN_PACE)

// Today as "Today: <bar> 7/12": the bar, then the weekly points spent of
// today's budget. Counting down, the numbers show what's left ("5/12 left")
// or, past the budget, how far over ("3 over/12"). A budget above the even
// daily base adds what's left of that surplus ("+4 saved"). Over budget,
// tomorrow's budget follows ("-> 11 tmrw"), unless the week has nothing left
// for it or it is the last day, when the reset brings a fresh week. On the
// last day, the time the week runs out at today's pace follows instead, when
// that comes before the reset, in red, or in the compact layout colored by how
// late it falls.
function today(r: Budget, ctx: RenderContext): Segment {
  const budget = round(r.budget)
  // A reading just past the budget can round to it; never show 12/12 in red.
  const spent = r.over ? Math.max(round(r.spent), budget + 1) : round(r.spent)
  const left = budget - spent
  const text = !ctx.config.countDown.today
    ? `${spent}/${budget}`
    : r.over
      ? `${-left} over/${budget}`
      : `${left}/${budget} left`
  const pieces: Span[][] = [
    [span('Today:')],
    todayBar(budget, spent),
    [r.over ? span(text, 'red') : headroom(ctx, round(r.pctLeft), text)],
  ]
  const tomorrow = round(r.tomorrow)
  if (left > DAILY_BASE) pieces.push([span(`+${left - DAILY_BASE} saved`, 'green')])
  else if (r.over && tomorrow > 0) pieces.push([span(`${RIGHT_ARROW} ${tomorrow} tmrw`, 'red')])
  // computeBudget sets runsOutAt only on the last day.
  if (r.runsOutAt > 0) {
    const tone = ctx.compact ? lastDayTone(r.runsOutAt, ctx.zone) : 'red'
    pieces.push([span('out ~' + clockAt(ctx, r.runsOutAt), tone)])
  }
  return spaced(pieces)
}

// Today's budget at one cell per weekly point, against a marker at the even
// daily base. Full cells on the left are the budget left, drained cells the
// rest of the base, and a faint red stretch the part of the base below a
// smaller budget. A budget above the base starts with full cells past the
// marker, and spending removes those first, so the bar shortens. Over budget,
// the same full cells turn red and count the overage instead. A bar longer
// than MAX_BAR_CELLS scales down to fit, marker included.
function todayBar(budget: number, spent: number): Span[] {
  const over = spent > budget
  const full = over ? spent - budget : budget - spent
  const length = Math.max(DAILY_BASE, full)
  const scale = Math.min(1, MAX_BAR_CELLS / length)
  const cellCount = round(length * scale)
  const marker = round(DAILY_BASE * scale)

  // Classifies a cell by the weekly point at its middle.
  const kind = (i: number) => {
    const point = (i + 0.5) / scale
    if (point < full) return BAR_FULL
    if (point < Math.min(budget, DAILY_BASE)) return BAR_DRAINED
    return BAR_BELOW
  }
  const tone = (k: string): Tone =>
    k === BAR_FULL ? (over ? 'red' : 'cyan') : k === BAR_BELOW ? FAINT_RED : 'dim'

  const out: Span[] = [span(BAR_LEFT, 'dim')]
  // Neighbors of the same kind share one span; the marker splits a run.
  for (let i = 0; i < cellCount; ) {
    let j = i + 1
    while (j < cellCount && j !== marker && kind(j) === kind(i)) j++
    out.push(span(kind(i).repeat(j - i), tone(kind(i))))
    if (j === marker) out.push(span(BAR_MARKER))
    i = j
  }
  // When nothing extends past the base, the marker closes the bar; an end cap
  // right after it would read as a leftover sliver of surplus.
  if (cellCount > marker) out.push(span(BAR_RIGHT, 'dim'))
  return out
}

// A gauge that fills as `fraction` of a limit is used, in the figure's own
// tone, so it moves the same way as the number beside it. Past the limit it
// stays full.
function gauge(fraction: number, tone: Tone): Span[] {
  const filled = Math.min(Math.max(round(fraction * GAUGE_CELLS), 0), GAUGE_CELLS)
  const out: Span[] = []
  if (filled > 0) out.push(span(BAR_FULL.repeat(filled), tone))
  if (filled < GAUGE_CELLS) out.push(span(BAR_DRAINED.repeat(GAUGE_CELLS - filled), 'dim'))
  return out
}

// The week as "w 58/100", then the days left until the reset, or `out` when
// the week runs out before it resets. From three days out the week figure
// turns bold: late in the week a single day absorbs all the slack or debt, so
// today's budget can swing, and the week is the steadier reference.
function week(usedPct: number, r: Budget | null, ctx: RenderContext, out: Span | null): Segment[] {
  const used = Math.min(Math.max(round(usedPct), 0), 100)
  const left = 100 - used
  const name = label(ctx, 'w', 'week')
  const figure = headroom(ctx, left, ctx.config.countDown.week ? `${name} ${left}/100 left` : `${name} ${used}/100`)
  if (r !== null && round(r.daysLeft) <= 3) figure.bold = true
  if (out) return [[figure], [out]]
  if (r === null) return [[figure]]
  return [[figure], [span(r.lastDay ? 'last day' : `${round(r.daysLeft)}d left`, 'dim')]]
}

// The compact layout's usage segment, drawn from the config's `usage`
// template. Every figure but the session's is in points of the weekly limit,
// 1 point being 1% of the week. Today's figures are colored by how much of
// today's budget is used, the week's and the session's by how much of their
// limit is used. From three days out the week's figure is bold, as in the Go
// layout.
function usage(p: Payload, ctx: RenderContext, r: Budget | null, pick: LimitPick | undefined): Segment[] {
  const sd = p.rateLimits?.sevenDay
  const fh = p.rateLimits?.fiveHour
  const tenths = ctx.config.decimals === 1
  const fig = (v: number) => (tenths ? round(v * 10) / 10 : round(v))
  const text = (v: number) => (tenths ? v.toFixed(1) : String(v))
  const level = (left: number) => headroom(ctx, left, '').tone
  const one = (t: string, tone: Tone, bold = false): Span[] => [bold ? { text: t, tone, bold } : span(t, tone)]
  const clamp = (v: number) => Math.min(Math.max(v, 0), 100)

  const budget = r ? fig(r.budget) : 0
  // A reading just past the budget can round to it; never show 9/9 in red.
  const spent = r ? (r.over ? Math.max(fig(r.spent), fig(budget + (tenths ? 0.1 : 1))) : fig(r.spent)) : 0
  const left = fig(budget - spent)
  const todayTone: Tone = r?.over ? 'red' : level(r ? r.pctLeft : 0)
  const weekUsed = sd?.usedPercentage === undefined ? undefined : clamp(fig(sd.usedPercentage))
  const weekBold = r !== null && round(r.daysLeft) <= 3
  const sessionUsed = fh?.usedPercentage === undefined ? undefined : clamp(fig(fh.usedPercentage))
  const out = outTime(p, ctx, r, pick)

  const values: Record<UsageVar, () => Span[] | null> = {
    today: () => (r ? one(text(spent), todayTone) : null),
    'today.left': () => (r ? one(text(left), todayTone) : null),
    'today.pct': () => (r ? one(String(round(r.pctUsed)), todayTone) : null),
    budget: () => (r ? one(text(budget), 'plain') : null),
    week: () => (weekUsed === undefined ? null : one(text(weekUsed), level(100 - weekUsed), weekBold)),
    'week.left': () =>
      weekUsed === undefined ? null : one(text(fig(100 - weekUsed)), level(100 - weekUsed), weekBold),
    'week.days': () => (r ? one(r.lastDay ? 'last day' : `${round(r.daysLeft)}d left`, 'dim') : null),
    session: () => (sessionUsed === undefined ? null : one(text(sessionUsed), level(100 - sessionUsed))),
    'session.left': () =>
      sessionUsed === undefined ? null : one(text(fig(100 - sessionUsed)), level(100 - sessionUsed)),
    'session.reset': () =>
      sessionUsed !== undefined && fh?.resetsAt !== undefined ? one(clockAt(ctx, fh.resetsAt), 'dim') : null,
    out: () => (out ? [out.span] : null),
    'out.in': () => (out ? one(`out in ~${until(out.atMs - ctx.nowMs)}`, out.span.tone) : null),
    saved: () => (r && !r.over && left > DAILY_BASE ? one(`+${text(fig(left - DAILY_BASE))} saved`, 'green') : null),
    tmrw: () => (r?.over && round(r.tomorrow) > 0 ? one(`${RIGHT_ARROW} ${round(r.tomorrow)} tmrw`, 'red') : null),
    'today.bar': () => (r ? gauge(r.over ? 1 : r.budget > 0 ? r.spent / r.budget : 1, todayTone) : null),
    'week.bar': () => (weekUsed === undefined ? null : gauge(weekUsed / 100, level(100 - weekUsed))),
    'session.bar': () => (sessionUsed === undefined ? null : gauge(sessionUsed / 100, level(100 - sessionUsed))),
    bar: () => {
      if (!r) return null
      const whole = round(r.budget)
      return todayBar(whole, r.over ? Math.max(round(r.spent), whole + 1) : round(r.spent))
    },
  }
  return renderTemplate(ctx.config.usageNodes, name => values[name]())
}

// When usage runs out, if before it resets. The forecast's answer stands, even
// when it is that nothing runs out; only with no forecast does today's pace
// answer, on the week's last day.
function outTime(
  p: Payload,
  ctx: RenderContext,
  r: Budget | null,
  pick: LimitPick | undefined,
): { span: Span; atMs: number } | null {
  if (pick) {
    const s = runOut(pick, pick.show, ctx, p.rateLimits?.sevenDay?.resetsAt)
    return s && pick.outAt !== undefined ? { span: s, atMs: pick.outAt * 1000 } : null
  }
  if (r && r.runsOutAt > 0) {
    return { span: span('out ~' + clockAt(ctx, r.runsOutAt), lastDayTone(r.runsOutAt, ctx.zone)), atMs: r.runsOutAt * 1000 }
  }
  return null
}

// How long until a time `ms` ahead: minutes under an hour, hours under two
// days, then days.
function until(ms: number): string {
  const minutes = Math.max(0, round(ms / MINUTE_MS))
  if (minutes < 60) return `${minutes}m`
  if (minutes < 48 * 60) return `${round(minutes / 60)}h`
  return `${round(minutes / (24 * 60))}d`
}

// Context-window warning, silent while there is headroom.
function contextWarning(p: Payload, ctx: RenderContext): Segment | null {
  const ctxUsed = p.contextWindow?.usedPercentage
  if (ctxUsed === undefined) return null
  const th = ctx.config.thresholds
  const used = round(ctxUsed)
  if (used >= th.contextCritical) return [span(`ctx ${used}%`, 'red')]
  if (used >= th.contextWarn) return [span(`ctx ${used}%`, 'yellow')]
  return null
}

// Prompt-cache warning, only once the cache has gone cold.
function cacheWarning(p: Payload, ctx: RenderContext): Segment | null {
  const pc = p.promptCache
  if (pc?.expiresAt === undefined || pc.expiresAt > Math.floor(ctx.nowMs / 1000)) return null
  const text =
    pc.recacheTokensIfCold !== undefined
      ? `cache cold: ${round(pc.recacheTokensIfCold / 1000)}k @ ~2x`
      : 'cache cold: ~2x'
  return [span(text, 'red')]
}

function progress(p: Payload, ctx: RenderContext): Segment | null {
  const dir = workDir(p)
  if (dir === '' || !ctx.progress) return null
  const run = ctx.progress(dir)
  return run ? progressSegment(run, ctx) : null
}

function loop(ctx: RenderContext): Segment | null {
  const file = ctx.loop?.()
  return file ? loopSegment(file.state, file.mtimeMs, ctx.nowMs) : null
}

function batch(ctx: RenderContext): Segment | null {
  const state = ctx.batch?.()
  return state ? batchSegment(state) : null
}

function issues(ctx: RenderContext): Segment | null {
  const count = ctx.issues?.()
  return count === null || count === undefined ? null : [span(issuesText(ctx.config.issuesFormat, count), 'dim')]
}

// Duration comes last in both layouts, so it sits at the right edge.
function elapsed(p: Payload): Segment | null {
  const ms = p.cost?.totalDurationMs
  return ms !== undefined && ms > 0 ? [span(duration(ms), 'dim')] : null
}

/**
 * Draws a run as "name cells status": one cell per step, colored by its
 * status, then the active step and how far the run has come.
 */
function progressSegment(r: Run, ctx: RenderContext): Segment | null {
  const { nowMs } = ctx
  if (!isVisible(r, nowMs)) return null
  const parts: Span[][] = [[span(clean(r.name, 16))], cells(r)]
  if (r.phase === 'halted') parts.push([span('halted', 'red')])
  else if (r.phase === 'done') parts.push([span(CHECK_MARK + ' done', 'green')])
  else {
    const status = [span(progressStatus(r, ctx.compact === true))]
    if (isPaused(r, nowMs)) status.push(span(' (paused)', 'dim'))
    parts.push(status)
  }
  return spaced(parts.filter(part => part.some(s => s.text !== '')))
}

const CELL_TONE: Record<Status, Tone> = {
  done: 'green',
  active: 'cyan',
  skipped: 'dim',
  blocked: 'red',
  pending: 'dim',
}

// Up to MAX_CELLS cells. A longer run shows a window around the active (or
// first pending) step, with an ellipsis on each side that was cut.
function cells(r: Run): Span[] {
  const steps = r.steps
  let start = 0
  let end = steps.length
  if (steps.length > MAX_CELLS) {
    let focus = activeIndex(r)
    if (focus < 0) focus = steps.findIndex(s => s.status === 'pending')
    if (focus < 0) focus = steps.length - 1
    start = Math.min(Math.max(focus - Math.trunc(MAX_CELLS / 2), 0), steps.length - MAX_CELLS)
    end = start + MAX_CELLS
  }
  const out: Span[] = []
  if (start > 0) out.push(span(ELLIPSIS, 'dim'))
  // Neighbors with the same status share one span.
  for (let i = start; i < end; ) {
    let j = i + 1
    while (j < end && steps[j].status === steps[i].status) j++
    const glyph = steps[i].status === 'pending' ? CELL_EMPTY : CELL_FULL
    out.push(span(glyph.repeat(j - i), CELL_TONE[steps[i].status]))
    i = j
  }
  if (end < steps.length) out.push(span(ELLIPSIS, 'dim'))
  return out
}

// The writer's label, or the active step and its stage. A planned run adds
// its weighted percentage, which moves within a step; any other run counts
// settled steps instead, unless the writer set a label of its own. The compact
// layout names a stage called the same as its step only once.
function progressStatus(r: Run, compact: boolean): string {
  let text = clean(r.label, 24)
  if (text === '') {
    const i = activeIndex(r)
    if (i >= 0) {
      const step = r.steps[i]
      const name = clean(step.label, 24)
      const stage = clean(step.stage, 16)
      const repeated = compact && name.toLowerCase() === stage.toLowerCase()
      text = (repeated ? name : name + ' ' + stage).trim()
    }
  }
  // Never claim 100% while work remains.
  if (isPlanned(r)) text += ` ${Math.min(Math.trunc(percent(r)), 99)}%`
  else if (r.label === '') text += ` ${settledCount(r)}/${r.steps.length}`
  return text.trim()
}

const ANSI: Record<string, string> = { green: '32', yellow: '33', cyan: '36', dim: '2' }

function sgr(tone: Tone): string {
  if (tone === 'plain') return ''
  const rgb = tone === 'red' ? MUTED_RED : typeof tone === 'string' ? null : tone
  return rgb ? `38;2;${rgb[0]};${rgb[1]};${rgb[2]}` : ANSI[tone as string]
}

/**
 * Renders the line as ANSI text, segments joined by a dim middle dot, exactly
 * as the Go paceline prints it. With `noColor`, the same text with no escapes.
 */
export function toAnsi(line: Line, noColor = false): string {
  const wrap = (code: string, text: string) => (noColor || code === '' ? text : `\x1b[${code}m${text}\x1b[0m`)
  // Bold sits inside the color, as the Go paceline nests them.
  const draw = (s: Span) => wrap(sgr(s.tone), s.bold ? wrap('1', s.text) : s.text)
  const separator = ' ' + draw(span(MIDDLE_DOT, 'dim')) + ' '
  return line.map(segment => segment.map(draw).join('')).join(separator)
}

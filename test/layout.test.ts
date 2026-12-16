import { describe, expect, test } from 'claude-code/testing'

import type { BatchState } from '../src/batch.ts'
import { slotColor } from '../src/color.ts'
import { defaultConfig, parseConfig, type Config } from '../src/config.ts'
import { decodeLoopState, type LoopFile } from '../src/loop.ts'
import type { Snapshot } from '../src/pace.ts'
import { decodePayload } from '../src/payload.ts'
import type { Run } from '../src/progress.ts'
import { render, toAnsi, type Line, type LimitPick, type RenderContext, type Span } from '../src/render.ts'

const DOT = ' \u00b7 '
const FULL = '\u25b0'
const EMPTY = '\u25b1'
const BAR = '\u2588'
const LIGHT = '\u2591'
const sec = (iso: string) => Date.parse(iso) / 1000

// Wednesday noon. The week resets two days from midnight and stood at 40%
// when the day began, so today's budget is 30 points of the week. At the
// default 46% of the week, 6 points are spent: 24 left, 10 of them past the
// daily base of 14.
const NOW = Date.parse('2026-10-07T12:00:00Z')
const WEEK_RESET = sec('2026-10-09T00:00:00Z')
const SNAPSHOT: Snapshot = { date: '20261007', resetsAt: WEEK_RESET, usedAtStart: 40 }

// A ten-cell usage gauge with `n` cells filled.
const g = (n: number) => BAR.repeat(n) + LIGHT.repeat(10 - n)

// Today's bar, which leads the default (compact) usage segment: 24 of
// today's 30 points left, 10 of them past the daily base of 14. Over budget,
// 35 of 30 spent: 5 cells of overage, then the 9 drained.
const OVER_BAR = '\u2595' + BAR.repeat(5) + LIGHT.repeat(9) + '\u2502'
const TODAY_BAR = '\u2595' + BAR.repeat(14) + '\u2502' + BAR.repeat(10) + '\u258f'
const USAGE = `${TODAY_BAR} T 6 / 30  W 46  S 4`
const HEAD = ['paceline (dev)', 'Opus 5.5', 'high']

type Figures = {
  week?: number
  /** The five-hour reading; null leaves it out, as on an account with no session limit. */
  session?: number | null
  effort?: string
  fast?: boolean
  context?: number
  cacheCold?: boolean
}

function payload(f: Figures = {}) {
  return decodePayload({
    model: { display_name: 'Opus 5.5' },
    effort: { level: f.effort ?? 'high' },
    fast_mode: f.fast ?? false,
    workspace: { current_dir: '/r/paceline', project_dir: '/r/paceline' },
    rate_limits: {
      ...(f.session === null
        ? {}
        : { five_hour: { used_percentage: f.session ?? 4, resets_at: sec('2026-10-07T14:30:00Z') } }),
      seven_day: { used_percentage: f.week ?? 46, resets_at: WEEK_RESET },
    },
    context_window: { used_percentage: f.context ?? 30 },
    prompt_cache: f.cacheCold ? { expires_at: sec('2026-10-07T11:00:00Z') } : undefined,
    cost: { total_duration_ms: 59 * 60_000 },
  })!
}

function compact(
  f: Figures,
  config: Config = defaultConfig(),
  limits?: LimitPick,
  more: Partial<RenderContext> = {},
) {
  return render(payload(f), {
    nowMs: NOW,
    zone: 'utc',
    config,
    readSnapshot: () => SNAPSHOT,
    branch: () => 'dev',
    compact: true,
    limits,
    ...more,
  })
}

const text = (line: Line) => toAnsi(line, true)
const config = (doc: object) => parseConfig(JSON.stringify(doc))
const outOf = (line: Line): Span | undefined => line.flat().find(s => s.text.startsWith('out '))

describe('the project, named by its repository', () => {
  const project = (more: Partial<RenderContext>, c: Config = defaultConfig()) => compact({}, c, undefined, more)[0]
  const worktree = (branch: string, c?: Config) =>
    text([project({ place: () => ({ name: 'estimator', worktree: true }), branch: () => branch }, c)])

  test('labels the worktree by its branch, without repeating "worktree"', () => {
    expect(worktree('orc/epic-50')).toBe('estimator (worktree: orc/epic-50)')
    expect(worktree('worktree-day-journal')).toBe('estimator (worktree: day-journal)')
    expect(worktree('detached 941a425')).toBe('estimator (worktree: detached 941a425)')
  })

  test("cuts an agent's id short, and only an agent's", () => {
    expect(worktree('worktree-agent-a40fbea553db26743')).toBe('estimator (worktree: agent-a40f)')
    expect(worktree('agent-dashboard')).toBe('estimator (worktree: agent-dashboard)')
  })

  test('says worktree when the branch is unknown, and nothing when branches are off', () => {
    expect(worktree('')).toBe('estimator (worktree)')
    expect(worktree('dev', config({ segments: { branch: false } }))).toBe('estimator')
  })

  test('takes its color from the repository it names', () => {
    const pinned = config({ projectSlots: { paceline: 1, estimator: 7 } })
    expect(project({}, pinned)[0].tone).toEqual(slotColor(1))
    for (const worktree of [true, false]) {
      expect(project({ place: () => ({ name: 'estimator', worktree }) }, pinned)[0]).toEqual({
        text: 'estimator',
        tone: slotColor(7),
      })
    }
  })

  test('outside a worktree, the branch shows as usual', () => {
    expect(text([project({ place: () => ({ name: 'summit', worktree: false }) })])).toBe('summit (dev)')
  })

  test('the Go layout keeps the folder', () => {
    const place = () => ({ name: 'estimator', worktree: true })
    expect(text(compact({}, defaultConfig(), undefined, { place, compact: false }))).toContain('paceline (dev)')
  })
})

describe('compact layout', () => {
  test('project, model, and effort lead, then the usage segment', () => {
    const quiet: LimitPick = { show: 'week' }
    expect(text(compact({}, defaultConfig(), quiet))).toBe([...HEAD, USAGE, '59m'].join(DOT))
    expect(text(compact({ fast: true, context: 80, cacheCold: true }, defaultConfig(), quiet))).toBe(
      [...HEAD, 'fast mode', USAGE, 'ctx 80%', 'cache cold: ~2x', '59m'].join(DOT),
    )
  })

  test('today is colored by its share of the budget, the budget is plain, labels are dim', () => {
    expect(compact({})[3]).toEqual([
      // Today's bar, unlabeled: the budget left in cyan, split by the daily base marker.
      { text: '\u2595', tone: 'dim' },
      { text: BAR.repeat(14), tone: 'cyan' },
      { text: '\u2502', tone: 'plain' },
      { text: BAR.repeat(10), tone: 'cyan' },
      { text: '\u258f', tone: 'dim' },
      { text: ' T ', tone: 'dim' },
      { text: '6', tone: 'green' },
      { text: ' / ', tone: 'dim' },
      { text: '30', tone: 'plain' },
      { text: '  W ', tone: 'dim' },
      // Two days out, the week figure is bold.
      { text: '46', tone: 'green', bold: true },
      { text: '  S ', tone: 'dim' },
      { text: '4', tone: 'green' },
    ])
  })

  test("over budget, today is red and never equal to the budget, and tomorrow's budget follows", () => {
    expect(text(compact({ week: 75 })).split(DOT)[3]).toBe(`${OVER_BAR} T 35 / 30 \u2192 25 tmrw  W 75  S 4`)
    expect(compact({ week: 75 })[3].find(s => s.text.endsWith('tmrw'))).toEqual({ text: '\u2192 25 tmrw', tone: 'red' })
    const today = (week: number) => compact({ week })[3].find(s => /^\d+$/.test(s.text))
    expect(today(75)).toEqual({ text: '35', tone: 'red' })
    // Over budget, the bar's full cells turn red and count the overage.
    expect(compact({ week: 75 })[3][1]).toEqual({ text: BAR.repeat(5), tone: 'red' })
    // 30.4 points spent rounds to 30, but over budget it shows 31.
    expect(today(70.4)).toEqual({ text: '31', tone: 'red' })
  })

  test('the week turns yellow, then red, as it fills', () => {
    const week = (used: number) => compact({ week: used }, defaultConfig(), undefined, { readSnapshot: () => null })[3]
    const tone = (used: number) => week(used).find(s => s.text === String(used))?.tone
    expect(tone(70)).toBe('green')
    expect(tone(71)).toBe('yellow')
    expect(tone(86)).toBe('red')
  })

  test('the session shows only when the readings have one, whatever the plan', () => {
    expect(text(compact({ session: null })).split(DOT)[3]).toBe(`${TODAY_BAR} T 6 / 30  W 46`)
    // The old session toggle is off by default; the band shows the reading anyway.
    expect(defaultConfig().segments.session).toBe(false)
    expect(text(compact({ session: 80 })).split(DOT)[3]).toBe(`${TODAY_BAR} T 6 / 30  W 46  S 80`)
    expect(compact({ session: 80 })[3].at(-1)).toEqual({ text: '80', tone: 'yellow' })
  })

  test('effort is the bare level, dim, and verbose spells it out', () => {
    const line = compact({}, defaultConfig(), { show: 'week' })
    expect(line[2]).toEqual([{ text: 'high', tone: 'dim' }])
    const verbose = defaultConfig()
    verbose.verbose = true
    expect(compact({}, verbose, { show: 'week' })[2]).toEqual([{ text: 'high effort', tone: 'dim' }])
    // An everyday level stays quiet, as in the Go layout.
    expect(text(compact({ effort: 'medium' }, defaultConfig(), { show: 'week' }))).toBe(
      ['paceline (dev)', 'Opus 5.5', USAGE, '59m'].join(DOT),
    )
  })

  test('a week that runs out early says when, at the end of the usage segment', () => {
    const out = (outAt: string) => outOf(compact({}, defaultConfig(), { show: 'week', outAt: sec(outAt) }))
    // More than a day away: the weekday alone, in yellow.
    expect(out('2026-10-08T21:40:00Z')).toEqual({ text: 'out ~Thu', tone: 'yellow' })
    expect(out('2026-10-08T12:30:00Z')).toEqual({ text: 'out ~Thu', tone: 'yellow' })
    // Exactly a day away is within a day: the time, rounded down to the hour, in red.
    expect(out('2026-10-08T12:00:00Z')).toEqual({ text: 'out ~Thu 12pm', tone: 'red' })
    expect(out('2026-10-08T09:59:00Z')).toEqual({ text: 'out ~Thu 9am', tone: 'red' })
    expect(out('2026-10-07T18:20:00Z')).toEqual({ text: 'out ~6pm', tone: 'red' })
    expect(text(compact({}, defaultConfig(), { show: 'week', outAt: sec('2026-10-08T21:40:00Z') }))).toBe(
      [...HEAD, USAGE + '  out ~Thu', '59m'].join(DOT),
    )
  })

  describe('a run-out on the last day is colored by how late it falls', () => {
    // Thursday, the week's last day: the week resets at Friday midnight.
    const out = (now: string, outAt: string) =>
      outOf(compact({}, defaultConfig(), { show: 'week', outAt: sec(outAt) }, { nowMs: Date.parse(now) }))

    test('the forecast: red before 5pm, yellow to 8pm, green after', () => {
      const now = '2026-10-08T06:00:00Z'
      expect(out(now, '2026-10-08T16:59:00Z')).toEqual({ text: 'out ~4pm', tone: 'red' })
      expect(out(now, '2026-10-08T17:00:00Z')).toEqual({ text: 'out ~5pm', tone: 'yellow' })
      expect(out(now, '2026-10-08T19:59:00Z')).toEqual({ text: 'out ~7pm', tone: 'yellow' })
      expect(out(now, '2026-10-08T20:00:00Z')).toEqual({ text: 'out ~8pm', tone: 'green' })
      expect(out(now, '2026-10-08T23:30:00Z')).toEqual({ text: 'out ~11pm', tone: 'green' })
    })

    test('the forecast counts the reset day, seen from the day before', () => {
      expect(out('2026-10-07T22:00:00Z', '2026-10-08T21:00:00Z')).toEqual({ text: 'out ~Thu 9pm', tone: 'green' })
    })

    test('a run-out before the last day stays red, however late', () => {
      expect(out('2026-10-07T12:00:00Z', '2026-10-07T21:00:00Z')).toEqual({ text: 'out ~9pm', tone: 'red' })
    })

    // Today's own out time, from its pace since midnight: at noon with 80% used
    // at the start of the day, a reading of `used` runs the week out this many
    // seconds from now.
    const lastNoon = Date.parse('2026-10-08T12:00:00Z')
    const lastDaySnapshot: Snapshot = {
      date: '20261008',
      resetsAt: WEEK_RESET,
      usedAtStart: 80,
      startedAt: sec('2026-10-08T00:00:00Z'),
    }
    const usedFor = (outAt: string) => {
      const ahead = sec(outAt) - lastNoon / 1000
      return 80 + (20 * 43200) / (43200 + ahead)
    }
    const todayOut = (outAt: string, compactLayout = true, limits?: LimitPick) => {
      const line = render(payload({ week: usedFor(outAt) }), {
        nowMs: lastNoon,
        zone: 'utc',
        config: defaultConfig(),
        readSnapshot: () => lastDaySnapshot,
        compact: compactLayout,
        limits,
      })
      return outOf(line)
    }

    test("with no forecast, today's pace: red before 5pm, yellow to 8pm, green after", () => {
      expect(todayOut('2026-10-08T16:59:00Z')).toEqual({ text: 'out ~4:59pm', tone: 'red' })
      expect(todayOut('2026-10-08T17:00:00Z')).toEqual({ text: 'out ~5pm', tone: 'yellow' })
      expect(todayOut('2026-10-08T19:59:00Z')).toEqual({ text: 'out ~7:59pm', tone: 'yellow' })
      expect(todayOut('2026-10-08T20:00:00Z')).toEqual({ text: 'out ~8pm', tone: 'green' })
    })

    test("a forecast that nothing runs out overrides today's pace", () => {
      expect(todayOut('2026-10-08T16:59:00Z', true, { show: 'week' })).toBeUndefined()
      expect(todayOut('2026-10-08T16:59:00Z', true, { show: 'session' })).toBeUndefined()
    })

    test("the Go layout keeps today's out time red", () => {
      expect(todayOut('2026-10-08T20:00:00Z', false)).toEqual({ text: 'out ~8pm', tone: 'red' })
    })
  })

  test('a session that runs out says when', () => {
    const line = (outAt: string) => compact({ session: 80 }, defaultConfig(), { show: 'session', outAt: sec(outAt) })
    expect(outOf(line('2026-10-07T13:59:00Z'))).toEqual({ text: 'out ~1:45pm', tone: 'red' })
    expect(outOf(line('2026-10-07T13:00:00Z'))).toEqual({ text: 'out ~1pm', tone: 'red' })
    expect(outOf(line('2026-10-07T12:14:59Z'))).toEqual({ text: 'out ~12pm', tone: 'red' })
    expect(text(line('2026-10-07T13:59:00Z'))).toBe([...HEAD, `${TODAY_BAR} T 6 / 30  W 46  S 80  out ~1:45pm`, '59m'].join(DOT))
  })

  test('an out time inside the current step shows the exact minute, not a time already passed', () => {
    const outAt = (now: string, pick: LimitPick) =>
      outOf(compact({ session: 80 }, defaultConfig(), pick, { nowMs: Date.parse(now) }))
    expect(outAt('2026-10-07T13:52:00Z', { show: 'session', outAt: sec('2026-10-07T13:58:00Z') })).toEqual({
      text: 'out ~1:58pm',
      tone: 'red',
    })
    expect(outAt('2026-10-07T12:20:00Z', { show: 'week', outAt: sec('2026-10-07T12:50:00Z') })).toEqual({
      text: 'out ~12:50pm',
      tone: 'red',
    })
    // Rounding down to exactly now is not in the past.
    expect(outAt('2026-10-07T13:45:00Z', { show: 'session', outAt: sec('2026-10-07T13:58:00Z') })).toEqual({
      text: 'out ~1:45pm',
      tone: 'red',
    })
  })

  test('a pick without an out time adds nothing', () => {
    expect(text(compact({ session: 80 }, defaultConfig(), { show: 'session' }))).toBe(
      [...HEAD, `${TODAY_BAR} T 6 / 30  W 46  S 80`, '59m'].join(DOT),
    )
    expect(text(compact({}, defaultConfig(), { show: 'week' }))).toBe([...HEAD, USAGE, '59m'].join(DOT))
  })

  describe('presets and templates', () => {
    test('detailed: the bar and words, split into segments', () => {
      expect(text(compact({}, config({ preset: 'detailed' })))).toBe(
        [...HEAD, TODAY_BAR + ' today 6 of 30 +10 saved', 'week 46/100, 2d left', 'session 4%', '59m'].join(DOT),
      )
    })

    test("detailed, over budget: the bar's overage and tomorrow's budget", () => {
      const over = '\u2595' + BAR.repeat(5) + LIGHT.repeat(9) + '\u2502 today 35 of 30 \u2192 25 tmrw'
      expect(text(compact({ week: 75 }, config({ preset: 'detailed' }))).split(DOT)[3]).toBe(over)
    })

    test('minimal: usage and the warnings only', () => {
      expect(text(compact({}, config({ preset: 'minimal' })))).toBe('6/30')
      expect(text(compact({ context: 80 }, config({ preset: 'minimal' })))).toBe(['6/30', 'ctx 80%'].join(DOT))
      expect(
        text(compact({}, config({ preset: 'minimal' }), { show: 'week', outAt: sec('2026-10-08T21:40:00Z') })),
      ).toBe('6/30 out ~Thu')
    })

    test('line sets the segments and their order; usage sets the text', () => {
      const c = config({ line: 'usage project', usage: '{today.left} left of {budget}' })
      expect(text(compact({}, c))).toBe(['24 left of 30', 'paceline (dev)'].join(DOT))
    })

    test("today's budget counts down past zero once overspent", () => {
      const c = config({ line: 'usage', usage: '{today.left}' })
      expect(compact({ week: 75 }, c)).toEqual([[{ text: '-5', tone: 'red' }]])
    })

    test('the gauges fill as each limit is used, colored like their figure', () => {
      const c = config({ line: 'usage', usage: '{today.bar}|{week.bar}|{session.bar}' })
      expect(compact({ week: 80, session: 90 }, c)).toEqual([
        // Today: 40 of 30 spent, so over budget: full and red.
        [{ text: BAR.repeat(10), tone: 'red' }],
        [
          { text: BAR.repeat(8), tone: 'yellow' },
          { text: LIGHT.repeat(2), tone: 'dim' },
        ],
        [
          { text: BAR.repeat(9), tone: 'red' },
          { text: LIGHT, tone: 'dim' },
        ],
      ])
      // Nothing used is an empty, dim gauge; no reading is no gauge.
      expect(text(compact({ session: 0 }, config({ line: 'usage', usage: '{session.bar}' })))).toBe(g(0))
      expect(compact({ session: null }, config({ line: 'usage', usage: '{session.bar}' }))).toEqual([])
    })

    test('the left forms count down', () => {
      const c = config({ line: 'usage', usage: '{week.left} {session.left} {today.pct}%' })
      expect(text(compact({}, c))).toBe('54 96 20%')
    })

    test('out.in says how long until usage runs out', () => {
      const c = config({ line: 'usage', usage: 'T {today}[ {out.in}]' })
      expect(text(compact({}, c, { show: 'week', outAt: sec('2026-10-07T18:20:00Z') }))).toBe('T 6 out in ~6h')
      expect(text(compact({}, c, { show: 'week', outAt: sec('2026-10-07T12:40:00Z') }))).toBe('T 6 out in ~40m')
      expect(text(compact({}, c, { show: 'week' }))).toBe('T 6')
    })

    test('session.reset is the five-hour reset time, dim', () => {
      const c = config({ line: 'usage', usage: '[S {session}, resets {session.reset}]' })
      expect(text(compact({}, c))).toBe('S 4, resets 2:30pm')
      expect(compact({ session: null }, c)).toEqual([])
    })

    test('decimals: 1 shows tenths', () => {
      expect(text(compact({ week: 46.4 }, config({ decimals: 1 }))).split(DOT)[3]).toBe(`${TODAY_BAR} T 6.4 / 30.0  W 46.4  S 4.0`)
    })

    test('clock: 24h writes times as 18:00', () => {
      const c = config({ clock: '24h' })
      expect(outOf(compact({}, c, { show: 'week', outAt: sec('2026-10-07T18:20:00Z') }))?.text).toBe('out ~18:00')
    })

    test('thresholds: yellowAt and redAt, in percent used, move the colors', () => {
      // Today is 20% used: yellow past 10%, red past 15%.
      const today = (c: Config) => compact({}, c)[3].find(s => s.text === '6')?.tone
      expect(today(config({ thresholds: { yellowAt: 10 } }))).toBe('yellow')
      expect(today(config({ thresholds: { yellowAt: 10, redAt: 15 } }))).toBe('red')
    })
  })

  test('progress sits between cache and duration', () => {
    const step = (id: string, status: 'done' | 'active' | 'pending') => ({
      id,
      label: '#' + id,
      status,
      weight: 0,
      stages: [],
      stage: '',
    })
    const run: Run = {
      name: 'loop',
      phase: 'running',
      label: '',
      steps: [step('1', 'done'), step('2', 'active'), step('3', 'pending')],
      updatedAtMs: NOW,
    }
    const line = compact({ context: 80, cacheCold: true }, defaultConfig(), { show: 'week' }, { progress: () => run })
    expect(text(line)).toBe(
      [...HEAD, USAGE, 'ctx 80%', 'cache cold: ~2x', 'loop ' + FULL + FULL + EMPTY + ' #2 1/3', '59m'].join(DOT),
    )
  })

  test('a stage named like its step shows once, except in the Go layout', () => {
    const run: Run = {
      name: 'orc',
      phase: 'running',
      label: '',
      steps: [{ id: 'plan', label: 'plan', status: 'active', weight: 0, stages: ['Plan'], stage: 'Plan' }],
      updatedAtMs: NOW,
    }
    const inputs: Partial<RenderContext> = { progress: () => run }
    expect(text(compact({}, defaultConfig(), undefined, inputs))).toContain(' plan 0%')
    expect(text(compact({}, defaultConfig(), undefined, inputs))).not.toContain('plan Plan')
    expect(text(compact({}, defaultConfig(), undefined, { ...inputs, compact: false }))).toContain('plan Plan 0%')
  })

  describe('loop and batch', () => {
    const loopFile: LoopFile = {
      state: decodeLoopState(
        JSON.stringify({ phase: 'build', inFlight: 44, issues: [{ n: 43, status: 'done' }, { n: 44, status: 'pending' }] }),
      )!,
      mtimeMs: NOW - 60_000,
    }
    const batchState: BatchState = { commits: 3, issues: 7, reviews: [], sinceLastReview: 0 }
    const LOOP = 'loop ' + FULL + FULL + ' #44 1/2'
    const BATCH = '7 issues' + DOT + 'no review yet'
    const inputs: Partial<RenderContext> = { loop: () => loopFile, batch: () => batchState }

    test('sit after the other segments and before the duration, loop first', () => {
      expect(text(compact({}, defaultConfig(), undefined, inputs))).toBe([...HEAD, USAGE, LOOP, BATCH, '59m'].join(DOT))
    })

    test('each turns off with its own toggle', () => {
      const noLoop = defaultConfig()
      noLoop.segments.loop = false
      expect(text(compact({}, noLoop, undefined, inputs))).toBe([...HEAD, USAGE, BATCH, '59m'].join(DOT))
      const noBatch = defaultConfig()
      noBatch.segments.batch = false
      expect(text(compact({}, noBatch, undefined, inputs))).toBe([...HEAD, USAGE, LOOP, '59m'].join(DOT))
    })

    test('draw nothing when there is no loop or batch', () => {
      const none: Partial<RenderContext> = { loop: () => null, batch: () => null }
      expect(text(compact({}, defaultConfig(), undefined, none))).toBe([...HEAD, USAGE, '59m'].join(DOT))
    })

    test('the Go layout never draws them', () => {
      const ctx = { nowMs: NOW, zone: 'utc' as const, config: defaultConfig(), readSnapshot: () => SNAPSHOT }
      expect(toAnsi(render(payload(), { ...ctx, ...inputs }))).toBe(toAnsi(render(payload(), ctx)))
    })
  })

  describe('open issues', () => {
    const inputs: Partial<RenderContext> = { issues: () => 12 }

    test('sits right after the project, dim', () => {
      expect(text(compact({}, defaultConfig(), undefined, inputs))).toBe(
        [HEAD[0], '12 open', ...HEAD.slice(1), USAGE, '59m'].join(DOT),
      )
      expect(compact({}, defaultConfig(), undefined, inputs)[1]).toEqual([{ text: '12 open', tone: 'dim' }])
    })

    test('draws nothing with no count, or with its toggle off', () => {
      const none: Partial<RenderContext> = { issues: () => null }
      expect(text(compact({}, defaultConfig(), undefined, none))).toBe([...HEAD, USAGE, '59m'].join(DOT))
      const off = defaultConfig()
      off.segments.issues = false
      expect(text(compact({}, off, undefined, inputs))).toBe([...HEAD, USAGE, '59m'].join(DOT))
    })

    test('the Go layout never draws it', () => {
      const ctx = { nowMs: NOW, zone: 'utc' as const, config: defaultConfig(), readSnapshot: () => SNAPSHOT }
      expect(toAnsi(render(payload(), { ...ctx, ...inputs }))).toBe(toAnsi(render(payload(), ctx)))
    })
  })

  test('the Go layout ignores a pick', () => {
    const ctx = { nowMs: NOW, zone: 'utc' as const, config: defaultConfig(), readSnapshot: () => SNAPSHOT }
    const pick: LimitPick = { show: 'week', outAt: sec('2026-10-08T21:40:00Z') }
    expect(toAnsi(render(payload(), { ...ctx, limits: pick }))).toBe(toAnsi(render(payload(), ctx)))
  })

  test('with no rate limits there is no usage segment', () => {
    const p = payload()
    p.rateLimits = undefined
    const line = render(p, { nowMs: NOW, zone: 'utc', config: defaultConfig(), branch: () => 'dev', compact: true })
    expect(text(line)).toBe([...HEAD, '59m'].join(DOT))
  })
})

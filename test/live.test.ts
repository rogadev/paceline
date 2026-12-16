import type { SessionUsage } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import { bandTree, DEFAULT_BAND_STYLE, fitLine, lineWidth, type BandElements, type BandStyle } from '../src/band.ts'
import { defaultConfig, parseConfig } from '../src/config.ts'
import { chooseSnapshot, configDirFrom, renderLive, toLimit, toPayload, turnEffort } from '../src/live.ts'
import { decodeLoopState } from '../src/loop.ts'
import { modelName } from '../src/model.ts'
import { render, toAnsi, type Line } from '../src/render.ts'
import type { Activity } from '../src/forecast.ts'
import { clock, dateKey, duration, floorInDay } from '../src/timefmt.ts'

describe('modelName', () => {
  const cases: [string, string][] = [
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-sonnet-5-5[1m]', 'Sonnet 5.5'],
    ['claude-haiku-4-5-20251001', 'Haiku 4.5'],
    ['claude-3-5-haiku-20241022', 'Haiku 3.5'],
    ['claude-fable-5-1', 'Fable 5.1'],
    ['claude-opus-4', 'Opus 4'],
    ['gpt-oss', 'gpt-oss'],
    ['claude-unknown-1', 'claude-unknown-1'],
  ]
  for (const [id, want] of cases) test(id, () => expect(modelName(id)).toBe(want))
})

describe('config', () => {
  test('takes valid keys and ignores the rest', () => {
    const c = parseConfig(
      JSON.stringify({
        segments: { duration: false, nope: false },
        thresholds: { contextWarn: 60, headroomGreen: 400 },
        countDirection: { week: 'down', today: 'sideways' },
        projectSlots: { site: 4, bad: 13, frac: 1.5 },
        verbose: true,
      }),
    )
    expect(c.segments.duration).toBe(false)
    expect(c.thresholds.contextWarn).toBe(60)
    expect(c.thresholds.headroomGreen).toBe(30)
    expect(c.countDown).toEqual({ session: false, week: true, today: false })
    expect(c.projectSlots).toEqual({ site: 4 })
    expect(c.verbose).toBe(true)
    expect(c.limits).toBe('auto')
    expect(parseConfig('{"limits": "both"}').limits).toBe('both')
    expect(parseConfig('{"limits": "sideways"}').limits).toBe('auto')
  })

  test('turns the loop and batch segments on by default, each with its own key', () => {
    expect(defaultConfig().segments.loop).toBe(true)
    expect(defaultConfig().segments.batch).toBe(true)
    const c = parseConfig('{"segments": {"batch": false}}')
    expect(c.segments.batch).toBe(false)
    expect(c.segments.loop).toBe(true)
  })

  test('turns the issues segment on by default, with its own key and text', () => {
    expect(defaultConfig().segments.issues).toBe(true)
    expect(defaultConfig().issuesFormat).toBe('%n open')
    expect(parseConfig('{"segments": {"issues": false}}').segments.issues).toBe(false)
    expect(parseConfig('{"issuesFormat": "still %n issues open"}').issuesFormat).toBe('still %n issues open')
  })

  test('an issuesFormat without %n, of the wrong type, or cut short of %n keeps the default', () => {
    expect(parseConfig('{"issuesFormat": "issues"}').issuesFormat).toBe('%n open')
    expect(parseConfig('{"issuesFormat": 12}').issuesFormat).toBe('%n open')
    expect(parseConfig(JSON.stringify({ issuesFormat: 'x'.repeat(45) + '%n' })).issuesFormat).toBe('%n open')
  })

  test('an issuesFormat loses control characters and is capped at 40 characters', () => {
    expect(parseConfig(JSON.stringify({ issuesFormat: '%n\u001b[31m open' })).issuesFormat).toBe('%n[31m open')
    expect(parseConfig(JSON.stringify({ issuesFormat: '%n ' + 'y'.repeat(50) })).issuesFormat).toHaveLength(40)
  })

  test('the band defaults to the compact preset', () => {
    const c = defaultConfig()
    expect(c.preset).toBe('compact')
    expect(c.usage).toBe('{bar} T {today} / {budget}[ {tmrw}]  W {week}[  S {session}][  {out}]')
    expect(c.line).toEqual([
      'project',
      'issues',
      'model',
      'effort',
      'fast',
      'usage',
      'context',
      'cache',
      'progress',
      'loop',
      'batch',
      'duration',
    ])
    expect(c.separator).toBe(' \u00b7 ')
    expect(c.palette).toBe('standard')
    expect(c.clock).toBe('12h')
    expect(c.decimals).toBe(0)
    expect(c.notes).toEqual([])
  })

  test('a preset sets line and usage; line and usage override it', () => {
    const minimal = parseConfig('{"preset": "minimal"}')
    expect(minimal.line).toEqual(['usage', 'context', 'cache'])
    expect(minimal.usage).toBe('{today}/{budget}[ {out}]')
    const custom = parseConfig('{"preset": "minimal", "line": "usage, model", "usage": "{week}"}')
    expect(custom.line).toEqual(['usage', 'model'])
    expect(custom.usageNodes).toEqual([{ kind: 'var', name: 'week' }])
  })

  test('takes the style keys', () => {
    const c = parseConfig(
      JSON.stringify({ separator: ' | ', palette: 'colorblind', clock: '24h', decimals: 1, dropOrder: ['model', 'cache'] }),
    )
    expect([c.separator, c.palette, c.clock, c.decimals]).toEqual([' | ', 'colorblind', '24h', 1])
    expect(c.dropOrder).toEqual(['model', 'cache'])
    expect(parseConfig('{"dropOrder": []}').dropOrder).toEqual([])
  })

  test('thresholds in percent used replace the headroom keys', () => {
    const c = parseConfig('{"thresholds": {"yellowAt": 60, "redAt": 90}}')
    expect([c.thresholds.headroomGreen, c.thresholds.headroomYellow]).toEqual([40, 10])
    // One alone keeps the other's default: red past 85% used.
    expect(parseConfig('{"thresholds": {"yellowAt": 50}}').thresholds.headroomYellow).toBe(15)
  })

  test('a bad band value keeps the default and says why in notes', () => {
    const c = parseConfig(
      JSON.stringify({
        preset: 'huge',
        line: 'usage clock',
        usage: 'T {nope}',
        separator: '',
        palette: 'neon',
        clock: '25h',
        decimals: 2,
        dropOrder: ['model', 'model'],
        thresholds: { yellowAt: 90, redAt: 50 },
      }),
    )
    const d = defaultConfig()
    expect([c.preset, c.line, c.usage, c.separator, c.palette, c.clock, c.decimals, c.dropOrder]).toEqual([
      d.preset,
      d.line,
      d.usage,
      d.separator,
      d.palette,
      d.clock,
      d.decimals,
      d.dropOrder,
    ])
    expect(c.thresholds).toEqual(d.thresholds)
    expect(c.notes).toEqual([
      'preset is not one of compact, detailed, minimal; using the default',
      'line names an unknown segment, clock; using the default',
      'usage unknown variable {nope}; using the default',
      'separator is not 1 to 8 characters; using the default',
      'palette is not standard, colorblind, or none; using the default',
      'clock is not 12h or 24h; using the default',
      'decimals is not 0 or 1; using the default',
      'dropOrder names a segment twice; using the default',
      'thresholds has yellowAt above redAt; using the default',
    ])
  })

  test('a usage template past the length limit is refused, not cut short', () => {
    const c = parseConfig(JSON.stringify({ usage: '{today}' + 'x'.repeat(200) }))
    expect(c.usage).toBe(defaultConfig().usage)
    expect(c.notes).toEqual(['usage longer than 200 characters; using the default'])
  })

  test('a broken file or a section of the wrong type gives the defaults', () => {
    expect(parseConfig('{not json')).toEqual(defaultConfig())
    expect(parseConfig('{"segments": 5, "verbose": true}')).toEqual(defaultConfig())
  })
})

describe('time formatting', () => {
  const now = Date.parse('2026-09-24T10:00:00Z')
  test('clock', () => {
    expect(clock(Date.parse('2026-09-24T21:00:00Z') / 1000, now, 'utc')).toBe('9pm')
    expect(clock(Date.parse('2026-09-24T15:40:00Z') / 1000, now, 'utc')).toBe('3:40pm')
    expect(clock(Date.parse('2026-09-24T00:05:00Z') / 1000, now, 'utc')).toBe('12:05am')
    expect(clock(Date.parse('2026-09-25T21:00:00Z') / 1000, now, 'utc')).toBe('Fri 9pm')
  })
  test('duration rounds down, as the Go paceline does', () => {
    expect(duration(40_999)).toBe('40s')
    expect(duration(15 * 60_000 + 59_000)).toBe('15m')
    expect(duration(65 * 60_000)).toBe('1h5m')
  })
  test('rounds within a half-hour-offset day', () => {
    // Midnight in India (UTC+5:30). Stepping from the epoch would give 08:00Z.
    const dayStart = Date.parse('2026-10-06T18:30:00Z')
    expect(floorInDay(Date.parse('2026-10-07T08:10:00Z'), 60 * 60_000, dayStart)).toBe(
      Date.parse('2026-10-07T07:30:00Z'),
    )
  })
  test('dateKey reads the local day', () => {
    const local = new Date(2026, 0, 2, 23, 30).getTime()
    expect(dateKey(local, 'local')).toBe('20260102')
  })
})

const usage = (over: Partial<SessionUsage> = {}): SessionUsage =>
  ({
    startedAt: Date.parse('2026-09-24T09:44:00Z'),
    context: { window: 200_000, percent: 72 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 16, resetsAt: '2026-09-24T12:20:00Z' },
      { kind: 'seven_day', percentUsed: 4, resetsAt: '2026-09-27T07:00:00Z' },
    ],
    ...over,
  }) as SessionUsage

describe('live adapter', () => {
  const nowMs = Date.parse('2026-09-24T10:00:00Z')
  const figures = {
    usage: usage(),
    modelId: 'claude-opus-5-5',
    cwd: 'C:/r/techcentral',
    root: 'C:/r/techcentral',
    sessionId: 'abc',
    nowMs,
    settings: { effortLevel: 'high' },
  }

  test('builds the payload the renderer reads', () => {
    const p = toPayload(figures)
    expect(p.model).toEqual({ displayName: 'Opus 5.5' })
    expect(p.effort).toEqual({ level: 'high' })
    expect(p.fastMode).toBe(false)
    expect(p.rateLimits?.fiveHour).toEqual({ usedPercentage: 16, resetsAt: Date.parse('2026-09-24T12:20:00Z') / 1000 })
    expect(p.contextWindow).toEqual({ usedPercentage: 72 })
    expect(p.cost).toEqual({ totalDurationMs: 16 * 60_000 })
  })

  test('the latest turn effort wins over the setting', () => {
    expect(toPayload({ ...figures, effort: 'max' }).effort).toEqual({ level: 'max' })
  })

  test('the setting for the session model wins over the global setting', () => {
    const settings = { effortLevel: 'high', modelSettings: { 'claude-opus-5-5': { effortLevel: 'medium' } } }
    expect(toPayload({ ...figures, settings }).effort).toEqual({ level: 'medium' })
    expect(toPayload({ ...figures, modelId: 'claude-haiku-5-5', settings }).effort).toEqual({ level: 'high' })
  })

  test('a window with no reset time keeps its usage', () => {
    expect(toLimit({ kind: 'five_hour', percentUsed: 30 })).toEqual({ usedPercentage: 30, resetsAt: undefined })
    expect(toLimit(undefined)).toBe(undefined)
  })

  const state = { snapshot: null, branch: 'dev', place: null, run: null, activity: null, nowMs, batch: null, loop: null, issues: null }

  describe('effort from a hook event', () => {
    test("a tool event's effort level is recorded", () => {
      expect(turnEffort('high', { effort: { level: 'max' } })).toBe('max')
      expect(turnEffort(undefined, { effort: { level: 'low' } })).toBe('low')
    })

    test('an event with no effort keeps the cached level', () => {
      expect(turnEffort('high', {})).toBe('high')
      expect(turnEffort('high', { effort: {} })).toBe('high')
      expect(turnEffort(undefined, {})).toBe(undefined)
    })

    test('an empty level keeps the cached level', () => {
      expect(turnEffort('high', { effort: { level: '' } })).toBe('high')
    })

    test("a subagent's effort is ignored", () => {
      expect(turnEffort('high', { effort: { level: 'low' }, agent_id: 'agent-7' })).toBe('high')
      expect(turnEffort(undefined, { effort: { level: 'low' }, agent_id: 'agent-7' })).toBe(undefined)
    })

    test("CLAUDE_EFFORT wins over a hook event's level and the settings", () => {
      const settings = { effortLevel: 'high', modelSettings: { [figures.modelId]: { effortLevel: 'high' } } }
      const p = toPayload({ ...figures, settings, effort: 'high', envEffort: 'medium' })
      expect(p.effort).toEqual({ level: 'medium' })
    })

    test('an unset or blank CLAUDE_EFFORT falls back to the hook event, then the settings', () => {
      const settings = { effortLevel: 'high' }
      expect(toPayload({ ...figures, settings, effort: 'low', envEffort: ' ' }).effort).toEqual({ level: 'low' })
      expect(toPayload({ ...figures, settings }).effort).toEqual({ level: 'high' })
    })

    test('a quiet level recorded over high draws no effort label', () => {
      const drawn = (cached: string | undefined) =>
        toAnsi(renderLive(toPayload({ ...figures, effort: cached }), defaultConfig(), state).line, true)
      expect(drawn('high').includes('high')).toBe(true)
      const after = drawn(turnEffort('high', { effort: { level: 'medium' } }))
      expect(after.includes('high')).toBe(false)
      expect(after.includes('medium')).toBe(false)
    })
  })

  test('draws the loop and batch before the duration, and drops each when toggled off', () => {
    const loop = decodeLoopState(
      JSON.stringify({ phase: 'build', inFlight: 44, issues: [{ n: 43, status: 'done' }, { n: 44, status: 'pending' }] }),
    )
    const withBoth = {
      ...state,
      loop: loop && { state: loop, mtimeMs: nowMs - 60_000 },
      batch: { commits: 3, issues: 7, reviews: [], sinceLastReview: 0 as const },
    }
    const tail = ' \u00b7 loop \u25b0\u25b0 #44 1/2 \u00b7 7 issues \u00b7 no review yet \u00b7 16m'
    expect(toAnsi(renderLive(toPayload(figures), defaultConfig(), withBoth).line, true).endsWith(tail)).toBe(true)

    const off = defaultConfig()
    off.segments.loop = false
    off.segments.batch = false
    const plain = toAnsi(renderLive(toPayload(figures), off, withBoth).line, true)
    expect(plain.endsWith(' \u00b7 ctx 72% \u00b7 16m')).toBe(true)
    expect(plain.includes('loop')).toBe(false)
    expect(plain.includes('issues')).toBe(false)
  })

  test('draws the open-issue count after the project, in the configured text', () => {
    const drawn = (issues: number | null, config = defaultConfig()) =>
      toAnsi(renderLive(toPayload(figures), config, { ...state, issues }).line, true)
    const project = drawn(null).split(' \u00b7 ')[0]
    expect(drawn(12).startsWith(`${project} \u00b7 12 open \u00b7 `)).toBe(true)
    expect(drawn(0).startsWith(`${project} \u00b7 0 open \u00b7 `)).toBe(true)
    const custom = parseConfig('{"issuesFormat": "%n issues"}')
    expect(drawn(3, custom).includes(' \u00b7 3 issues \u00b7 ')).toBe(true)
    const off = parseConfig('{"segments": {"issues": false}}')
    expect(drawn(12, off)).toBe(drawn(null))
  })

  test('names the repository in place of a worktree folder', () => {
    const inWorktree = { ...figures, cwd: 'C:\\r\\estimator\\.claude\\worktrees\\agent-a40fbea553db26743' }
    const place = { name: 'estimator', worktree: true }
    const branch = 'worktree-agent-a40fbea553db26743'
    const drawn = toAnsi(renderLive(toPayload(inWorktree), defaultConfig(), { ...state, branch, place }).line, true)
    expect(drawn.startsWith('estimator (worktree: agent-a40f) \u00b7 Opus 5.5')).toBe(true)
  })

  test('names the repository in place of a subfolder', () => {
    const inSubfolder = { ...figures, cwd: 'C:\\r\\estimator\\src' }
    const place = { name: 'estimator', worktree: false }
    const drawn = toAnsi(renderLive(toPayload(inSubfolder), defaultConfig(), { ...state, place }).line, true)
    expect(drawn.startsWith('estimator (dev) \u00b7 Opus 5.5')).toBe(true)
  })

  test('renders the whole line, compact, and anchors today', () => {
    const p = toPayload(figures)
    const { line, save, pick } = renderLive(p, defaultConfig(), state)
    expect(save?.usedAtStart).toBe(4)
    // Neither limit runs out, so neither warns; the session ends its window
    // closer to 100%.
    expect(pick).toEqual({ show: 'session' })
    // Today's budget depends on the local time of day, which follows the time
    // zone the test runs in, so it and today's bar are matched rather than
    // spelled out.
    const text = toAnsi(line, true)
    expect(text.replace(/\u2595\S*/, 'BAR').replace(/ 0 \/ \d+ /, ' 0 / BUDGET ')).toBe(
      'techcentral (dev) \u00b7 Opus 5.5 \u00b7 high \u00b7 BAR T 0 / BUDGET  W 4  S 16 \u00b7 ctx 72% \u00b7 16m',
    )
  })

  test('returns each segment with the name of its part', () => {
    const { line, parts } = renderLive(toPayload(figures), defaultConfig(), state)
    expect(parts).toEqual(['project', 'model', 'effort', 'usage', 'context', 'duration'])
    expect(parts.length).toBe(line.length)
  })

  test('limits "both" still draws the session from its reading, with no forecast', () => {
    const config = defaultConfig()
    config.limits = 'both'
    const { line, pick } = renderLive(toPayload(figures), config, state)
    expect(pick).toBe(null)
    expect(toAnsi(line, true)).toMatch(/ \u00b7 \u2595\S* T 0 \/ \d+  W 4  S 16 \u00b7 /)
  })

  test('a week forecast to run out says when, at the end of the usage segment', () => {
    // Agents running around the clock: every hour active for a week, 14.4
    // points spent today, 40 points left, and two days to the reset.
    const now = Date.parse('2026-10-07T12:00:00Z')
    const activity: Activity = { days: {}, last: { session: 20, week: 60, changedAtMs: now - 60_000 } }
    for (let i = 1; i <= 7; i++) {
      activity.days[dateKey(now - i * 24 * 3600_000, 'local')] = { seen: 0xffffff, active: 0xffffff }
    }
    // Today so far: twelve active hours, counted in the zone the line renders in.
    const localHour = new Date(now).getHours()
    activity.days[dateKey(now, 'local')] = { seen: 0xffffff, active: (1 << localHour) - 1 }
    const weekReset = '2026-10-09T12:00:00Z'
    const p = toPayload({
      ...figures,
      nowMs: now,
      usage: usage({
        startedAt: now - 60 * 60_000,
        rateLimits: [
          { kind: 'five_hour', percentUsed: 20, resetsAt: '2026-10-07T15:00:00Z' },
          { kind: 'seven_day', percentUsed: 60, resetsAt: weekReset },
        ],
      }),
    })
    const snapshot = { date: dateKey(now, 'local'), resetsAt: Date.parse(weekReset) / 1000, usedAtStart: 45.6 }
    const { line, pick } = renderLive(p, defaultConfig(), { ...state, nowMs: now, snapshot, activity })
    expect(pick?.show).toBe('week')
    expect(pick?.outAt).toBeDefined()
    const usageSegment = line.find(segment => segment.some(s => s.text === ' T '))!
    const week = usageSegment.findIndex(s => s.text === '60')
    expect(week).toBeGreaterThan(0)
    expect(usageSegment.at(-1)!.text.startsWith('out ~')).toBe(true)
    expect(usageSegment.findIndex(s => s.text.startsWith('out ~'))).toBeGreaterThan(week)
  })

  test("the Go paceline's anchor wins only for the same day and week", () => {
    const week = { usedPercentage: 10, resetsAt: 1790499600 }
    const go = JSON.stringify({ date: '20260924', resetsAt: 1790499600, usedAtStart: 4 })
    const stored = { date: '20260924', resetsAt: 1790499600, usedAtStart: 6 }
    expect(chooseSnapshot(go, stored, '20260924', week)?.usedAtStart).toBe(4)
    expect(chooseSnapshot(go, stored, '20260925', week)?.usedAtStart).toBe(6)
    expect(chooseSnapshot(go, stored, '20260924', { ...week, resetsAt: 1 })?.usedAtStart).toBe(6)
    expect(chooseSnapshot(go, stored, '20260924', { ...week, usedPercentage: 2 })?.usedAtStart).toBe(6)
    expect(chooseSnapshot('{oops', 'nope', '20260924', week)).toBe(null)
  })

  test('config dir', () => {
    expect(configDirFrom({ claudeConfigDir: 'D:\\cfg\\' })).toBe('D:/cfg')
    expect(configDirFrom({ userProfile: 'C:\\Users\\me', home: '/c/Users/me' })).toBe('C:/Users/me/.claude')
    expect(configDirFrom({ home: '/home/me' })).toBe('/home/me/.claude')
    expect(configDirFrom({})).toBe('.claude')
  })
})

describe('band', () => {
  type Node = { type: string; props: Record<string, unknown> }
  const el: BandElements = {
    Box: props => ({ type: 'Box', props }) as never,
    Text: props => ({ type: 'Text', props }) as never,
  }
  const p = toPayload({
    usage: usage(),
    modelId: 'claude-opus-5-5',
    cwd: '/r/site',
    root: '/r/site',
    sessionId: 'abc',
    nowMs: Date.parse('2026-09-24T10:00:00Z'),
    settings: {},
  })
  const line = render(p, { nowMs: Date.parse('2026-09-24T10:00:00Z'), zone: 'utc', config: defaultConfig() })

  test('one wrapping row, a box per segment, dots between', () => {
    const tree = bandTree(line, el, 'terminal') as unknown as Node
    expect(tree.props.flexWrap).toBe('wrap')
    const segments = tree.props.children as Node[]
    expect(segments.length).toBe(line.length)
    const firstKids = segments[0].props.children as Node[]
    const secondKids = segments[1].props.children as Node[]
    expect(firstKids[0].props).toEqual({ color: 'cyan', children: ['Opus 5.5'] })
    expect(secondKids[0].props).toEqual({ color: '#767676', children: [' \u00b7 '] })
  })

  test('the terminal keeps its own palette; other surfaces get fixed colors', () => {
    const color = (surface: 'terminal' | 'desktop') => {
      const tree = bandTree(line, el, surface) as unknown as Node
      const kids = (tree.props.children as Node[])[0].props.children as Node[]
      return kids[0].props.color
    }
    expect(color('terminal')).toBe('cyan')
    expect(color('desktop')).toBe('#2f9fbf')
  })

  test('the terminal indents the band to line up with the rows under the prompt', () => {
    const pad = (surface: 'terminal' | 'desktop') =>
      (bandTree(line, el, surface) as unknown as Node).props.paddingLeft
    expect(pad('terminal')).toBe(2)
    expect(pad('desktop')).toBeUndefined()
  })

  test('draws the configured separator', () => {
    const style: BandStyle = { ...DEFAULT_BAND_STYLE, separator: ' | ' }
    const tree = bandTree(line, el, 'terminal', style) as unknown as Node
    const second = (tree.props.children as Node[])[1].props.children as Node[]
    expect(second[0].props).toEqual({ color: '#767676', children: [' | '] })
  })

  describe('palettes', () => {
    const one = (tone: 'green' | 'yellow' | 'red' | 'dim' | 'cyan', palette: BandStyle['palette'], surface: 'terminal' | 'desktop' = 'terminal') => {
      const tree = bandTree([[{ text: 'x', tone }]], el, surface, { ...DEFAULT_BAND_STYLE, palette }) as unknown as Node
      const { children: _, ...props } = ((tree.props.children as Node[])[0].props.children as Node[])[0].props
      return props
    }

    test('standard keeps the terminal palette', () => {
      expect(one('green', 'standard')).toEqual({ color: 'green' })
      expect(one('yellow', 'standard', 'desktop')).toEqual({ color: '#c99a1a' })
    })

    test('colorblind uses blue, orange, and bold vermilion', () => {
      expect(one('green', 'colorblind')).toEqual({ color: '#56b4e9' })
      expect(one('green', 'colorblind', 'desktop')).toEqual({ color: '#0072b2' })
      expect(one('yellow', 'colorblind')).toEqual({ color: '#e69f00' })
      expect(one('red', 'colorblind')).toEqual({ color: '#d55e00', bold: true })
      // Tones that carry no warning keep their colors.
      expect(one('cyan', 'colorblind')).toEqual({ color: 'cyan' })
    })

    test('none drops every color but keeps dim text gray', () => {
      expect(one('red', 'none')).toEqual({})
      expect(one('cyan', 'none')).toEqual({})
      expect(one('dim', 'none')).toEqual({ color: '#767676' })
    })
  })

  describe('fitting the width', () => {
    const seg = (text: string) => [{ text, tone: 'plain' as const }]
    // 10 + 3 + 5 + 3 + 6 + 3 + 3 = 33 cells.
    const wide: Line = [seg('paceline!!'), seg('Opus5'), seg('T 6/30'), seg('59m')]
    const parts = ['project', 'model', 'usage', 'duration'] as const
    const style: BandStyle = { ...DEFAULT_BAND_STYLE, dropOrder: ['duration', 'model', 'project'] }
    const kept = (columns: number) => fitLine(wide, parts, columns, style).parts

    test('measures segments and separators in cells', () => {
      expect(lineWidth(wide, ' \u00b7 ')).toBe(33)
      expect(lineWidth([], ' \u00b7 ')).toBe(0)
    })

    test('drops parts in dropOrder until the line fits', () => {
      expect(kept(33)).toEqual(['project', 'model', 'usage', 'duration'])
      expect(kept(32)).toEqual(['project', 'model', 'usage'])
      expect(kept(24)).toEqual(['project', 'usage'])
      expect(kept(10)).toEqual(['usage'])
    })

    test('never drops a part not in dropOrder; the band wraps it instead', () => {
      expect(kept(2)).toEqual(['usage'])
      expect(fitLine(wide, parts, 2, DEFAULT_BAND_STYLE).parts).toEqual([...parts])
    })

    test('the band leaves room for the indent and the [-] control', () => {
      const drawn = (columns: number) =>
        ((bandTree(wide, el, 'terminal', style, { parts, columns }) as unknown as Node).props.children as Node[]).length
      // 33 cells, plus 2 for the indent and 4 at the right edge.
      expect(drawn(39)).toBe(4)
      expect(drawn(38)).toBe(3)
      // Without part names to match, nothing is dropped.
      expect(((bandTree(wide, el, 'terminal', style, { parts: [], columns: 10 }) as unknown as Node).props.children as Node[]).length).toBe(4)
    })
  })
})

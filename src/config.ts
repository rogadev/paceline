/**
 * Reads paceline.json, the same file the Go paceline reads, and merges it
 * onto the defaults. Only known keys with the right type and range are taken,
 * so a malformed file degrades to the defaults instead of breaking the line.
 */

import { DEFAULT_ISSUES_FORMAT, parseIssuesFormat } from './issues.ts'
import { clean } from './sanitize.ts'
import { MAX_TEMPLATE_CHARS, parseTemplate, type Node } from './template.ts'

/** The band's segments, as `line` names them. */
export const LINE_PARTS = [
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
] as const

export type LinePart = (typeof LINE_PARTS)[number]

/** A named pair of `line` and `usage` values. */
export type Preset = { line: string; usage: string }

const FULL_LINE = 'project issues model effort fast usage context cache progress loop batch duration'

/** The presets `preset` picks from; `compact` is the default. */
export const PRESETS = {
  compact: { line: FULL_LINE, usage: 'T {today.bar} {today} / {budget}  W {week.bar} {week}[  S {session.bar} {session}][  {out}]' },
  detailed: {
    line: FULL_LINE,
    usage:
      '{bar} today {today} of {budget}[ {saved}][ {tmrw}] | week {week}/100, {week.days}[ | session {session}%][ | {out}]',
  },
  minimal: { line: 'usage context cache', usage: '{today}/{budget}[ {out}]' },
} satisfies Record<string, Preset>

export type PresetName = keyof typeof PRESETS

/** How the band colors its text. */
export type Palette = 'standard' | 'colorblind' | 'none'

/** The segments a narrow band drops first, first listed first. */
export const DEFAULT_DROP_ORDER: readonly LinePart[] = [
  'duration',
  'issues',
  'effort',
  'fast',
  'model',
  'batch',
  'loop',
  'progress',
  'project',
]

/** The longest `separator` taken, in characters. */
export const MAX_SEPARATOR_CHARS = 8

/** The segments that can be turned off. */
export type Segments = {
  model: boolean
  effort: boolean
  fastMode: boolean
  project: boolean
  branch: boolean
  session: boolean
  week: boolean
  today: boolean
  context: boolean
  cache: boolean
  duration: boolean
  progress: boolean
  /** The `/orc-loop` bar. Only the mod draws it; the Go paceline ignores the key. */
  loop: boolean
  /** The dev -> main review batch. Only the mod draws it; the Go paceline ignores the key. */
  batch: boolean
  /** The GitHub repository's open-issue count. Only the mod draws it; the Go paceline ignores the key. */
  issues: boolean
}

/** Per usage segment, whether it counts down what's left instead of up. */
export type CountDown = { session: boolean; week: boolean; today: boolean }

/**
 * The percentages where colors and warnings change. Usage colors are kept as
 * headroom, in percent left: paceline.json's `yellowAt` and `redAt`, in
 * percent used, are stored as `100 - yellowAt` and `100 - redAt`.
 */
export type Thresholds = {
  headroomGreen: number
  headroomYellow: number
  contextWarn: number
  contextCritical: number
}

/** paceline's merged configuration. */
export type Config = {
  segments: Segments
  thresholds: Thresholds
  countDown: CountDown
  /** Effort levels considered everyday; any other level gets a label. */
  quietEfforts: string[]
  /** Pins project folder names to color slots 0-11. */
  projectSlots: Record<string, number>
  /** Spells out the usage labels (`session 82% used`) instead of `s 82%`. */
  verbose: boolean
  /**
   * `auto` shows only the usage limit forecast to run out first; `both`
   * shows the session and the week, as the Go paceline does. The Go paceline
   * ignores this key.
   */
  limits: 'auto' | 'both'
  /** The open-issues segment's text, `%n` standing for the count. The Go paceline ignores this key. */
  issuesFormat: string
  /** The preset that `line` and `usage` fall back to. */
  preset: PresetName
  /** The band's segments, in order. */
  line: LinePart[]
  /** The usage segment's template, as written. */
  usage: string
  /** The usage template, parsed. */
  usageNodes: Node[]
  /** What the band draws between segments. */
  separator: string
  palette: Palette
  /** How times are written: `7:24pm` or `19:24`. */
  clock: '12h' | '24h'
  /** Decimal places in the usage figures. */
  decimals: 0 | 1
  /** The segments a narrow band drops, first listed first. */
  dropOrder: LinePart[]
  /** Values in paceline.json that were not taken, and why. /paceline-debug shows them. */
  notes: string[]
}

/** Parses a list of segment names separated by spaces or commas, or says what is wrong with it. */
export function parseLine(v: string): LinePart[] | string {
  const names = v.split(/[\s,]+/).filter(n => n !== '')
  if (names.length === 0) return 'names no segments'
  for (const n of names) {
    if (!(LINE_PARTS as readonly string[]).includes(n)) return `names an unknown segment, ${n}`
  }
  if (new Set(names).size !== names.length) return 'names a segment twice'
  return names as LinePart[]
}

// A preset's `line` and `usage`, parsed. The presets are known to parse.
function presetValues(name: PresetName): Pick<Config, 'line' | 'usage' | 'usageNodes'> {
  const p: Preset = PRESETS[name]
  const parsed = parseTemplate(p.usage)
  return {
    line: parseLine(p.line) as LinePart[],
    usage: p.usage,
    usageNodes: 'nodes' in parsed ? parsed.nodes : [],
  }
}

/** Returns the built-in configuration. */
export function defaultConfig(): Config {
  return {
    segments: {
      model: true,
      effort: true,
      fastMode: true,
      project: true,
      branch: true,
      session: false,
      week: true,
      today: true,
      context: true,
      cache: true,
      duration: true,
      progress: true,
      loop: true,
      batch: true,
      issues: true,
    },
    thresholds: { headroomGreen: 30, headroomYellow: 15, contextWarn: 70, contextCritical: 85 },
    countDown: { session: false, week: false, today: false },
    quietEfforts: ['low', 'medium'],
    projectSlots: {},
    verbose: false,
    limits: 'auto',
    issuesFormat: DEFAULT_ISSUES_FORMAT,
    preset: 'compact',
    ...presetValues('compact'),
    separator: ' \u00b7 ',
    palette: 'standard',
    clock: '12h',
    decimals: 0,
    dropOrder: [...DEFAULT_DROP_ORDER],
    notes: [],
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

// A JSON null reads as the zero value, the way the Go loader decodes it, so
// both versions agree on the same file.
const asBool = (v: unknown) => (typeof v === 'boolean' ? v : v === null ? false : undefined)
const asNumber = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? v : v === null ? 0 : undefined

/** Merges a parsed paceline.json document onto the defaults. */
export function mergeConfig(doc: unknown): Config {
  const c = defaultConfig()
  if (!isObject(doc)) return c
  // A section of the wrong type makes the Go loader fall back to the defaults
  // for the whole file; match it.
  const sections = ['segments', 'thresholds', 'countDirection', 'projectSlots'] as const
  if (sections.some(k => doc[k] !== undefined && doc[k] !== null && !isObject(doc[k]))) return c

  for (const [key, raw] of Object.entries((doc.segments as Record<string, unknown>) ?? {})) {
    const v = asBool(raw)
    if (key in c.segments && v !== undefined) c.segments[key as keyof Segments] = v
  }

  for (const [key, raw] of Object.entries((doc.thresholds as Record<string, unknown>) ?? {})) {
    const v = asNumber(raw)
    if (key in c.thresholds && v !== undefined && v >= 0 && v <= 100) {
      c.thresholds[key as keyof Thresholds] = v
    }
  }

  for (const [key, raw] of Object.entries((doc.countDirection as Record<string, unknown>) ?? {})) {
    if (key in c.countDown && (raw === 'up' || raw === 'down')) {
      c.countDown[key as keyof CountDown] = raw === 'down'
    }
  }

  const efforts = doc.quietEfforts
  if (Array.isArray(efforts) && efforts.every(e => typeof e === 'string' || e === null)) {
    c.quietEfforts = efforts.map(e => e ?? '')
  }

  for (const [name, raw] of Object.entries((doc.projectSlots as Record<string, unknown>) ?? {})) {
    const v = asNumber(raw)
    if (v !== undefined && Number.isInteger(v) && v >= 0 && v < 12) c.projectSlots[name] = v
  }

  const verbose = asBool(doc.verbose)
  if (verbose !== undefined) c.verbose = verbose

  if (doc.limits === 'auto' || doc.limits === 'both') c.limits = doc.limits

  c.issuesFormat = parseIssuesFormat(doc.issuesFormat) ?? c.issuesFormat
  mergeBand(c, doc)
  return c
}

// The band's keys: the preset, the two templates, and how the band draws.
// A value that can't be used is noted and left at its default.
function mergeBand(c: Config, doc: Record<string, unknown>) {
  const note = (key: string, why: string) => c.notes.push(`${key} ${why}; using the default`)

  if (doc.preset !== undefined) {
    if (typeof doc.preset === 'string' && Object.hasOwn(PRESETS, doc.preset)) c.preset = doc.preset as PresetName
    else note('preset', `is not one of ${Object.keys(PRESETS).join(', ')}`)
  }
  Object.assign(c, presetValues(c.preset))

  if (doc.line !== undefined) {
    const line = typeof doc.line === 'string' ? parseLine(doc.line) : 'is not a string'
    if (typeof line === 'string') note('line', line)
    else c.line = line
  }

  if (doc.usage !== undefined) {
    // Cleaned to one character past the limit, so a long template is refused
    // as too long rather than cut short.
    const parsed =
      typeof doc.usage === 'string'
        ? parseTemplate(clean(doc.usage, MAX_TEMPLATE_CHARS + 1))
        : { error: 'is not a string' }
    if ('error' in parsed) note('usage', parsed.error)
    else {
      c.usage = clean(doc.usage as string, MAX_TEMPLATE_CHARS)
      c.usageNodes = parsed.nodes
    }
  }

  if (doc.separator !== undefined) {
    const sep = typeof doc.separator === 'string' ? clean(doc.separator, MAX_SEPARATOR_CHARS + 1) : ''
    if (sep === '' || [...sep].length > MAX_SEPARATOR_CHARS) {
      note('separator', `is not 1 to ${MAX_SEPARATOR_CHARS} characters`)
    } else c.separator = sep
  }

  if (doc.palette !== undefined) {
    if (doc.palette === 'standard' || doc.palette === 'colorblind' || doc.palette === 'none') c.palette = doc.palette
    else note('palette', 'is not standard, colorblind, or none')
  }

  if (doc.clock !== undefined) {
    if (doc.clock === '12h' || doc.clock === '24h') c.clock = doc.clock
    else note('clock', 'is not 12h or 24h')
  }

  if (doc.decimals !== undefined) {
    if (doc.decimals === 0 || doc.decimals === 1) c.decimals = doc.decimals
    else note('decimals', 'is not 0 or 1')
  }

  // An empty list is allowed: nothing is dropped, and a long line wraps.
  if (doc.dropOrder !== undefined) {
    const names =
      Array.isArray(doc.dropOrder) && doc.dropOrder.every(n => typeof n === 'string')
        ? doc.dropOrder.length === 0
          ? []
          : parseLine(doc.dropOrder.join(' '))
        : 'is not a list of segment names'
    if (typeof names === 'string') note('dropOrder', names)
    else c.dropOrder = names
  }

  // Usage colors in percent used. Each replaces its headroom key, read above.
  const th = isObject(doc.thresholds) ? doc.thresholds : {}
  const percentUsed = (key: 'yellowAt' | 'redAt') => {
    const v = th[key]
    if (v === undefined) return undefined
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100) return v
    note(`thresholds.${key}`, 'is not a number from 0 to 100')
    return undefined
  }
  const yellowAt = percentUsed('yellowAt') ?? 100 - c.thresholds.headroomGreen
  const redAt = percentUsed('redAt') ?? 100 - c.thresholds.headroomYellow
  if (yellowAt > redAt) note('thresholds', 'has yellowAt above redAt')
  else {
    c.thresholds.headroomGreen = 100 - yellowAt
    c.thresholds.headroomYellow = 100 - redAt
  }
}

/** Parses and merges paceline.json text; text that is not JSON gives the defaults. */
export function parseConfig(text: string): Config {
  try {
    return mergeConfig(JSON.parse(text))
  } catch {
    return defaultConfig()
  }
}

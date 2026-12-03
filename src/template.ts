/**
 * The usage template: the text of the band's usage segment, set in
 * paceline.json as `usage`.
 *
 * A template is literal text with three kinds of markup:
 *
 * - `{name}` draws a variable (see USAGE_VARS). A variable with no value, such
 *   as `{session}` on an account with no five-hour limit, draws nothing.
 * - `[...]` is an optional group: it draws only when every variable inside it
 *   has a value, so a label inside it disappears with its number.
 * - `|` starts a new band segment, drawn after the band's separator.
 *
 * A backslash makes the next character literal (`\[`, `\|`). Literal text is
 * drawn dim; each variable brings its own color. A segment with no variable
 * left in it is dropped, so a line with no usage readings draws nothing.
 */

import type { Segment, Span } from './render.ts'

/** Every variable a template may name. */
export const USAGE_VARS = [
  'today',
  'today.left',
  'today.pct',
  'budget',
  'week',
  'week.left',
  'week.days',
  'session',
  'session.left',
  'session.reset',
  'out',
  'out.in',
  'saved',
  'tmrw',
  'bar',
  'today.bar',
  'week.bar',
  'session.bar',
] as const

export type UsageVar = (typeof USAGE_VARS)[number]

/** One parsed piece of a template. */
export type Node =
  | { kind: 'text'; text: string }
  | { kind: 'var'; name: UsageVar }
  | { kind: 'break' }
  | { kind: 'group'; nodes: Node[] }

/** The longest template taken, in characters. */
export const MAX_TEMPLATE_CHARS = 200

const KNOWN = new Set<string>(USAGE_VARS)
const SPECIAL = new Set(['{', '}', '[', ']', '|', '\\'])

/** Parses a template, or says what is wrong with it. */
export function parseTemplate(source: string): { nodes: Node[] } | { error: string } {
  if ([...source].length > MAX_TEMPLATE_CHARS) return { error: `longer than ${MAX_TEMPLATE_CHARS} characters` }
  let i = 0

  // Reads nodes up to `close` (or the end, at the top level).
  const sequence = (close: ']' | null): Node[] | string => {
    const nodes: Node[] = []
    let text = ''
    const flush = () => {
      if (text !== '') nodes.push({ kind: 'text', text })
      text = ''
    }
    while (i < source.length) {
      const ch = source[i]
      if (ch === '\\' && i + 1 < source.length && SPECIAL.has(source[i + 1])) {
        text += source[i + 1]
        i += 2
      } else if (ch === '{') {
        const end = source.indexOf('}', i)
        if (end < 0) return 'a { with no closing }'
        const name = source.slice(i + 1, end).trim()
        if (!KNOWN.has(name)) return `unknown variable {${name}}`
        flush()
        nodes.push({ kind: 'var', name: name as UsageVar })
        i = end + 1
      } else if (ch === '[') {
        i++
        const inner = sequence(']')
        if (typeof inner === 'string') return inner
        flush()
        nodes.push({ kind: 'group', nodes: inner })
      } else if (ch === ']') {
        if (close !== ']') return 'a ] with no opening ['
        flush()
        i++
        return nodes
      } else if (ch === '}') {
        return 'a } with no opening {'
      } else if (ch === '|') {
        flush()
        nodes.push({ kind: 'break' })
        i++
      } else {
        text += ch
        i++
      }
    }
    if (close !== null) return 'a [ with no closing ]'
    flush()
    return nodes
  }

  const nodes = sequence(null)
  return typeof nodes === 'string' ? { error: nodes } : { nodes }
}

type Item = { span: Span; literal: boolean } | 'break'

/**
 * Draws a parsed template. `value` gives a variable's spans, or null when it
 * has no value.
 */
export function renderTemplate(nodes: Node[], value: (name: UsageVar) => Span[] | null): Segment[] {
  // A group that names a variable with no value draws nothing. At the top
  // level, such a variable is skipped and the text around it stays.
  const expand = (list: Node[], optional: boolean): Item[] | null => {
    const out: Item[] = []
    for (const n of list) {
      if (n.kind === 'text') out.push({ span: { text: n.text, tone: 'dim' }, literal: true })
      else if (n.kind === 'break') out.push('break')
      else if (n.kind === 'group') out.push(...(expand(n.nodes, true) ?? []))
      else {
        const spans = value(n.name)
        if (spans === null) {
          if (optional) return null
          continue
        }
        out.push(...spans.map(span => ({ span, literal: false })))
      }
    }
    return out
  }

  const segments: Segment[] = []
  let current: { span: Span; literal: boolean }[] = []
  const close = () => {
    if (current.some(item => !item.literal)) segments.push(trim(current))
    current = []
  }
  for (const item of expand(nodes, false) ?? []) {
    if (item === 'break') close()
    else current.push(item)
  }
  close()
  return segments
}

// Drops the spaces a segment's literal text starts or ends with: the band's
// separator already spaces segments apart.
function trim(items: { span: Span; literal: boolean }[]): Segment {
  const spans = items.map(item => ({ ...item.span }))
  const first = items.findIndex(item => !(item.literal && item.span.text.trim() === ''))
  let last = items.length - 1
  while (last > first && items[last].literal && items[last].span.text.trim() === '') last--
  const kept = spans.slice(first, last + 1)
  if (items[first].literal) kept[0].text = kept[0].text.trimStart()
  if (items[last].literal) kept[kept.length - 1].text = kept[kept.length - 1].text.trimEnd()
  return kept.filter(s => s.text !== '')
}

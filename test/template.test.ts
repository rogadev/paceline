import { describe, expect, test } from 'claude-code/testing'

import type { Span } from '../src/render.ts'
import { MAX_TEMPLATE_CHARS, parseTemplate, renderTemplate, type Node, type UsageVar } from '../src/template.ts'

const parse = (source: string): Node[] => {
  const r = parseTemplate(source)
  if ('error' in r) throw new Error(r.error)
  return r.nodes
}
const errorOf = (source: string) => {
  const r = parseTemplate(source)
  return 'error' in r ? r.error : null
}

// today 6, budget 30; no session reading.
const VALUES: Partial<Record<UsageVar, Span[]>> = {
  today: [{ text: '6', tone: 'green' }],
  budget: [{ text: '30', tone: 'plain' }],
  week: [{ text: '46', tone: 'green' }],
}
const draw = (source: string) => renderTemplate(parse(source), name => VALUES[name] ?? null)
const plain = (source: string) => draw(source).map(segment => segment.map(s => s.text).join(''))

describe('parseTemplate', () => {
  test('reads text, variables, groups, and segment breaks', () => {
    expect(parse('T {today}[ S {session}]|x')).toEqual([
      { kind: 'text', text: 'T ' },
      { kind: 'var', name: 'today' },
      { kind: 'group', nodes: [{ kind: 'text', text: ' S ' }, { kind: 'var', name: 'session' }] },
      { kind: 'break' },
      { kind: 'text', text: 'x' },
    ])
  })

  test('allows spaces inside the braces', () => {
    expect(parse('{ today }')).toEqual([{ kind: 'var', name: 'today' }])
  })

  test('a backslash makes the next markup character literal', () => {
    expect(parse('\\[{today}\\] \\| \\{ \\\\')).toEqual([
      { kind: 'text', text: '[' },
      { kind: 'var', name: 'today' },
      { kind: 'text', text: '] | { \\' },
    ])
    // Before any other character, a backslash is itself.
    expect(parse('a\\b')).toEqual([{ kind: 'text', text: 'a\\b' }])
  })

  test('names what is wrong', () => {
    expect(errorOf('{nope}')).toBe('unknown variable {nope}')
    expect(errorOf('{today')).toBe('a { with no closing }')
    expect(errorOf('today}')).toBe('a } with no opening {')
    expect(errorOf('[{today}')).toBe('a [ with no closing ]')
    expect(errorOf('{today}]')).toBe('a ] with no opening [')
    expect(errorOf('x'.repeat(MAX_TEMPLATE_CHARS + 1))).toBe(`longer than ${MAX_TEMPLATE_CHARS} characters`)
    expect(errorOf('x'.repeat(MAX_TEMPLATE_CHARS))).toBe(null)
  })
})

describe('renderTemplate', () => {
  test('draws literal text dim and each variable in its own tone', () => {
    expect(draw('T {today} / {budget}')).toEqual([
      [
        { text: 'T ', tone: 'dim' },
        { text: '6', tone: 'green' },
        { text: ' / ', tone: 'dim' },
        { text: '30', tone: 'plain' },
      ],
    ])
  })

  test('a group with a missing variable draws nothing, label included', () => {
    expect(plain('T {today}[  S {session}][  W {week}]')).toEqual(['T 6  W 46'])
  })

  test('a missing variable outside a group is skipped and its text stays', () => {
    expect(plain('{today} {session}!')).toEqual(['6 !'])
  })

  test('| splits segments and trims the space at their edges', () => {
    expect(plain('T {today} | W {week} ')).toEqual(['T 6', 'W 46'])
  })

  test('a segment with no variable drawn is dropped', () => {
    expect(plain('T {today}|just text|[S {session}]')).toEqual(['T 6'])
    expect(renderTemplate(parse('S {session}'), () => null)).toEqual([])
  })

  test('nested groups drop with their innermost missing variable only', () => {
    expect(plain('{today}[ of {budget}[ S {session}]]')).toEqual(['6 of 30'])
  })
})

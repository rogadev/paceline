/** Draws the line as elements in the band above the prompt. */

import type { RenderElement, RenderSurface } from 'claude-code'

import type { RGB } from './color.ts'
import type { LinePart, Palette } from './config.ts'
import { MUTED_RED, type Line, type Span, type Tone } from './render.ts'

/** The element constructors the band needs from `$.ui.resolve(e)`. */
export type BandElements = {
  Box: (props: Record<string, unknown>) => RenderElement
  Text: (props: Record<string, unknown>) => RenderElement
}

/** How the band draws a line, from the config. */
export type BandStyle = {
  separator: string
  palette: Palette
  /** The segments dropped first when the line is too wide, first listed first. */
  dropOrder: readonly LinePart[]
}

export const DEFAULT_BAND_STYLE: BandStyle = { separator: ' \u00b7 ', palette: 'standard', dropOrder: [] }

const hex = (c: RGB) => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('')

// The terminal draws named tones in its own palette, as the Go paceline's
// ANSI codes do. Other surfaces get fixed colors that read on light and dark.
const SURFACE_TONES: Record<string, string> = { green: '#2e9e44', yellow: '#c99a1a', cyan: '#2f9fbf' }

// The colorblind palette, from Okabe and Ito's set: blue, orange, and
// vermilion, which differ in lightness as well as hue. The terminal gets the
// light sky blue, which reads on its dark background; other surfaces get the
// deeper blue. Red is bold too, so the warning never rests on color alone.
const COLORBLIND: Record<'green' | 'yellow' | 'red', string> = { green: '#0072b2', yellow: '#e69f00', red: '#d55e00' }
const COLORBLIND_TERMINAL_GREEN = '#56b4e9'

// In the band, `dimColor` and the theme's `inactive` key both draw as plain
// text (seen on Claude Code 2.1.296), far brighter than the ANSI dim the Go
// line uses. A fixed mid gray, Windows Terminal's "bright black", matches that
// look and stays readable on light backgrounds too.
const DIM = { color: '#767676' }

// Claude Code indents its own rows under the prompt (the status line, the
// mode line) two columns from the edge; the band lines up with them.
const TERMINAL_INDENT = 2

// Columns kept free at the band's right edge, where Claude Code draws its own
// `[-]` control.
const RIGHT_RESERVE = 4

function textProps(tone: Tone, surface: RenderSurface, palette: Palette): Record<string, unknown> {
  if (tone === 'plain') return {}
  if (tone === 'dim') return DIM
  if (palette === 'none') return {}
  if (palette === 'colorblind' && (tone === 'green' || tone === 'yellow' || tone === 'red')) {
    if (tone === 'red') return { color: COLORBLIND.red, bold: true }
    return { color: tone === 'green' && surface === 'terminal' ? COLORBLIND_TERMINAL_GREEN : COLORBLIND[tone] }
  }
  if (tone === 'red') return { color: hex(MUTED_RED) }
  if (typeof tone !== 'string') return { color: hex(tone) }
  return { color: surface === 'terminal' ? tone : SURFACE_TONES[tone] }
}

const width = (text: string) => [...text].length

/** The line's width in cells, segments joined by `separator`. Every glyph it draws is one cell wide. */
export function lineWidth(line: Line, separator: string): number {
  const cells = line.reduce((sum, segment) => sum + segment.reduce((n, s) => n + width(s.text), 0), 0)
  return cells + Math.max(line.length - 1, 0) * width(separator)
}

/**
 * Drops whole segments until the line fits in `columns` cells: every segment
 * of the first part in `dropOrder` that is still drawn, then the next. A part
 * not in `dropOrder` is never dropped, so a line that still doesn't fit wraps
 * between segments. `parts` names each segment of `line`.
 */
export function fitLine(
  line: Line,
  parts: readonly LinePart[],
  columns: number,
  style: BandStyle,
): { line: Line; parts: LinePart[] } {
  let kept = line.map((segment, i) => ({ segment, part: parts[i] }))
  const fits = () => lineWidth(kept.map(k => k.segment), style.separator) <= columns
  for (const drop of style.dropOrder) {
    if (fits()) break
    kept = kept.filter(k => k.part !== drop)
  }
  return { line: kept.map(k => k.segment), parts: kept.map(k => k.part) }
}

/**
 * Builds the band's tree: one row that wraps between segments, never inside
 * one. Given the segments' part names and the viewport's width, it first drops
 * segments by the style's `dropOrder` so the row fits; whatever still doesn't
 * fit moves whole segments to the next row.
 */
export function bandTree(
  line: Line,
  el: BandElements,
  surface: RenderSurface,
  style: BandStyle = DEFAULT_BAND_STYLE,
  fit?: { parts: readonly LinePart[]; columns: number },
): RenderElement {
  const indent = surface === 'terminal' ? TERMINAL_INDENT : 0
  const drawn =
    fit && fit.parts.length === line.length
      ? fitLine(line, fit.parts, fit.columns - indent - RIGHT_RESERVE, style).line
      : line
  const text = (s: Span) => {
    const props = textProps(s.tone, surface, style.palette)
    return el.Text({ ...props, ...(s.bold ? { bold: true } : {}), children: [s.text] })
  }
  return el.Box({
    flexDirection: 'row',
    flexWrap: 'wrap',
    ...(indent > 0 ? { paddingLeft: indent } : {}),
    children: drawn.map((segment, i) =>
      el.Box({
        flexDirection: 'row',
        flexShrink: 0,
        children: [...(i === 0 ? [] : [el.Text({ ...DIM, children: [style.separator] })]), ...segment.map(text)],
      }),
    ),
  })
}

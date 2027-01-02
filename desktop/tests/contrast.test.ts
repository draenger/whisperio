import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

// Reads the real tokens.css and checks WCAG AA (4.5:1) for every theme and accent.
const css = readFileSync(join(__dirname, '../docs/design/tokens.css'), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '')
const blocks = Array.from(css.matchAll(/([^{}]+)\{([^}]*)\}/g)).map((m) => ({
  selector: m[1].trim(),
  vars: Object.fromEntries(Array.from(m[2].matchAll(/--wsp-([\w-]+):\s*([^;]+);/g)).map((v) => [v[1], v[2].trim()]))
}))

function tokens(theme: 'dark' | 'light', accent: string): Record<string, string> {
  const order = [
    ':root',
    ...(theme === 'light' ? [":root[data-theme='light']"] : []),
    `:root[data-accent='${accent}']`,
    ...(theme === 'light' ? [`:root[data-theme='light'][data-accent='${accent}']`] : [])
  ]
  return Object.assign({}, ...order.map((s) => blocks.find((b) => b.selector === s)?.vars ?? {}))
}

type RGB = number[]
const hex = (h: string): RGB => {
  expect(h).toMatch(/^#[0-9a-f]{6}$/i)
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
}
const luminance = (c: RGB): number => {
  const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: RGB, b: RGB): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const on = (base: RGB, top: RGB, alpha: number): RGB => base.map((v, i) => top[i] * alpha + v * (1 - alpha))

describe('text contrast is at least 4.5:1', () => {
  for (const theme of ['dark', 'light'] as const) {
    for (const accent of ['graphite', 'blue', 'teal', 'emerald', 'amber']) {
      it(`${theme} / ${accent}`, () => {
        const t = tokens(theme, accent)
        const card = hex(t['bg-secondary'])
        const tint = t['accent-rgb'].split(',').map(Number)
        const activeTab = card.map((v, i) => tint[i] * 0.13 + v * 0.87)
        const pairs: Record<string, [RGB, RGB]> = {
          'muted on page': [hex(t['text-muted']), hex(t['bg'])],
          'muted on card': [hex(t['text-muted']), card],
          'muted on chip': [hex(t['text-muted']), hex(t['bg-tertiary'])],
          'accent on card': [hex(t['accent']), card],
          'update ready on page': [hex(t['accent-light']), hex(t['bg'])],
          'text on accent': [hex(t['accent-ink']), hex(t['accent'])],
          'active tab': [hex(t['accent-light']), activeTab],
          'danger on card': [hex(t['danger']), card],
          'text on danger': [hex(t['bg']), hex(t['danger'])],
          'success on card': [hex(t['success']), card],
          'danger on its tint': [hex(t['danger']), on(hex(t['bg']), hex(t['danger']), 0.1)],
          'success on its tint': [hex(t['success']), on(hex(t['bg']), hex(t['success']), 0.1)]
        }
        const low = Object.entries(pairs).map(([name, [a, b]]) => `${name} ${contrast(a, b).toFixed(2)}`).filter((s) => Number(s.split(' ').pop()) < 4.5)
        expect(low).toEqual([])
      })
    }
  }
})

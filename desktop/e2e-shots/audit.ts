/**
 * In-page checks that need no extra dependency. Runs inside the window via
 * page.evaluate, so it must not reference anything outside its own body.
 */
export interface AuditResult {
  /** Controls a screen reader would announce without a name. */
  unnamed: string[]
  /** Text below WCAG AA contrast (4.5:1, or 3:1 for large text). */
  lowContrast: { text: string; ratio: number; color: string; background: string }[]
  /** Text cut off by its own box. */
  clipped: string[]
  /** Clickable targets smaller than 24x24 px (WCAG 2.2 AA). */
  smallTargets: string[]
}

export function auditPage(): AuditResult {
  const visible = (el: Element): boolean => {
    const r = el.getBoundingClientRect()
    const st = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0'
  }
  const short = (el: Element): string => {
    const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)
    return `${el.tagName.toLowerCase()}${text ? ` "${text}"` : ''}${el.getAttribute('title') ? ` [${el.getAttribute('title')}]` : ''}`
  }

  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  /** Any CSS color, including color-mix() output, as [r, g, b, a]. */
  const parse = (css: string): [number, number, number, number] => {
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = '#000'
    ctx.fillStyle = css
    ctx.fillRect(0, 0, 1, 1)
    const d = ctx.getImageData(0, 0, 1, 1).data
    return [d[0], d[1], d[2], d[3] / 255]
  }
  type RGB = [number, number, number]
  const over = (top: [number, number, number, number], under: RGB): RGB =>
    [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])) as RGB
  const background = (el: Element): RGB => {
    const chain: Element[] = []
    for (let e: Element | null = el; e; e = e.parentElement) chain.unshift(e)
    let color: RGB = [255, 255, 255]
    for (const e of chain) color = over(parse(getComputedStyle(e).backgroundColor), color)
    return color
  }
  const luminance = (c: RGB): number => {
    const [r, g, b] = c.map((v) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }

  const unnamed: string[] = []
  const smallTargets: string[] = []
  for (const el of document.querySelectorAll('button, input, select, textarea, a[href], [role="button"], [role="option"], [role="switch"]')) {
    if (!visible(el)) continue
    const field = el as HTMLInputElement
    const byId = (el.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join('')
    const label = field.labels ? Array.from(field.labels).map((l) => l.textContent ?? '').join('') : ''
    const own = /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) ? '' : (el.textContent ?? '')
    // Symbols such as "×" are not a name; a placeholder is not one either.
    const name = `${el.getAttribute('aria-label') ?? ''}${byId}${label}${own}${el.getAttribute('title') ?? ''}`
    if (!/[\p{L}\p{N}]/u.test(name)) unnamed.push(short(el) + (field.placeholder ? ` placeholder="${field.placeholder}"` : ''))
    const r = el.getBoundingClientRect()
    if (el.tagName !== 'INPUT' && (r.width < 24 || r.height < 24)) smallTargets.push(`${short(el)} ${Math.round(r.width)}x${Math.round(r.height)}`)
  }

  const lowContrast: AuditResult['lowContrast'] = []
  const clipped: string[] = []
  const seen = new Set<string>()
  for (const el of document.querySelectorAll('body *')) {
    const text = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent ?? '').join('').trim()
    if (!text || !visible(el) || /^(STYLE|SCRIPT|OPTION)$/.test(el.tagName)) continue
    const st = getComputedStyle(el)
    if (el.scrollWidth > el.clientWidth + 1 && st.overflowX !== 'visible' && st.display !== 'inline') clipped.push(short(el))
    // Disabled controls are exempt from the contrast rule.
    if (el.closest('button:disabled, select:disabled, input:disabled')) continue
    let opacity = 1
    for (let e: Element | null = el; e; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity)
    const bg = background(el)
    const fg = parse(st.color)
    fg[3] *= opacity
    const [hi, lo] = [luminance(over(fg, bg)), luminance(bg)].sort((a, b) => b - a)
    const ratio = (hi + 0.05) / (lo + 0.05)
    const size = parseFloat(st.fontSize)
    const large = size >= 24 || (size >= 18.66 && Number(st.fontWeight) >= 700)
    const key = `${st.color}|${bg.map(Math.round).join()}|${opacity}`
    if (ratio < (large ? 3 : 4.5) && !seen.has(key)) {
      seen.add(key)
      lowContrast.push({ text: text.slice(0, 40), ratio: Math.round(ratio * 100) / 100, color: st.color, background: `rgb(${bg.map(Math.round).join(', ')})` })
    }
  }
  return { unnamed, lowContrast, clipped, smallTargets }
}

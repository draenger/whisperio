import { createContext, useContext, useState, useEffect, useLayoutEffect, useCallback, type ReactNode, type ReactElement } from 'react'
import { type ThemeMode, type ThemeChoice, type Theme, type AccentColor, buildTheme, DEFAULT_ACCENT, ACCENT_ORDER } from './theme'
import { stepTextSize, TEXT_SIZES } from '../shared/textSize'

/* Known theme modes, in the order the settings Segmented control renders them.
   Anything else coming out of persisted settings (old build, corrupted JSON,
   a future mode this build doesn't know about yet) falls back to 'dark' —
   never throws, never leaves the UI in an undefined-var(--wsp-*) state.
   'violet-legacy' was removed from the product (VIOLET-OUT): it is mapped to
   'dark' below rather than just falling through to the generic default, so
   users who had it saved land on the closest still-supported look. */
const KNOWN_MODES: ThemeChoice[] = ['dark', 'light', 'system']

function coerceMode(value: unknown): ThemeChoice {
  if (value === 'violet-legacy') return 'dark'
  return KNOWN_MODES.includes(value as ThemeChoice) ? (value as ThemeChoice) : 'dark'
}

const LIGHT = '(prefers-color-scheme: light)'
/** What the system shows now. Dark when it does not say. */
function useSystemMode(): ThemeMode {
  const [light, setLight] = useState(() => window.matchMedia?.(LIGHT)?.matches === true)
  useEffect(() => {
    const query = window.matchMedia?.(LIGHT)
    if (!query) return undefined
    const follow = (): void => setLight(query.matches)
    follow()
    query.addEventListener('change', follow)
    return () => query.removeEventListener('change', follow)
  }, [])
  return light ? 'light' : 'dark'
}

/* Same fallback contract as coerceMode, for the accent picker. 'violet' was
   removed from the product (VIOLET-OUT) — settings saved by older shipped
   builds may still carry it, so it's mapped explicitly to 'teal' (the
   current default accent) rather than falling through to a generic
   fallback that would happen to be the same value today but wouldn't be if
   DEFAULT_ACCENT ever changes. */
function coerceAccent(value: unknown): AccentColor {
  if (value === 'violet') return 'teal'
  return ACCENT_ORDER.includes(value as AccentColor) ? (value as AccentColor) : DEFAULT_ACCENT
}

interface ThemeContextValue {
  /** What is shown. */
  mode: ThemeMode
  choice: ThemeChoice
  accent: AccentColor
  theme: Theme
  toggleTheme: () => void
  setMode: (mode: ThemeChoice) => void
  setAccent: (accent: AccentColor) => void
  /** In percent. Also Ctrl and +, - or 0. */
  textSize: number
  setTextSize: (percent: number) => void
}

const ThemeContext = createContext<ThemeContextValue>({
  mode: 'dark',
  choice: 'dark',
  accent: DEFAULT_ACCENT,
  theme: buildTheme('dark', DEFAULT_ACCENT),
  toggleTheme: () => {},
  setMode: () => {},
  setAccent: () => {},
  textSize: 100,
  setTextSize: () => {}
})

// A refused save (settings file locked) must not crash or leave an unhandled rejection;
// the in-memory choice still applies for this session.
function persistQuietly(patch: Parameters<Window['api']['settings']['save']>[0]): void {
  try {
    void Promise.resolve(window.api.settings.save(patch)).catch(() => {})
  } catch {
    /* ignore */
  }
}

export function ThemeProvider({ children }: { children: ReactNode }): ReactElement {
  const [choice, setModeState] = useState<ThemeChoice>(() => coerceMode(window.api?.startLook?.theme))
  const system = useSystemMode()
  const mode = choice === 'system' ? system : choice
  const [accent, setAccentState] = useState<AccentColor>(() => coerceAccent(window.api?.startLook?.accent))

  useEffect(() => {
    window.api.settings.load().then((settings) => {
      if (settings.theme) {
        setModeState(coerceMode(settings.theme))
      }
      if (TEXT_SIZES.includes(settings.textSize)) setTextSizeState(settings.textSize)
      if (settings.accentColor) {
        setAccentState(coerceAccent(settings.accentColor))
      }
    }).catch(() => {}) // The window itself says that the settings cannot be read.
  }, [])

  const toggleTheme = useCallback(() => {
    const next = mode === 'dark' ? 'light' : 'dark'
    setModeState(next)
    persistQuietly({ theme: next })
  }, [mode])

  const setMode = useCallback((next: ThemeChoice) => {
    setModeState(next)
    persistQuietly({ theme: next })
  }, [])

  const setAccent = useCallback((next: AccentColor) => {
    setAccentState(next)
    persistQuietly({ accentColor: next })
  }, [])

  const [textSize, setTextSizeState] = useState(100)
  const setTextSize = useCallback((next: number) => {
    setTextSizeState(next)
    persistQuietly({ textSize: next })
  }, [])
  // The page itself, not the zoom of the window: that one is shared by all windows, and the recording bar must keep its size.
  useEffect(() => {
    document.body.style.setProperty('zoom', String(textSize / 100))
  }, [textSize])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.altKey || !(e.ctrlKey || e.metaKey)) return
      const step = e.key === '+' || e.key === '=' ? 1 : e.key === '-' || e.key === '_' ? -1 : e.key === '0' ? 0 : null
      if (step === null) return
      e.preventDefault()
      setTextSize(stepTextSize(textSize, step))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [textSize, setTextSize])

  const theme = buildTheme(mode, accent)

  // Stamp <html data-theme/data-accent> so tokens.css's [data-theme]/[data-accent]
  // selectors resolve the right --wsp-* literal for the CSS-var Theme above.
  // Before the first picture, or it would have the wrong colours.
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = mode
    document.documentElement.dataset.accent = accent
  }, [mode, accent])

  // Update background and global styles to match theme
  useLayoutEffect(() => {
    document.body.style.background = theme.bg
    document.documentElement.style.background = theme.bg

    const styleId = 'whisperio-global-styles'
    let style = document.getElementById(styleId) as HTMLStyleElement | null
    if (!style) {
      style = document.createElement('style')
      style.id = styleId
      document.head.appendChild(style)
    }
    const colorScheme = mode === 'light' ? 'light' : 'dark'
    style.textContent = `
      html, body, #root {
        min-height: 100%;
      }
      body {
        margin: 0;
        background: ${theme.bg};
        color: ${theme.text};
        font-family: "IBM Plex Sans", system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
        -webkit-font-smoothing: antialiased;
        -moz-osx-font-smoothing: grayscale;
        text-rendering: geometricPrecision;
        color-scheme: ${colorScheme};
      }
      ::selection {
        background: rgba(${theme.accentRgb}, 0.28);
        color: ${theme.text};
      }
      * {
        scrollbar-width: thin;
        scrollbar-color: ${theme.border} transparent;
      }
      *::-webkit-scrollbar {
        width: 6px;
        height: 6px;
      }
      *::-webkit-scrollbar-track {
        background: transparent;
      }
      *::-webkit-scrollbar-thumb {
        background: ${theme.border};
        border-radius: 3px;
      }
      *::-webkit-scrollbar-thumb:hover {
        background: ${theme.borderHover};
      }
      button, input, textarea, select {
        font: inherit;
      }
      button {
        -webkit-tap-highlight-color: transparent;
      }
      textarea, pre, code {
        word-wrap: break-word;
        overflow-wrap: break-word;
      }
      input, textarea, select {
        color: ${theme.text};
      }
      input::placeholder, textarea::placeholder {
        color: ${theme.textMuted};
        opacity: 1;
      }
      input:not(.wsp-bare):focus-visible, select:focus-visible, textarea:focus-visible, .wsp-field:focus-within {
        border-color: rgba(${theme.accentRgb}, 0.6) !important;
        box-shadow: 0 0 0 3px rgba(${theme.accentRgb}, 0.16) !important;
      }
      button:focus-visible, [tabindex]:focus-visible, .wsp-switch:focus-visible + div {
        outline: 2px solid ${theme.accent};
        outline-offset: 2px;
      }
      /* High contrast replaces every background, so "on" has to be said with system colours. */
      @media (forced-colors: active) {
        .wsp-switch + div { forced-color-adjust: none; background: Canvas !important; border-color: ButtonText !important; }
        .wsp-switch + div > div { background: ButtonText !important; }
        .wsp-switch:checked + div { background: Highlight !important; border-color: Highlight !important; }
        .wsp-switch:checked + div > div { background: HighlightText !important; }
        button[aria-checked="true"], button[aria-pressed="true"] {
          forced-color-adjust: none;
          background: Highlight !important;
          color: HighlightText !important;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        *, *::before, *::after {
          animation-duration: 0.01ms !important;
          animation-iteration-count: 1 !important;
          transition-duration: 0.01ms !important;
        }
      }
      select {
        -webkit-appearance: none;
        appearance: none;
        /* Per-theme literal-color data-URI baked into tokens.css — var() can't
           be resolved inside a data-URI, so this can't be theme.textMuted. */
        background-image: var(--wsp-select-arrow);
        background-repeat: no-repeat;
        background-position: right 11px center;
        padding-right: 32px !important;
      }
    `
  }, [theme, mode])

  return (
    <ThemeContext.Provider value={{ mode, choice, accent, theme, toggleTheme, setMode, setAccent, textSize, setTextSize }}>
      {children}
    </ThemeContext.Provider>
  )
}

/** Positions on the screen are in real pixels, sizes in styles in those of the page. This many of the first make one of the second. */
export const pageZoom = (): number => Number(document.body.style.getPropertyValue('zoom')) || 1

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext)
}

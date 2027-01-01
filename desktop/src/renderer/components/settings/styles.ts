import { type Theme } from '../../theme'

export function makeStyles(theme: Theme) {
  return {
    container: {
      padding: '24px 26px 28px',
      display: 'flex',
      flexDirection: 'column' as const,
      gap: '24px',
      maxWidth: '1120px',
      width: '100%',
      boxSizing: 'border-box' as const,
      margin: '0 auto'
    },
    scrollArea: {
      flex: 1,
      overflowY: 'auto' as const,
      overflowX: 'hidden' as const
    },
    sidebar: {
      width: 'clamp(164px, 32%, 212px)', // narrower only when big text leaves the page too little room
      flexShrink: 0,
      borderRight: `1px solid ${theme.border}`,
      padding: '16px 12px',
      display: 'flex',
      flexDirection: 'column' as const,
      gap: '4px',
      background: theme.bgSecondary
    } as React.CSSProperties,
    sidebarLabel: {
      fontFamily: 'var(--wsp-font-mono)',
      fontSize: '10px',
      letterSpacing: '0.18em',
      textTransform: 'uppercase' as const,
      color: theme.textMuted,
      padding: '2px 10px 10px'
    } as React.CSSProperties,
    navItem: {
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      width: '100%',
      textAlign: 'left' as const,
      cursor: 'pointer',
      border: 'none',
      borderRadius: '10px',
      padding: '10px 12px',
      fontFamily: 'var(--wsp-font-sans)',
      fontSize: '13px',
      fontWeight: 600,
      background: 'transparent',
      color: theme.textSecondary,
      position: 'relative' as const,
      transition: 'background 0.15s, color 0.15s'
    } as React.CSSProperties,
    navItemActive: {
      background: `rgba(${theme.accentRgb}, 0.13)`,
      color: theme.accentLight,
      boxShadow: theme.e1
    } as React.CSSProperties,
    versionBadge: {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      padding: '9px 12px',
      borderRadius: '999px',
      background: theme.bg,
      border: `1px solid ${theme.border}`,
      fontFamily: 'var(--wsp-font-mono)',
      fontSize: '10.5px',
      color: theme.textMuted
    } as React.CSSProperties,
    card: {
      display: 'flex',
      flexDirection: 'column' as const,
      gap: '10px',
      padding: '18px 18px 16px',
      background: theme.bgSecondary,
      border: `1px solid ${theme.border}`,
      borderRadius: '14px',
      boxShadow: theme.e1
    },
    cardTitle: {
      fontFamily: 'var(--wsp-font-display)',
      fontSize: '13px',
      fontWeight: 600,
      color: theme.text,
      marginBottom: 0,
      letterSpacing: '0.015em'
    },
    label: {
      fontSize: '11px',
      fontWeight: 700,
      letterSpacing: '0.06em',
      textTransform: 'uppercase' as const,
      color: theme.textSecondary,
      marginTop: '4px'
    },
    input: {
      background: theme.inputBg,
      border: `1px solid ${theme.inputBorder}`,
      borderRadius: '10px',
      padding: '11px 14px',
      fontSize: '13px',
      color: theme.text,
      outline: 'none',
      fontFamily: 'var(--wsp-font-sans)',
      width: '100%',
      transition: 'border-color 0.15s'
    } as React.CSSProperties,
    textarea: {
      background: theme.inputBg,
      border: `1px solid ${theme.inputBorder}`,
      borderRadius: '10px',
      padding: '11px 14px',
      fontSize: '13px',
      color: theme.text,
      outline: 'none',
      fontFamily: 'var(--wsp-font-sans)',
      width: '100%',
      resize: 'vertical' as const,
      minHeight: '60px',
      transition: 'border-color 0.15s'
    } as React.CSSProperties,
    select: {
      backgroundColor: theme.inputBg,
      border: `1px solid ${theme.inputBorder}`,
      borderRadius: '10px',
      padding: '11px 34px 11px 14px',
      fontSize: '13px',
      color: theme.text,
      outline: 'none',
      fontFamily: 'var(--wsp-font-sans)',
      width: '100%',
      cursor: 'pointer',
      transition: 'border-color 0.15s'
    } as React.CSSProperties,
    hint: {
      fontSize: '12px',
      color: theme.textMuted,
      lineHeight: '1.5'
    },
    saveBar: {
      padding: '14px 26px',
      borderTop: `1px solid ${theme.border}`,
      background: theme.bgSecondary,
      flexShrink: 0,
      display: 'flex',
      justifyContent: 'flex-start'
    },
    button: {
      background: theme.accent,
      color: theme.accentInk,
      border: 'none',
      borderRadius: '10px',
      padding: '10px 20px',
      fontSize: '13px',
      fontWeight: 600,
      cursor: 'pointer',
      fontFamily: 'var(--wsp-font-sans)',
      transition: 'background 0.2s, box-shadow 0.2s'
    } as React.CSSProperties
  }
}

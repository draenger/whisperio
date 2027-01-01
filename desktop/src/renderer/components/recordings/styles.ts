import type { Theme } from '../../theme'

export function makeStyles(theme: Theme) {
  return {
    container: {
      padding: '16px 20px 22px',
      display: 'flex',
      flexDirection: 'column' as const,
      gap: '10px'
    },
    scrollArea: {
      flex: 1,
      overflowY: 'auto' as const,
      overflowX: 'hidden' as const
    },
    toolbar: {
      display: 'flex',
      flexWrap: 'wrap' as const, // in the narrowest window "Delete All" was outside it
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '8px 16px',
      padding: '12px 20px',
      borderBottom: `1px solid ${theme.border}`,
      background: theme.bg,
      flexShrink: 0
    },
    recordingCount: {
      fontSize: '11px',
      color: theme.textMuted,
      fontWeight: 500
    } as React.CSSProperties,
    toolbarButton: {
      background: theme.bgSecondary,
      border: `1px solid ${theme.border}`,
      borderRadius: '10px',
      padding: '7px 12px',
      fontSize: '12px',
      fontWeight: 500,
      color: theme.textSecondary,
      cursor: 'pointer',
      whiteSpace: 'nowrap' as const,
      fontFamily: 'var(--wsp-font-sans)',
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
      transition: 'background 0.15s, border-color 0.15s, color 0.15s'
    } as React.CSSProperties,
    dayHeader: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: '10px',
      padding: '6px 2px 2px'
    } as React.CSSProperties,
    dayHeaderDate: {
      fontFamily: 'var(--wsp-font-mono)',
      fontSize: '11px',
      fontWeight: 600,
      letterSpacing: '.04em',
      color: theme.textSecondary
    } as React.CSSProperties,
    recordingRow: {
      background: theme.bgSecondary,
      border: `1px solid ${theme.border}`,
      borderRadius: '14px',
      padding: '14px 16px',
      display: 'flex',
      flexWrap: 'wrap' as const, // with big text in a narrow window the buttons go below the words
      alignItems: 'center',
      gap: '4px 12px',
      // Rows are elevated bordered cards in wz-recordings (redesign branch
      // renders them with theme.e1); the accent border on hover reads against
      // this baseline elevation.
      boxShadow: theme.e1,
      transition: 'border-color 0.15s, transform 0.15s, box-shadow 0.15s',
      position: 'relative' as const
    },
    statusIcon: {
      fontSize: '16px',
      fontWeight: 700,
      width: '24px',
      height: '24px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0
    },
    recordingContent: {
      background: 'none',
      border: 'none',
      padding: 0,
      color: 'inherit',
      textAlign: 'left' as const,
      cursor: 'pointer',
      flex: '1 1 150px',
      minWidth: 0,
      display: 'flex',
      flexDirection: 'column' as const,
      gap: '4px'
    },
    recordingHeader: {
      display: 'flex',
      flexWrap: 'wrap' as const,
      alignItems: 'center',
      gap: '10px'
    },
    recordingDate: {
      fontFamily: 'var(--wsp-font-mono)',
      fontSize: '12px',
      fontWeight: 500,
      color: theme.text
    },
    recordingMeta: {
      fontSize: '11px',
      color: theme.textMuted,
      background: theme.bgTertiary,
      padding: '2px 7px',
      borderRadius: '999px',
      whiteSpace: 'nowrap' as const
    },
    recordingText: {
      display: '-webkit-box',
      WebkitLineClamp: 2,
      WebkitBoxOrient: 'vertical' as const,
      fontSize: '13px',
      color: theme.textSecondary,
      lineHeight: '1.45',
      overflow: 'hidden' as const
    },
    actionButtons: {
      display: 'flex',
      alignItems: 'center',
      gap: '2px',
      flexShrink: 0,
      transition: 'opacity 0.15s'
    },
    actionButton: {
      background: 'transparent',
      border: 'none',
      cursor: 'pointer',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: '28px',
      height: '28px',
      borderRadius: '6px',
      color: theme.textMuted,
      transition: 'background 0.15s, color 0.15s'
    } as React.CSSProperties,
    emptyState: {
      display: 'flex',
      flexDirection: 'column' as const,
      alignItems: 'center',
      justifyContent: 'center',
      padding: '76px 20px',
      textAlign: 'center' as const
    },
    detailShell: {
      padding: '20px 26px 28px',
      maxWidth: '1060px',
      margin: '0 auto'
    },
    detailHeader: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '12px',
      marginBottom: '16px'
    },
    detailKicker: {
      fontFamily: 'var(--wsp-font-mono)',
      fontSize: '10px',
      letterSpacing: '0.18em',
      textTransform: 'uppercase' as const,
      color: theme.textMuted,
      marginBottom: '4px'
    },
    detailTitle: {
      fontFamily: 'var(--wsp-font-display)',
      fontSize: '18px',
      fontWeight: 600,
      color: theme.text,
      letterSpacing: '-.01em',
      lineHeight: 1.2,
      margin: 0
    },
    detailMetaGrid: {
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
      gap: '12px',
      paddingBottom: '20px',
      borderBottom: `1px solid ${theme.border}`
    },
    detailMetaItem: {
      display: 'flex',
      flexDirection: 'column' as const,
      gap: '4px'
    },
    detailMetaKey: {
      fontFamily: 'var(--wsp-font-mono)',
      fontSize: '10px',
      letterSpacing: '.14em',
      textTransform: 'uppercase' as const,
      color: theme.textMuted
    },
    detailMetaValue: {
      fontSize: '13.5px',
      fontWeight: 500,
      color: theme.text
    },
    metaPill: {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '5px 10px',
      borderRadius: '999px',
      border: `1px solid ${theme.border}`,
      fontSize: '11px',
      fontWeight: 600,
      textTransform: 'capitalize' as const,
      flexShrink: 0
    },
    playerCard: {
      display: 'flex',
      alignItems: 'center',
      gap: '14px',
      padding: '14px 16px',
      borderRadius: '14px',
      border: `1px solid ${theme.border}`,
      background: `linear-gradient(180deg, ${theme.bgSecondary} 0%, ${theme.bg} 100%)`,
      margin: '22px 0'
    },
    playButton: {
      width: 38,
      height: 38,
      borderRadius: '50%',
      border: 'none',
      background: theme.accent,
      color: theme.accentInk,
      cursor: 'pointer',
      opacity: 1,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
      boxShadow: `0 10px 24px -14px ${theme.accentGlow}`
    } as React.CSSProperties,
    progressTrack: {
      flex: 1,
      height: 4,
      borderRadius: 2,
      overflow: 'hidden',
      background: theme.borderHover
    }
  }
}

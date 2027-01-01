import { useState, type ReactElement, type ReactNode } from 'react'
import { providerName } from '../../providerNames'
import { type Theme, tint } from '../../theme'
import { ApiKeyField } from './ApiKeyField'
import { Keycaps, SectionHeader } from './controls'
import { startsModels } from './SelfhostedSettings'
import { makeStyles } from './styles'

const CLOUD = ['openai', 'elevenlabs', 'groq', 'deepgram', 'assemblyai', 'mistral', 'replicate']

function Step({ n, done, title, theme, children }: { n: number; done: boolean; title: string; theme: Theme; children?: ReactNode }): ReactElement {
  return (
    <li style={{ display: 'flex', gap: 12 }}>
      <span
        {...(done ? { role: 'img', 'aria-label': 'Done' } : { 'aria-hidden': true })}
        style={{
          width: 22, height: 22, borderRadius: 999, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontSize: 12, fontWeight: 700, background: done ? theme.accent : theme.bgTertiary, color: done ? theme.accentInk : theme.textSecondary
        }}
      >
        {done ? '✓' : n}
      </span>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13, lineHeight: 1.6, color: theme.textSecondary }}>
        <span style={{ fontWeight: 600, color: theme.text }}>{title}</span>
        {children}
      </div>
    </li>
  )
}

/** The way from a fresh install to the first dictation, done right here. Gone once a provider is usable. */
export function GetStartedCard({
  providerChain, credentials, onPick, onKey, onKeyChecked, hotkey, hold, microphone, onAllowMicrophone, onOpenProviders, onOpenHotkeys, s, theme
}: {
  providerChain: string[]
  /** Provider id -> its key, or the server address for the local model. */
  credentials: Record<string, string>
  /** The user wants this one to be the first. */
  onPick: (id: string) => void
  onKey: (id: string, key: string) => void
  onKeyChecked: (id: string, key: string, ok: boolean | null) => void
  /** Null when no hotkey works. */
  hotkey: string | null
  hold: boolean
  /** Null when the system did not say. */
  microphone: boolean | null
  /** Set only when the system has not given access yet. */
  onAllowMicrophone?: () => void
  onOpenProviders: () => void
  onOpenHotkeys: () => void
  s: ReturnType<typeof makeStyles>
  theme: Theme
}): ReactElement {
  const first = providerChain[0]
  // OpenAI without a key is only what a new settings file says, not something the user chose.
  const chosen = first && (first !== 'openai' || providerChain.length > 1 || credentials.openai?.trim()) ? first : null
  const [picked, setPicked] = useState<string | null>(chosen)
  const [place, setPlace] = useState<'local' | 'cloud' | null>(chosen ? (CLOUD.includes(chosen) ? 'cloud' : 'local') : null)
  const cloud = place === 'cloud' && picked && CLOUD.includes(picked) ? picked : null

  const pick = (id: string): void => {
    setPicked(id)
    onPick(id)
  }
  const radio = (value: 'local' | 'cloud', label: string, hint: string): ReactElement => (
    <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
      <input
        type="radio"
        name="get-started-place"
        checked={place === value}
        onChange={() => { setPlace(value); if (value === 'local') pick('selfhosted') }}
        style={{ marginTop: 4, accentColor: theme.accent }}
      />
      <span><span style={{ color: theme.text }}>{label}</span><br />{hint}</span>
    </label>
  )
  const link = { ...s.button, alignSelf: 'flex-start' } as const

  return (
    <div style={{ ...s.card, borderColor: tint(theme.accent, 33) }}>
      <SectionHeader title="Get started" s={s} theme={theme} />
      <ol style={{ display: 'flex', flexDirection: 'column', gap: 16, listStyle: 'none', padding: 0, margin: 0 }}>
        <Step n={1} done={place === 'local' || !!cloud} title="Choose what turns your speech into text" theme={theme}>
          <div role="radiogroup" aria-label="What turns your speech into text" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {radio('cloud', 'A cloud provider, with your own API key', 'Quick to set up. The provider gets your audio and charges your account there.')}
            {radio('local', 'A model on this computer', startsModels() ? 'Your audio stays here. You download a model first.' : 'Your audio stays here. Whisperio cannot start a model on this system: you start a server for it first, for example whisper.cpp.')}
          </div>
          {place === 'cloud' && (
            <select aria-label="Cloud provider" value={cloud ?? ''} onChange={(e) => pick(e.target.value)} style={s.select}>
              <option value="" disabled>Choose a provider…</option>
              {CLOUD.map((id) => <option key={id} value={id}>{providerName(id)}</option>)}
            </select>
          )}
        </Step>

        {place === 'local' ? (
          <Step n={2} done={false} title={startsModels() ? 'Get a model' : 'Connect your server'} theme={theme}>
            <button onClick={onOpenProviders} style={link}>{startsModels() ? 'Set up the local model' : 'Enter its address'}</button>
          </Step>
        ) : (
          <Step n={2} done={false} title={cloud ? `Paste your ${providerName(cloud)} key` : 'Paste your key'} theme={theme}>
            {cloud && (
              <>
                <span>Your audio goes to {providerName(cloud)}, and to nobody you did not turn on.</span>
                <ApiKeyField
                  key={cloud}
                  check={cloud}
                  provider={providerName(cloud)}
                  value={credentials[cloud] ?? ''}
                  onChange={(key) => onKey(cloud, key)}
                  onChecked={(key, ok) => onKeyChecked(cloud, key, ok)}
                  placeholder="API key"
                  s={s}
                />
              </>
            )}
          </Step>
        )}

        <Step n={3} done={microphone === true && !onAllowMicrophone} title="Microphone" theme={theme}>
          {microphone === false
            ? <span role="alert" style={{ color: theme.danger }}>No microphone found. Connect one, or allow Whisperio to use it in the privacy settings of your system.</span>
            : onAllowMicrophone
              ? <button onClick={onAllowMicrophone} style={link}>Allow the microphone</button>
              : <span>{microphone ? 'Found.' : 'Whisperio will use the one your system uses.'} It is opened only while you record.</span>}
        </Step>

        <Step n={4} done={false} title="Dictate" theme={theme}>
          {hotkey ? (
            <span>
              Put the cursor where the text should go. {hold ? 'Hold' : 'Press'}{' '}
              <span style={{ display: 'inline-flex', gap: 4, verticalAlign: 'middle' }}><Keycaps combo={hotkey} theme={theme} /></span>
              {hold ? ', speak, and let go.' : ', speak, and press it again.'} You can try it here when the steps above are done.
            </span>
          ) : (
            <>
              <span>No hotkey works at the moment.</span>
              <button onClick={onOpenHotkeys} style={link}>Choose a hotkey</button>
            </>
          )}
        </Step>
      </ol>
    </div>
  )
}

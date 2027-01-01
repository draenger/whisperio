# Changelog

## Unreleased

## v1.6.3 — 2027-01-01

Models that OpenAI and others switch off. Built on 1.6.2. Release notes: docs/release-notes-v1.6.3.md (EN),
docs/release-notes-v1.6.3.pl.md (PL).

- AI cleanup and Command Mode with OpenAI use `gpt-6-luna`. `gpt-4o-mini`, `gpt-4o` and `gpt-4.1` stop working on
  2027-01-14; if you had chosen one of them, the app now uses the new one. A server at your own address is not changed.
- Dictation with OpenAI uses `gpt-transcribe`. The old model goes away on 2027-02-26; until then it is tried once when
  OpenAI refuses the new one.
- From 2027-02-26 OpenAI cannot tell speakers apart. Conversations then need ElevenLabs, Deepgram or AssemblyAI, and the
  app says so. It does not send the recording to another provider by itself.
- Conversations over 30 seconds with OpenAI: the request now has `chunking_strategy`, which OpenAI requires for them.
- Usage counts the new prices.

Other providers:
- AI cleanup and Command Mode with Anthropic, when no model was chosen, asked for a model that was retired in February
  2026, so the text stayed as it was. They now use Claude Haiku 5.5. A retired Claude model saved in the settings is
  replaced as well.
- Claude Sonnet 5 and Opus 4.8 refused every request, because the app sent them a temperature. It no longer does.
- An answer of Claude or OpenAI that was cut off or refused is not pasted in place of your text. With Claude, long texts
  get more room.
- Mistral: dictation uses `voxtral-mini-transcribe-3`. The model used before is not listed for transcription.
- AssemblyAI: with automatic language detection, languages that its newest model does not know go to the older one again.

API keys:
- A stored key that could not be read when Settings opened (the file was held by another program, or Windows could not
  decrypt it) was shown as an empty field, and the next change of any setting deleted it. Settings now send only the keys
  that you changed, and say when a stored key cannot be read.
- When the file with the keys was held by another program, saving one key could remove the others. It is no longer written
  over then.
- A key that could not be removed, for the same reason, is no longer reported as saved: Settings say so, and the next
  change tries again. A new key that could not be stored is tried again with the next change, too.
- GitHub sync: keys that cannot be read are not pushed as empty ones over the good copy, and an empty key in the copy does
  not delete the one on this computer.

Settings that cannot be read:
- When the settings file was held by another program, damaged or deleted, the app used the default settings. Their provider
  is OpenAI, so with a stored OpenAI key the audio or text could go there although you had chosen another provider. Now the
  settings read last stay in force. When there are none, nothing is sent, the recording stays in Recordings and the app
  says why. A damaged file is kept as a copy, and nothing is sent until you confirm the new settings.
- When the file was held at the start, hotkeys and update checks come back by themselves once it is free.

Recording bar:
- A hotkey pressed while the app was still transcribing threw the text away without a word. Now the first press asks "Still
  transcribing. Press again to cancel." and only a second one within three seconds cancels. A double tap, or a key held
  down, counts as one press.
- A cancel in the last moment before the paste did not stop it, and a cancelled Command Mode pasted its answer later and
  could end the next recording. Now nothing is pasted after a cancel.
- "on-device" was shown when the first provider was your own server, also one at another address, and although the audio
  could go to the next provider after a failure. Now it is shown only when every provider that could get the audio runs on
  this computer.

## v1.6.2 — 2027-01-01

Privacy fixes for conversation recordings and for the OpenAI key. Built on 1.6.0; it does not contain the 1.6.1
changes, which were never published. Release notes: docs/release-notes-v1.6.2.md (EN), docs/release-notes-v1.6.2.pl.md (PL).
Platforms: Windows + Linux (macOS separately).

### Privacy
- Conversations are sent only to a provider that is turned on in Providers. In 1.5.0, 1.5.1 and 1.6.0 a stored key was
  enough: a new conversation could go to ElevenLabs, OpenAI, Deepgram or AssemblyAI although you had turned that
  provider off. If no provider that can tell speakers apart is turned on, nothing is sent and the app says so.
  Ordinary dictation was not affected.
- AI cleanup and Command Mode: in 1.5.0, 1.5.1 and 1.6.0, when the AI provider was not OpenAI and did not answer, a
  second try sent the text together with the saved OpenAI key to the address in "AI Base URL", if that address was on your
  computer or local network. The app did not tell you. The key no longer goes there.
- Because that second try is gone, a local model that needs more than 1.5 seconds to respond to the first check is treated
  as not available: the text stays as it was. It already worked this way for people without an OpenAI key.

### macOS
- The app can be packaged for macOS again (`plist` gets the 0.8 line of `@xmldom/xmldom`).
- A recordings folder behind a symlink (macOS: `/var`) no longer makes a valid path for a new file look invalid.

## v1.6.0 — 2026-11-03

Opt-in encryption of history and recordings (default OFF), hold-to-talk (Windows),
CLI control, silence gate/trim, clipboard restore, and reliability + security fixes.
Release notes: docs/release-notes-v1.6.0.md (EN), docs/release-notes-v1.6.0.pl.md (PL).
Platforms: Windows + Linux (macOS separately).

### GitHub sync vault key (PR #37)
- The key that seals secrets in your GitHub sync repo is never silently replaced any more.
  If the OS keychain is locked or access is denied, push/pull stop with a clear message
  and the key file is left untouched (before: a new key was minted and the secrets already
  in the repo became unreadable).
- **Linux without a keyring** (GNOME Keyring / KWallet not running, Electron falls back to
  `basic_text`): the vault now counts as unavailable — GitHub secret sync is off until a
  keyring is available. A vault key created earlier under `basic_text` is kept on disk but
  not used. Install/unlock a keyring to use secret sync.

### Electron 41
- Electron 34 -> 41.10.6 (pinned exactly). Picks up Chromium/V8/Node 24 security
  fixes that 34 (out of support) no longer receives.
- macOS: `NSAudioCaptureUsageDescription` and a Whisperio-specific microphone prompt;
  macOS 12+ (Electron 38 dropped macOS 11).
- Linux: forced to X11/XWayland (`ozone-platform=x11`) as on Electron 34, so global
  hotkeys and the always-on-top overlay keep working on Wayland sessions.
- active-win's macOS helper and Windows N-API binding are unpacked from app.asar explicitly.

## v1.5.1 — 2026-10-19

Security maintenance release. No feature changes.
- Build and test dependencies updated to fix security advisories: tar 7.5.22
  (path traversal / file overwrite), tinypool removed with Vitest 4 (prototype
  pollution), electron-builder 26.15 / app-builder-lib 26.17, undici 7.30.1,
  @xmldom/xmldom 0.9.12, js-yaml 4.3.2, brace-expansion, nanoid, source-map-js.
- CI builds on Node 22 (required by electron-builder 26).
- Electron itself stays on 34 in this release; the Electron 41 upgrade follows separately.

## v1.5.0 — 2026-07-14

The provider & cleanup release: dictation output you can shape after the fact,
any AI backend you want (including none), and a bill you can see.

### AI cleanup — rough-first
- Raw transcription pastes **instantly** — cleanup never adds latency.
- On-demand **Clean up** on any recording: full cleanup, formatting templates
  (Email / Notes / Tasks / Message — user-editable), or your own instruction;
  result saved next to the raw text with one-tap copy.
- Full automatic cleanup (filler removal, punctuation, paragraphs,
  self-correction resolution — language-aware, 100+ languages, never
  translates) available as an **opt-in** ("Clean up automatically after
  dictation"). Users of the legacy AI post-processing toggle keep their
  automatic behavior via settings migration.
- Hallucination guard: empty or suspiciously long AI output falls back to the
  raw transcription.

### Providers
- **LLM provider abstraction**: OpenAI, Anthropic, **Replicate**, local
  (Ollama / LocalAI), or any custom OpenAI-compatible endpoint — all cleanup
  runs through it, no vendor lock-in.
- **STT chain gains Replicate** alongside OpenAI, ElevenLabs and self-hosted
  whisper; private STT servers can now send a Bearer token (`sttApiKey`).
- **Model picker**: curated dropdown for known providers, free-text model
  field for local/private endpoints.
- **HTTPS enforced** for every provider URL on public hosts; plain http is
  allowed only for loopback/LAN endpoints.
- **Offline never breaks**: provider down or Wi-Fi off → raw text still
  pastes, no error dialogs; falls back to a local provider when one is
  reachable.

### Usage meter
- Local, on-device usage tracking per provider per month: requests, tokens
  in/out, audio minutes, and **estimated cost** (public price snapshots).
- ElevenLabs counted in **credits**, not dollars; **local/self-hosted always
  $0**. Metering can never block or slow an operation.
- New **Usage** panel in Settings with a reset button.

### Theming
- Single-file design tokens (`docs/design/tokens.css`, `--wsp-*`) drive every
  color, font, radius and motion value — dark (default) and light themes.
- **Teal is the default accent**; the violet palette has been retired
  (existing violet settings map to teal automatically — nothing breaks).

### Notes
- Provider API keys (OpenAI, ElevenLabs, Anthropic, Replicate, self-hosted
  STT) are now stored encrypted with your OS secure storage
  (Keychain/libsecret/DPAPI via Electron `safeStorage`) when it's available on
  your machine, with an automatic one-time migration out of the plaintext
  settings file on first launch. Where OS secure storage isn't available
  (e.g. a Linux box with no keyring daemon running), keys fall back to the
  local settings file exactly as before, and Settings says so honestly next
  to each key field — never a blanket "always encrypted" claim. The GitHub
  sync token continues to use its own Keychain-wrapped vault, unchanged.

### Context-aware tone (privacy-first)
- Dictation now knows WHERE you were speaking — and adjusts register on
  cleanup: casual in Slack, formal in Gmail, technical in your editor.
  Editable app→tone table, seeded sensibly.
- Whisperio reads ONLY the app name and window title — never your screen.
  A guardian test fails the build if any screenshot API enters that path.
  On macOS, window-title matching is behind an explicit opt-in; the app
  never silently requests Screen Recording permission.

### Sync controls (mobile)
- Choose your iCloud refresh cadence: automatic (live), on app open, on a
  timer while active, or manual-only with a big Sync button on Home.
  Honest copy: iOS may still receive changes in the background — this
  controls when Whisperio actively refreshes and shows them.

### Design polish
- Settings window rebuilt to the Rezme design reference: status header with
  hotkey keycaps and engine chain, sidebar with accent tick, unified bordered
  section cards, provider chain as expandable rows with a PRIMARY badge,
  hotkeys as keycaps, auto-save footer (the Save button is gone — changes
  save automatically), refined dictation overlay.

### Reliability (Phase 0 hardening)
- Real click-through E2E harness (Playwright for Electron) in CI — settings
  toggles, usage reset and offline fail-soft are verified by actual clicks on
  the built app, not just unit tests.
- Durable guardians now fail the build on: unreachable (orphaned) UI surfaces,
  unregistered IPC channels, and settings keys without a real consumer.
- Fixed: the microphone picker (Settings → Audio → Input Device) was saved but
  never applied to recording — selecting a mic now actually switches the input.


## v1.3.0 and earlier
Pre-changelog releases: GitHub encrypted secret store (device-flow OAuth,
AES-256-GCM vault), soft-delete/restore for built-in vocabulary, digest copy
button, config-driven rewrite/categorization prompts, theme groundwork.

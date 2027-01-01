<p align="center">
  <img src="desktop/icons/whisperio.png" alt="Whisperio" width="96" />
</p>

<h1 align="center">Whisperio</h1>

<p align="center">
  Press a hotkey, speak, and the text appears in the app you are using.<br>
  Dictation for Windows, macOS and Linux, with your own AI key or a model on your own computer.
</p>

<p align="center">
  <a href="https://github.com/draenger/whisperio/releases/latest">Download</a> &middot;
  <a href="https://whisperio.danielkasprzyk.com">Website</a> &middot;
  <a href="README.pl.md">Polski</a>
</p>

<p align="center">
  <img src="docs/assets/screenshots/overlay.png" alt="The small recording bar: microphone name, sound level, time and an on-device label" width="420" />
</p>

![Settings: the ordered list of speech providers, with the local model first](docs/assets/screenshots/providers.png)

![Recordings: search, the notepad with a page for today, the week in numbers, and the list](docs/assets/screenshots/recordings.png)

<sub>Screenshots of the running desktop app (next version, Linux) with sample data.</sub>

<!-- Remove this note when the next desktop version is released. -->
> This page describes the next version, which is not released yet. The version you can download now is older, so some of what you read here is not in it.

## What it does

- One global hotkey starts and stops recording, and the text is pasted where your cursor is. On Windows it can go to the window you started in instead. A second hotkey can also press Enter.
- You choose who hears you: OpenAI, ElevenLabs, Groq, Deepgram, AssemblyAI, Mistral, Replicate, or any OpenAI-compatible server of your own. Put them in order: if one fails, the next one is tried.
- With a local model it works offline. On Windows the app downloads and runs whisper.cpp for you; on macOS and Linux you point it at a server you started.
- An AI model can clean up a transcript, or rewrite the text you copied when you say how. If the cleanup fails, you still get the raw transcript.
- The history stays on your computer. You can search it, play recordings back, sort them into categories, save a day to a file, and turn on encryption. The app can also delete old recordings after a time you choose.
- A notepad has a page for every day, next to what you dictated. When you ask for it, an AI provider writes a summary of a day or a week.
- There is no account and no telemetry. Audio goes only to the provider you picked. The app also looks for updates on GitHub (`github.com`, and `release-assets.githubusercontent.com`, where GitHub keeps the files); you can switch that off.

The repository also holds two mobile apps: [`mobile/`](mobile/) (iPhone, iPad, Apple Watch and a native Mac app, in Swift) and [`android/`](android/) (Kotlin, with its own dictation keyboard). They are not in the stores yet; you can build them from source.

## Install

Download from [Releases](https://github.com/draenger/whisperio/releases/latest), then open Settings from the tray icon and add a key or a local model.

| System | File | Good to know |
|---|---|---|
| Windows 10/11, 64-bit | `Whisperio-Setup-….exe` | Not signed by a public certificate authority, so SmartScreen may warn you |
| macOS | `.dmg` (`arm64` for Apple Silicon) | Pasting needs the Accessibility permission |
| Linux, 64-bit | `.AppImage` or `.deb` | Pasting needs `xdotool`; without it the text stays in the clipboard |

Not every release has files for all three systems. If yours is missing from the latest one, look at the [earlier releases](https://github.com/draenger/whisperio/releases).

## Run from source

You need [Node.js](https://nodejs.org/) 22, the version CI uses.

```bash
git clone https://github.com/draenger/whisperio.git
cd whisperio/desktop
npm ci
npm run dev
```

No Node.js? `bash desktop/start.sh` (macOS, Linux) or `powershell -ExecutionPolicy Bypass -File desktop/start.ps1` (Windows) downloads a private copy into the project folder and starts the app.

```bash
npm run typecheck       # TypeScript, main process and windows
npm run test:coverage   # unit tests; fails below the coverage thresholds
npm run test:e2e        # clicks through the real Electron app (on a Linux server: xvfb-run -a npm run test:e2e)
npm run build:linux     # installer; also build:win and build:mac
```

Android logic, without the Android SDK (needs JDK 21): `cd android && ./gradlew --configure-on-demand :core:test`

## Architecture

```mermaid
flowchart TB
  hotkey(["Global hotkey"]) -->|1| hk

  subgraph main["Main process: keys, files, network"]
    hk["Dictation state machine"]
    guard["Preload bridge and IPC guard:<br/>only our own pages may call"]
    chain["Provider chain: next one on failure"]
    clean["Optional AI cleanup: raw text on failure"]
    keys[("API keys,<br/>encrypted by the OS")]
    hist[("History,<br/>optional encryption")]
  end

  subgraph windows["App windows: sandboxed, no Node.js"]
    ui["Settings and history"]
    overlay["Recording bar: microphone"]
  end

  ui --> guard
  hk -->|"2 start recording"| overlay
  overlay -->|"3 audio"| guard
  guard -->|4| chain
  guard --> hist
  keys --> chain
  chain <-->|5| stt["Cloud provider, whisper.cpp<br/>or your own server"]
  chain -->|6| clean
  clean -->|"7 text, back through the bar"| hk
  hk -->|8| paste["Paste into the active app"]
```

The windows can only draw and record. Everything that touches keys, files or the network lives in the main process. Details: [docs/architecture.md](docs/architecture.md).

## Decisions and trade-offs

| Decision | Why | What it costs |
|---|---|---|
| Electron | One codebase for three systems, and a browser engine that already records audio | A large download and more memory than a native app |
| Bring your own key | Your recordings never pass through a server of ours, and you pay the provider directly | You have to set up a provider first |
| An ordered chain of providers | One outage does not stop you from working | Each provider has its own limits and audio formats to handle |
| Keys only in the system's secure storage | A key you enter is never written to disk in plain text | On Linux without a keyring, keys last only until you quit. Keys saved in plain text by a very old version stay there until secure storage is available |
| Paste through the clipboard and a simulated keystroke | Works in almost every app | The clipboard is replaced, unless you turn on restoring it |
| Every session has a number | A late transcript or rewrite is dropped, not pasted into the wrong window | More states to test |
| Fixed checksums for built-in model downloads | A swapped file is rejected | For a custom model link, only later downloads can be compared with the first one |
| Linux runs through X11 | Global hotkeys and the always-on-top bar need it | On Wayland it depends on XWayland, and `xdotool` may not reach native Wayland windows |

### Security

The windows run sandboxed, with context isolation and without Node.js. Only pages shipped with the app can use the microphone or call the main process, and every such call is checked. The windows load nothing from the internet, fonts included. The packaged app cannot be started as a plain Node.js runtime. To report a problem, see [SECURITY.md](SECURITY.md).

### Known limits

- Recording system sound (for example a meeting) depends on the operating system and has no automated test.
- Real pasting into other apps is checked by hand on each system. The automated end-to-end test covers everything up to it.
- Coverage thresholds apply to logic. Window setup, the preload bridge and React components are excluded, and only partly covered by the click tests.

## What CI checks

Every branch push and every change to `main` runs type checks, unit tests with coverage thresholds and click tests of the real app ([pr-ci.yml](.github/workflows/pr-ci.yml)), plus the Android core tests. The release workflow ([build.yml](.github/workflows/build.yml)) repeats the desktop checks and builds installers only if they pass. The tests of the iPhone app run on a Mac by hand, not in CI.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). More documentation: [docs/README.md](docs/README.md).

## License

**[PolyForm Noncommercial License 1.0.0](LICENSE.md)**. The source is public, but this is **not open source**: you may read, run, change and share it for noncommercial purposes only. For a commercial license, contact the maintainer.

The Whisperio name and logo are trademarks and are not covered by that license, see [TRADEMARKS.md](TRADEMARKS.md). Notices for bundled third-party work: [desktop/THIRD_PARTY_NOTICES.md](desktop/THIRD_PARTY_NOTICES.md).

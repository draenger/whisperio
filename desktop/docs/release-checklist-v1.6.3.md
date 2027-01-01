# Release checklist: desktop v1.6.3

Based on `docs/release-runbook.md` section 1. 1.6.3 is 1.6.2 plus the models that OpenAI and others switched off. It is
**not** a continuation of 1.6.1: `main` and `release` already hold 1.6.1 code and are not ancestors of this line. Two
runbook steps therefore change:

- Do not run `git push origin main:release`. It would build 1.6.1 code. Build this branch with a manual run instead.
- `npm run release:desktop` stops in preflight, because it accepts only `main` or `release`. Use the manual fallback
  from runbook section 1.4.

`v1.6.1` is a tag with an unpublished draft. Do not publish it. The next release from `main` needs a number above 1.6.3 and
must contain the two privacy fixes of 1.6.2 and the model changes of 1.6.3.

**Deadline:** AI cleanup with OpenAI stops in every older version on 2027-01-14, dictation with OpenAI on 2027-02-26.

## What was checked, and on which commit

- Last change to the program: `05615d1c7c8b9011c7117147b1240ae05c20bd84`.
- Last change to its tests: `8e790547b420e90a8f72eaea5c7e036e05f85c98`. Later commits may change only `.md` files.
- On Linux: typecheck, 2097 tests with coverage above the limits, build and 6 click tests passed. The tests include
  stand-ins for OpenAI, Anthropic, Mistral and AssemblyAI that accept only documented fields, and the dates around
  2027-01-14 and 2027-02-26. A profile with encrypted history went from 1.6.0 and 1.6.2 to this version and back with
  its settings and history whole (tried again after the change to unknown settings).
- API keys, on Linux with a real keyring. The started program of 1.6.2, and of this version before the fix, lost the
  stored keys when Settings opened while the key file was locked and another setting was changed later. Now they stay. Keys
  went whole from 1.6.0 and 1.6.2 to this version and back. 8 times the program was killed while saving: no key was lost.
- 1000 random runs of the key code on real files (locked, cut off, damaged, full disk, encryption off and back, killed
  while writing, GitHub sync both ways, with a stand-in for GitHub): a key went away only when its field was cleared, or
  when the file itself was damaged from outside. No key in logs, `settings.json` or, readable, in the synced copy.
- Settings that cannot be read, on Linux with a real keyring and a stand-in for every server. A stored OpenAI key, another
  provider or a local model chosen, and `settings.json` locked, cut off, empty, filled with zeros or deleted, before the start
  and while the program runs: 20 cases, each with dictation, a conversation, Reprocess, **Clean up**, Command Mode, GitHub
  sync and update checks. 1.6.2 sent audio or text to OpenAI in all 20. This version sent nothing to OpenAI in any of them,
  kept every recording, and worked again after the lock was gone, without a restart.
- 3000 random runs of the settings code on real files (locked, full disk, cut off, emptied, deleted, killed while writing):
  the chosen settings were never replaced by the defaults without the button **Use these settings**, and no key was lost.
- The hotkey while a text is being made, on Linux with real key presses, repeats of a held key and a stand-in for the
  provider: one, two and five presses, double taps, a key held down with repeats every 30, 100 and 200 ms, `--toggle`, and
  a provider that never answers. 1066 random runs of the started program: no text was lost after one press, and nothing was
  pasted after a cancel. Hold-to-talk does not exist on Linux, so only its code was tried, with a stand-in for the key.
- "on-device" was compared with the servers that the program really called, for 121 sets of providers, keys and addresses:
  it was never shown when the audio could go to another computer.
- Known limits of the hotkey: a second press counts only 0.7 to 3 seconds after the last one. In the last 0.3 seconds before
  the paste it is too late to cancel with the hotkey. When the system waits 0.75 seconds or longer before it repeats a key
  (slower than usual), one press that is held just that long can still cancel; the recording is kept, if saving is on.
- Known limits: when the settings were locked at the start, the Settings window is dark after **Retry**, also for those who
  chose the light theme, until the window is opened again. In Recordings, the reason for a failed recording starts with a
  technical "Error invoking remote method", as in 1.6.2. The windows load fonts from Google, and Chromium may ask Google for
  a component, as in earlier versions, whatever the settings say. No audio, text or key goes there.
- Known limits of keys: a key removed while system encryption is off can come back when it is on again. After the key file was
  damaged, saving a new key replaces the file, so the other keys have to be typed again.
- Not checked: Windows (also how another program locks the key file there), the signed installer, and any request to a real provider.
- After going back to 1.6.2 the new model names stay in the settings, and AI cleanup with them may leave the text as it
  was. Choose a model again there.
- Needs a real key, so a person has to try it: dictation in Polish and **Clean up** with OpenAI, Command Mode with OpenAI,
  a conversation of more than 30 seconds with OpenAI (until 2027-02-26), and, if there is a key, **Clean up** with
  Anthropic and dictation with Mistral and AssemblyAI.

## Steps (all need a person)

`SHA` is the commit that holds this version of the checklist. `BRANCH` is `fix/release-1.6.3`, moved forward to `SHA`.

1. Review the diff from `v1.6.2` and accept it. Put the release day in `CHANGELOG.md` in place of "unreleased". Then
   `git push origin SHA:fix/release-1.6.3`. Check that only texts changed after the tested commit; this must list only
   `.md` files: `git diff --name-only 8e790547b420e90a8f72eaea5c7e036e05f85c98 SHA`.
2. Linux build: `gh workflow run build.yml --ref BRANCH`. A manual run tests and builds, and never creates a release.
   The Windows runner is switched off on purpose, so the run as a whole does not finish. Wait until `test` and the Linux
   job are green, then `gh run download RUN_ID -n Whisperio-linux-1.6.3 -D dist-linux`.
3. Human smoke test of the package (runbook 1.2): hotkey, record, paste into another app, Settings, Recordings, tray
   quit. Also: turn on Groq only, check that **New Conversation** is disabled and the hint is shown. Choose a local model
   for AI cleanup, switch the model off, press **Clean up**: the text stays as it was and a short hint is shown.
   Dictate something long, stop, and press the hotkey once while it is transcribing: the bar asks, and the text is still
   pasted. Do it again with two presses, a second apart: nothing is pasted, and the recording is in Recordings. Hold the hotkey down for a
   few seconds instead: nothing is cancelled. With a local model first and a cloud provider with a key behind it, the bar
   does not say "on-device"; with the local model alone it does.
4. Create the draft (the tag appears only when it is published):
   ```bash
   gh release create v1.6.3 --draft --target SHA --title "Whisperio v1.6.3" \
     --notes-file desktop/docs/release-notes-v1.6.3.md \
     dist-linux/Whisperio-1.6.3.AppImage dist-linux/whisperio_1.6.3_amd64.deb dist-linux/latest-linux.yml
   ```
5. Windows, only on the PC that has the signing certificate, in `desktop/`, on a clean checkout of `SHA`:
   ```powershell
   npm ci; npm run typecheck; npm run test:coverage
   npm run build:win:signed
   npm run verify:signed -- dist\Whisperio-Setup-1.6.3.exe     # must print PASS
   gh release upload v1.6.3 --clobber dist\Whisperio-Setup-1.6.3.exe dist\latest.yml
   ```
   Check that the sha512 in `latest.yml` is the one of the uploaded file.
6. Antivirus check by hash, as in runbook 1.4. Do not start the copied program.
7. Check that the draft holds five files: AppImage, deb, `latest-linux.yml`, Setup exe, `latest.yml`.
8. Publish: `gh release edit v1.6.3 --draft=false --latest`.
9. Check: `gh api repos/draenger/whisperio/releases/latest --jq .tag_name` prints `v1.6.3`, and an installed 1.6.0
   offers 1.6.3 (Settings, check for updates). Windows downloads and installs it. Linux shows a link to Releases.
10. Bring the model changes and the changelog entry to `main`.

## macOS (separate)

1.6.0 is the last published macOS version. It has the two privacy problems fixed in 1.6.2 and the models that go away.
On a Mac, with the signing and notarization credentials, on `SHA`:

1. `npm ci && npm run typecheck && npm test && npm run build:mac`
2. Smoke test the dmg on a real Mac: microphone, paste, conversation, Settings.
3. Upload both zips, both dmgs, their blockmaps and `latest-mac.yml` to the v1.6.3 release.

## Rollback

Mark v1.6.3 as a pre-release or delete its `latest*.yml` (runbook section 5), then ship a fix as 1.6.4.

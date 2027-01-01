# Release checklist: desktop v1.6.2

Based on `docs/release-runbook.md` section 1. 1.6.2 is v1.6.0 plus fixes, **not** a continuation of 1.6.1: `main`
and `release` already hold 1.6.1 code and are not ancestors of this line. Two runbook steps therefore change:

- Do not run `git push origin main:release`. It would build 1.6.1 code. Build this branch with a manual run instead.
- `npm run release:desktop` stops in preflight, because it accepts only `main` or `release`. Use the manual fallback
  from runbook section 1.4.

`v1.6.1` is a tag with an unpublished draft. Installed apps do not see drafts, so it does not block 1.6.2. Do not
publish it later: 1.6.2 is newer but does not contain the 1.6.1 changes. The next release from `main` needs a number
above 1.6.2 and must contain the same privacy fix.

## Steps (all need a person)

`SHA` is the last commit of this branch (the version bump). `BRANCH` is the branch name.

1. Review the diff from `v1.6.0` and accept it. If the release day changes, correct the date in `CHANGELOG.md`.
2. Linux build: `gh workflow run build.yml --ref BRANCH`. A manual run tests and builds, and never creates a release.
   Wait until it is green, then `gh run download RUN_ID -n Whisperio-linux-1.6.2 -D dist-linux`.
3. Human smoke test of the package (runbook 1.2): hotkey, record, paste into another app, Settings, Recordings, tray
   quit. Also: turn on Groq only, check that **New Conversation** is disabled and the hint is shown.
4. Create the draft (the tag appears only when it is published):
   ```bash
   gh release create v1.6.2 --draft --target SHA --title "Whisperio v1.6.2" \
     --notes-file desktop/docs/release-notes-v1.6.2.md \
     dist-linux/Whisperio-1.6.2.AppImage dist-linux/whisperio_1.6.2_amd64.deb dist-linux/latest-linux.yml
   ```
5. Windows, only on the PC that has the signing certificate, in `desktop/`, on a clean checkout of `SHA`:
   ```powershell
   npm ci; npm run typecheck; npm run test:coverage
   npm run build:win:signed
   npm run verify:signed -- dist\Whisperio-Setup-1.6.2.exe     # must print PASS
   gh release upload v1.6.2 --clobber dist\Whisperio-Setup-1.6.2.exe dist\latest.yml
   ```
   Check that the sha512 in `latest.yml` is the one of the uploaded file.
6. Antivirus check by hash, as in runbook 1.4. Do not start the copied program.
7. Check that the draft holds five files: AppImage, deb, `latest-linux.yml`, Setup exe, `latest.yml`.
8. Publish: `gh release edit v1.6.2 --draft=false --latest`.
9. Check: `gh api repos/draenger/whisperio/releases/latest --jq .tag_name` prints `v1.6.2`, and an installed 1.6.0
   offers 1.6.2 (Settings, check for updates). Windows downloads and installs it. Linux shows a link to Releases.
10. Bring the privacy fix and the changelog entry to `main`.

## macOS (separate)

1.6.0 is published for macOS and has the same privacy problem. Until 1.6.2 has mac files, a Mac on 1.6.0 finds no
`latest-mac.yml` and says there is no update. On a Mac, with the signing and notarization credentials, on `SHA`:

1. `npm ci && npm run typecheck && npm test && npm run build:mac`
2. Smoke test the dmg on a real Mac: microphone, paste, conversation, Settings.
3. Upload both zips, both dmgs, their blockmaps and `latest-mac.yml` to the v1.6.2 release.

## Rollback

Mark v1.6.2 as a pre-release or delete its `latest*.yml` (runbook section 5), then ship a fix as 1.6.3.

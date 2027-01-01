# Release checklist: desktop v1.7.0

Based on `docs/release-runbook.md` section 1, and released from a branch like 1.6.2. `release` holds 1.6.1 code, so do not run
`git push origin main:release`. `v1.6.1` is a tag with an unpublished draft; leave it as it is.

Deadline: AI cleanup with OpenAI stops in versions before 1.6.3 on 2027-01-14, dictation with OpenAI on 2027-02-26.

## What was checked, and on which commit

- Last change to the program: `e86f42726c91cf218bc41108d05b86a2996f5b1e`. Later commits change only texts and tests. The results below
  are from that commit. All tests have to pass again on the commit that is released.
- On Linux: typecheck, 3196 tests (1 skipped) with coverage above the limits, build and 31 click tests passed.
- Going back to the real 1.6.2 and 1.6.3, with a stand-in for every server: with damaged settings or only the on-device model
  nothing left the computer, and the choices and keys were back in 1.7.0.
- Updating from 1.6.2 and 1.6.3 with 61 recordings, killed at different moments of the first start: no recording was lost.
- Not checked: Windows, the signed installer, an update from an installed 1.6.2, and any request to a real provider.

## Order

1. Linux: a manual run of `build.yml` from this branch. It tests and builds, and never creates a release.
2. Draft with the Linux files and `docs/release-notes-v1.7.0.md`.
3. Windows, on the PC with the certificate: `npm ci`, typecheck, `test:coverage`, `build:win:signed`, `verify:signed`.
4. Upload the installer and `latest.yml`. The draft holds five files then.
5. Antivirus check by hash, as in runbook 1.4.
6. A person tries the packages. The most important case: after a failed dictation, "Try again" must paste into the window where
   the dictation started, not into the one in front.
7. Publish with `--latest`. Check that an installed 1.6.2 offers 1.7.0. Windows installs it, Linux shows a link to Releases.
8. Do not publish 1.6.3 after this. It would become the latest version and take the place of 1.7.0.

macOS is separate.

## Rollback

Mark v1.7.0 as a pre-release or delete its `latest*.yml` (runbook section 5), then ship a fix as 1.7.1. Texts of deleted
recordings that the first start removed do not come back.

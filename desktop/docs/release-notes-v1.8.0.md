# Whisperio v1.8.0: correct your texts, and keep them

Platforms: **Windows** and **Linux**. The macOS build follows separately.

You can now correct what was transcribed, and making room for new recordings no longer takes your texts away.

## Read this before you go back to an older version

With more than 2 GB of recordings, 1.7.0 and 1.6 delete the oldest ones whole, with their text, as soon as you record
something. 1.8.0 deletes only the audio. So copy the `recordings` folder first. On Windows it is in `%APPDATA%\whisperio`, on
Linux in the Whisperio folder in `~/.config`. Settings, Audio shows how much space your recordings take.

## New

- "Edit text" in the details of a recording. What was transcribed is kept and one click away. You correct a conversation turn
  by turn.
- A dictation can end by itself after 3, 5, 10 or 30 seconds of silence. It is off until you choose it in Settings, Audio.
  The bar says so two seconds before the end, and a word is enough to go on.
- A conversation can be paused and continued. Nothing is recorded in between.
- Say what the summary of a day or a week should contain, in Settings, Providers, Summaries.

## Changed

- When recordings take more than 2 GB, only the oldest audio is deleted to make room. Its text stays. Audio without a text is
  never deleted for this. The app tells you at least a week before the first audio goes, with the date.

Everything that changed: `desktop/CHANGELOG.md`

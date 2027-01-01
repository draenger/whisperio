# Whisperio, next version: draft of the release notes

<!-- Put the version number in when it is known. Compared with 1.6.2. -->

**Deleting a recording now deletes its text too, a day can be summed up and sorted, and the first start takes one page.**

## Please read before you update

- **Deleted texts.** In earlier versions, deleting one recording removed it from the app and deleted its audio, but its text
  stayed in the history file on your computer. The first start of this version removes those texts for good. One exception:
  what you removed with "Delete this day" in 1.6 may still be in an old backup copy of the history.
- **Window titles.** With "Match tone to the app" on, the history also kept the title of the window you dictated into. Titles
  are no longer kept, and the old ones are deleted at the first start.
- **OpenAI through another address.** The OpenAI key now goes to OpenAI only. If you use AI cleanup through another address, it
  waits until you choose the key for it in Settings, Providers.

Your recordings, settings and keys stay.

## New

- **First start on one page.** Choose a provider, paste the key, and see whether the microphone and the hotkey work.
- **Who got the audio.** Every new recording says whether it stayed on this computer or which providers got it.
- **Summary of a day.** Press "Summarize day" and your AI provider writes a short summary. Before the first one, the app says
  who gets the text and waits for your yes.
- **Categories.** Work, Personal, Ideas, Messages, Code, To-do and your own. "Sort with AI" can fill them in for a day; a
  category you chose stays.
- **Save to a file.** One note or a whole day, as Markdown or plain text.
- **Transcribe again with another provider.** The list says where the audio would go, and only the one you pick gets it.
- **Keep less.** Keep only the text, or delete old recordings by themselves after 7, 30 or 90 days or a year. Both are off
  until you turn them on.
- **Windows: the text can go to the window you started in**, even if you go to another one while you speak. New users have
  this on. If you update, turn it on in Settings, General.
- **Windows: nothing is pasted into a password field** when the system says that it is one. Browsers are not covered.
- **"Check key"** asks the provider whether your key works.

## Safer recording

- Recordings are saved while you speak. After a crash they are in the history, ready to transcribe again. Dictations are not
  saved if you turned "Save recordings" off.
- The microphone opens only after the recording bar with its Stop button is on screen.
- Another hotkey pressed during a dictation no longer throws it away. Only Escape does.

## Fixed

- A setting changed right before you closed the window was lost.
- "Check key", AI cleanup, Replicate and AssemblyAI did not work behind a system proxy.
- Errors say what happened and what to do. An account without credit is no longer reported as "too many requests".
- Command mode without an AI key says that the key is missing.
- Everything in the settings and the history works from the keyboard and with a screen reader.

## Changed

- New icon: the teal ghost from the iPhone app. Windows may show the old one until you sign out and back in.
- Command mode has no hotkey until you choose one, because Ctrl+Shift+C is "copy" in terminals. If you update, yours stays.
- Single letters and combinations such as Ctrl+C can no longer be global hotkeys. One saved earlier is pointed out.
- "Hold to talk" is gone on Linux, where it never worked.

Full list: `desktop/CHANGELOG.md`

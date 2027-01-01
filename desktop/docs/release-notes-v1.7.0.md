# Whisperio v1.7.0: more to do with your recordings

Platforms: **Windows** and **Linux**. The macOS build follows separately.

Your recordings now have categories, a notepad, and summaries that your own AI provider writes when you ask. Whisperio also
says plainly when something did not work.

## Read this before you update

- **Texts of deleted recordings are removed for good.** Earlier versions deleted the audio of a single recording but left its
  text in the history file on your computer. The first start of 1.7.0 removes those texts. Texts removed with "Delete this day"
  in 1.6 may still be in an old backup copy of the history.
- **Window titles are removed too.** With "Match tone to the app" on, the history kept the title of the window you dictated
  into. 1.7.0 no longer keeps titles.
- **OpenAI through another address:** the OpenAI key now goes only to OpenAI. AI cleanup through another address waits until you
  choose its key in Settings, Providers.

Your recordings, settings and keys stay.

## New

- A notepad above your recordings, with a page for every day.
- A summary of a day or a week. Before the first one, Whisperio tells you who gets the text and waits for your yes.
- Categories: six ready ones and your own. "Sort with AI" fills them in for a day and leaves your choices alone.
- Every new recording names the providers that got its audio, or says that it stayed on this computer.
- You can save one note or a whole day to a file, as Markdown or plain text.
- "Transcribe again" works with a provider you pick, and only that one gets the audio.
- You can keep only the text, or have old recordings deleted after a time you choose. Both are off at first.
- The first start fits on one page: provider, key, microphone and hotkey.
- Describe your own style for "Clean up", and your AI provider writes the instruction.
- On Windows the text can go to the window you started in, even if you have moved to another one. New users have this on. If you
  update, turn it on in Settings, General. A second switch there presses Enter after the text; it is off for everyone.

## Your words are safer

- Recordings are written to disk while you speak, so a crash does not lose them. With "Save recordings to disk" off,
  dictations are not written.
- With saving off, a dictation that fails waits on the recording bar with "Try again", "Save" and "Discard". It is in memory
  only, and quitting Whisperio discards it.
- The bar has a Cancel button while your text is being made. Cancel also stops the request, so the next provider gets nothing.
- Long dictations get more time, up to 5 minutes. Conversations get 15 minutes instead of 45 seconds.
- "Pasted" and "Saved" appear only when it happened. If the clipboard or a file is in use by another program, Whisperio says so.
- On Windows nothing is pasted into a password field that the system reports. Browsers are not covered.

## Changed

- Command Mode has no hotkey until you choose one. If you update, yours stays.
- Single letters and combinations such as Ctrl+C can no longer be global hotkeys.
- On Linux, text is pasted into the usual terminals. "Hold to talk" is gone there, because it never worked.
- The icon is now the teal ghost from the iPhone app. Windows may show the old one until you sign out and back in.

Coming from 1.6.2 or older? Read the notes for 1.6.3 as well: OpenAI switches off the models that older versions use.

Everything that changed: `desktop/CHANGELOG.md`

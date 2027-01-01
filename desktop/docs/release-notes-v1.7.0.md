# Whisperio v1.7.0: more to do with your recordings

Platforms: **Windows** and **Linux**. The macOS build follows separately.

Your recordings now have categories, a notepad, and summaries that your own AI provider writes when you ask. Whisperio also
says plainly when something did not work.

## Read this before you update

- Texts of deleted recordings are removed **for good**. Earlier versions deleted the audio of a single recording but left its
  text in the history file on your computer. The first start of 1.7.0 removes those texts. Texts removed with "Delete this day"
  in 1.6 may still be in an old backup copy of the history.
- Window titles are removed too. With "Match tone to the app" on, the history kept the title of the window you dictated
  into. 1.7.0 no longer keeps titles.
- The OpenAI key now goes only to OpenAI. AI cleanup through another address waits until you choose its key in Settings,
  Providers. If you go back to 1.6, it sends the OpenAI key to that address again.
- Going back to 1.6 with a damaged settings file could send audio to OpenAI, although nobody had chosen it. After the first
  start of 1.7.0 this no longer happens: 1.6 then sends nothing and asks for the settings.
- OpenAI switches off models that older versions use: for AI cleanup on 14 January 2027, for dictation on 26 February. 1.7.0
  uses the new ones. From 26 February OpenAI cannot tell speakers apart, so conversations will need ElevenLabs, Deepgram or
  AssemblyAI.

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
  only, and quitting Whisperio discards it. On Windows "Try again" pastes only into the window where you started. On Linux
  the text goes to the clipboard.
- The bar has a Cancel button while your text is being made. Cancel also stops the request, so the next provider gets nothing.
- Long dictations get more time, up to 5 minutes. Conversations get 15 minutes instead of 45 seconds.
- OpenAI takes files up to 25 MB, about 27 minutes of dictation. A longer one is not sent, and Whisperio says so.
- Conversations take less space: about 14 MB for an hour instead of 55.
- "Pasted" and "Saved" appear only when it happened. If the clipboard or a file is in use by another program, Whisperio says so.
- On Windows nothing is pasted into a password field that the system reports. Browsers are not covered.

## Changed

- Usage counts the real length of a recording. Before, most dictations counted about four times as long, and so did their cost.
  Older numbers are not corrected, but you can reset them in Usage.
- Command Mode has no hotkey until you choose one. If you update, yours stays.
- Single letters and combinations such as Ctrl+C can no longer be global hotkeys.
- On Linux, text is pasted into the usual terminals. "Hold to talk" is gone there, because it never worked.
- The icon is now the teal ghost from the iPhone app. Windows may show the old one until you sign out and back in.

Everything that changed: `desktop/CHANGELOG.md`

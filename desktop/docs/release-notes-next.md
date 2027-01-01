# Whisperio, next version: draft of the release notes

<!-- Proposed number: 1.7.0. Compared with 1.6.2; what 1.6.3 already has is in a section of its own. -->

**Deleting a recording now deletes its text too, there is a notepad next to your recordings, and the app no longer says that
something worked when it did not.**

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
- **Notepad.** A page for every day, above your recordings, to write on next to what you dictated. It is saved as you type,
  and encrypted when your history is. Deleting recordings keeps it unless you tick it.
- **Week.** How many words you dictated, and a summary of the week when you ask for it. The app asks before the text leaves.
- **Your own style for Clean up.** Describe it in your words and your AI provider writes the instruction. Key points and
  Summary are ready-made.
- **Cancel for the AI.** Clean up and Command mode have a Cancel button and end after two minutes without an answer. Your
  text stays as it was.
- **Categories.** Work, Personal, Ideas, Messages, Code, To-do and your own. "Sort with AI" can fill them in for a day; a
  category you chose stays.
- **Save to a file.** One note or a whole day, as Markdown or plain text.
- **Transcribe again with another provider.** The list says where the audio would go, and only the one you pick gets it.
- **Keep less.** Keep only the text, or delete old recordings by themselves after 7, 30 or 90 days or a year. Both are off
  until you turn them on.
- **Windows: the text can go to the window you started in**, even if you go to another one while you speak. New users have
  this on. If you update, turn it on in Settings, General.
- **Windows: nothing is pasted into a password field** when the system says that it is one. Browsers are not covered.
- **Windows: "Always press Enter after pasting"**, off until you turn it on.
- **"Check key"** asks the provider whether your key works.

## The app says what really happened

- **"Pasted" means pasted.** When another program holds the clipboard, the app tries again and then says "Not pasted". Before,
  it could paste what was on the clipboard earlier.
- **"Saved" means saved.** The settings say when an API key could not be stored or removed.
- **"You're up to date"** is not shown when the check failed, for example without a connection.
- **After deleting,** the app says when an audio file is still on the disk because another program uses it. The next start
  deletes it. "Erase all" also counts safety copies, and they no longer come back as recordings.
- **Start with the computer:** General says when the switch is on but Windows will not start the app.
- GitHub sync no longer replaces good keys in your repository with empty ones.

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

## Also in 1.6.3

If you come from 1.6.2 or older, this is new for you too:

- **Models.** OpenAI switches off the models older versions use: on 14 January 2027 for AI cleanup and Command mode, on
  26 February 2027 for dictation. The app uses the new ones and replaces a retired one you had chosen. Models of Anthropic,
  Mistral and AssemblyAI are updated as well.
- **Conversations.** From 26 February 2027 OpenAI cannot tell speakers apart. Turn on ElevenLabs, Deepgram or AssemblyAI for
  them. Until then, OpenAI also takes conversations longer than 30 seconds.
- **Half an answer** of the AI, or a refusal, no longer takes the place of your text.
- **API keys.** A stored key that could not be read for a moment could be deleted by the next change in Settings. That no
  longer happens, and Settings say when a key cannot be read.

## Changed

- Providers and Recordings are calmer: days are called Today and Yesterday, and things you rarely need are folded. Sorting,
  saving and deleting a day are under "More" next to it.
- A long history opens faster, because only the newest recordings are drawn at first.

- New icon: the teal ghost from the iPhone app. Windows may show the old one until you sign out and back in.
- Command mode has no hotkey until you choose one, because Ctrl+Shift+C is "copy" in terminals. If you update, yours stays.
- Single letters and combinations such as Ctrl+C can no longer be global hotkeys. One saved earlier is pointed out.
- "Hold to talk" is gone on Linux, where it never worked.

Full list: `desktop/CHANGELOG.md`

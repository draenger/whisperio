# Changelog

## Unreleased

- Windows: "Transcribe a file" in the recordings window turns an mp3, m4a, wav or ogg file of up to 25 MB into text. You can
  also drop the file on the window. The result is in the history, and the file goes to the provider that you dictate with.
  The window says which one that is. Groq takes a little less than 25 MB, and Replicate 10 MB. A larger
  file is not sent to them: Whisperio says so, or uses the next provider that you turned on.
  If you save no recordings, no copy of the file is made. The text goes into the history only with "Keep the text without the
  audio"; otherwise it stays on the screen until you close it or transcribe another file. If you close the window first, the sending ends.
  For a model on your own computer or server a file may be an hour long; a longer wav file goes there as it is.
- A new hotkey is saved whole also when you let go of Ctrl, Alt or Shift before the other key. Before, only the rest of it could be saved.
- "Pasted" with the number of words stays on the bar a little longer, for one and a half seconds. The next dictation does not wait for it.
- "Update ready" next to the version number is easier to read in the light theme.

## v1.9.0 (not released yet)

- "Ready" with your own server means that it has answered. If it does not, Whisperio says what to do, and looks again when you
  come back to the window. An address without http:// is completed, and you see what it was changed to. When the path is
  wrong, the right one is offered. The check sends nothing you said, for some servers a second of silence, and only to the address you entered.
- Your key and your recordings go only to the server you entered. Before, a server could send them on to another port of the
  same computer. If yours sends requests on, Whisperio says so; enter the address it leads to.
  A server that only sends them to another path of its own is Ready, because dictation works there.
- A dictation that failed says so on the bar also when it is saved in Recordings, with "Try again". The bar goes away after
  half a minute, or when you dictate again.
- After Escape, "Undo" stays on the bar for 6 seconds and transcribes the dictation after all. The microphone is closed at
  once, and the recording is only in memory until then. Dictations under 2 seconds are gone at once. The key for the bar
  (Ctrl+Alt+Enter) works for "Undo" too.
- A dictation that failed says why on the bar, for example "OpenAI did not accept the key".
- Without a provider, a hotkey shows on the bar what to do, with "Open Settings". Before, only a notification said it.
- A hotkey pressed while the text is still being pasted starts the next recording. Before, that press was lost.
- When nothing was said, the bar says "No speech recognised". Before, only a notification did. In Recordings such a recording
  has a neutral sign instead of the green one.
- "Ready" with your own server goes away within about half a minute when the server stops while Settings is open. For that
  Whisperio sends it a short request without sound every 30 seconds, only while Settings can be seen. A server that was gone
  and is back gets the whole check once.
- A media key, for example the button of a headset, can be the dictation hotkey. Whisperio then adds one from the keyboard that
  does the same, because some headsets stop sending the button while their microphone is on. Hold to talk does not work with it.
- A hotkey that another program had when Whisperio started works again once that program lets go of it: choose it again in
  Settings, Hotkeys. Before, Whisperio had to be started again.
- Windows: when you switch off the start of Whisperio in the Task Manager or in the Windows settings, it stays off. Before,
  Whisperio switched it on again at its next start. Settings, General says that it is off in Windows and has a button that
  takes you there.
- Windows: an update that you start in Whisperio no longer asks again whether to update and for whom. This works from 1.9.0 on,
  whichever version you come from. A silent install (/S) over an older version works; before, it waited for an answer.
  It does not start Whisperio afterwards.
- A new hotkey is saved also when something else in Settings changes while you hold it down.
- "Check server" takes the first click also when the address is completed at that moment.
- When your server answers with a web page instead of a transcription, the bar says so.
- "Offline, private" stands next to Local Model only when the address is on this computer.
- Whoever still has Ctrl+Shift+C for Command Mode from an earlier version is asked once whether to remove it. In terminals
  it is the key for copying.
- Hotkeys shows the default dictation hotkey. It said "Not set", although the hotkey worked.
- With the light theme, windows no longer open dark for a moment.
- "Try again", "Save" and "Discard" on the bar work from the keyboard. While a dictation waits there, Ctrl+Alt+Enter (or
  Alt+Shift+Enter, when another program has the first) brings the keyboard to the bar, and Esc takes you back.
- When silence ends a dictation, Enter is never pressed, also not with the hotkey that dictates and sends. The text is
  pasted, and the bar says that Enter is left out. You may only have stopped to think.
- After a change from Whisperio's own server to another one, that server no longer gets the old model name ("ggml-…").
- Settings no longer gets your stored API keys. It sees that there is a key and how it ends, for example "ends in a1b2". You
  can check, change and remove it as before. A key you have just typed stays in the field until the window is closed.
- "Paste while I speak" (Settings, General, on Windows). After each pause of about a second the text so far is pasted in the
  window where you started. It is off until you turn it on. While you are in another window the text waits for the end. Esc
  keeps what is pasted and offers the last words for 6 seconds. When a provider fails, the rest comes at the end.
- Settings has three pages instead of one long one: Providers (who turns speech into text, your keys, language, vocabulary),
  AI text (cleanup, summaries, tone) and Snippets. Nothing is gone and no setting changes. A key for OpenAI or Replicate
  is still entered once.
- The theme can follow your system (Settings, General). New users start with that; if you update, yours stays.
- The text in Settings and Recordings can be bigger: 110, 125 or 140 percent, in Settings, General, or with Ctrl and + or -.
- Whisperio asks before it starts with your computer. Until you answer, it does not. If you update, nothing changes.
- On Linux and macOS, where Whisperio cannot start a model, Settings no longer offers to download one.

## v1.8.0 (not released yet)

Release notes: docs/release-notes-v1.8.0.md (EN), docs/release-notes-v1.8.0.pl.md (PL).

- Correct the text of a recording: "Edit text" in its details. What was transcribed is kept and one click away, "Undo" takes
  back the last change, and transcribing again asks before it replaces your version, also one you are still typing. A conversation is corrected turn by turn.
- "End a dictation after silence" (Settings, Audio), after 3, 5, 10 or 30 seconds. It is off until you choose it. What
  counts as silence depends on your voice and on the noise around you; in doubt the recording goes on. A door or a short cough
  before your first word does not count as speaking. The bar says it two seconds before the end, and a word is enough to go on.
- A conversation can be paused and continued, on the bar and in Recordings. Nothing is recorded in between.
- Say what the summary of a day or a week should contain (Settings, Providers, Summaries).
- When recordings take more than 2 GB, only the oldest audio is deleted to make room. Until now the whole recording went, with
  its text. Audio that has no text yet is never deleted for this. Settings, Audio shows how much space is used. At
  least a week before the first audio goes, the app says so, with the date.
- Going back to 1.7.0 or 1.6 with more than 2 GB of recordings: with the next recording that version deletes the oldest ones
  whole, with their text. Make a copy of the `recordings` folder first.

## v1.7.0 (January 2027)

It also contains the fixes of 1.6.2 and 1.6.3. Release notes: docs/release-notes-v1.7.0.md (EN),
docs/release-notes-v1.7.0.pl.md (PL).

### A dictation that failed
- With "Save recordings" off, a dictation that gave no text was lost. Now it waits on the bar: "Try again", "Save" or
  "Discard". It is only in memory and is gone when the app closes. It goes to the disk only when you choose "Save".
- "Try again" pastes only into the window where you started. Where the system does not tell the app which window that is
  (macOS and Linux), the text goes to the clipboard.
- The bar has a "Cancel" button while a dictation is transcribed.

### Going back to 1.6
- 1.6 takes a provider it does not know for OpenAI. Whoever used only the experimental on-device model, or had damaged
  settings, and went back to 1.6 with a stored OpenAI key would have sent audio there. Once 1.7.0 has been started, 1.6 sends
  nothing in these two cases and asks for the settings. The key and your choices stay for 1.7.0.

### Long recordings
- A long dictation gets more time before the app gives up: one second more for every second of it, up to five minutes.
- OpenAI takes at most 25 MB: about 27 minutes of dictation. A longer one is not sent, and the app says so. The recording is kept.
- An hour of conversation is about 14 MB instead of 55, so OpenAI takes conversations of up to about an hour and 50 minutes.

### Usage
- The length of a recording is read from the file. Before, most dictations counted about four times as long as they were, and
  so did their cost. Numbers from before this version are not changed, so the current month can still be too high. You can
  reset them in Usage.

### Clean up and Command Mode
- Both can be cancelled, and end after two minutes without an answer. In Command Mode the bar stays on the screen while the
  AI works. Cancel and Escape work from the first moment until the answer is there. What was cleaned up before stays.

### Recordings
- A day shows "Summarize day" and "More". Sorting, saving and deleting the day are in that menu, which works from the keyboard.
- A long history opens faster: the newest 100 recordings are drawn first, and more as you scroll.

### Local model
- On Windows, a local model that was just started stayed in use only until the next change in Settings, which put the old
  address back. Now it stays.
- A model that could not be downloaded or started says so. Before, the download stood at 0%.

### Simpler words
- One word for one thing: cleanup templates are "Styles", "Re-transcribe" and "Reprocess" are "Transcribe again", an engine is a
  provider, and "Provider Chain" is "Speech to text". Long descriptions in General, Audio, Providers and Privacy are shorter.

### Messages that were not always true
- When another program holds the clipboard, a dictation tries again and then says "Not pasted". Before, the old content of
  the clipboard was pasted and the app said "Pasted".
- "Your text is in Recordings" is said only when it is there.
- An API key that could not be stored or removed is no longer "Saved". While the file with the keys is held by another
  program, it is not written over, so the other keys stay.
- A stored API key that could not be read when Settings opened was shown as an empty field, and the next change of any
  setting deleted it. Settings now send only the keys that you changed, and say when a stored key cannot be read.
- GitHub sync does not replace the copy there with empty keys when the keys on this computer cannot be read. "Pulled" says
  how many keys could not be stored.
- "Erase all" and switching on encryption count safety copies that could not be deleted. Such a copy is deleted at the next
  start and does not come back as a recording.
- A usage reset that failed does not show zeros, and numbers that cannot be read are not "No usage".
- When an audio file of a deleted recording is held by another program, or the notepad could not be read, Recordings say so.
- When a finished dictation could not be written to Recordings, the app says that it may still show "Processing...".
- General says when Windows will not start the app, although the switch is on.

### Updates
- When the newest release has no file for your system, which happens on a Mac when Windows comes first, the app says so
  instead of "You're up to date". It also no longer says that when it could not check, for example without a connection.

### OpenAI switches off the models this app used (also in 1.6.3)
- AI cleanup and Command Mode with OpenAI use `gpt-6-luna`. `gpt-4o-mini`, `gpt-4o` and `gpt-4.1` stop working on
  2027-01-14; if you had chosen one of them, the app now uses the new one. A server at your own address is not changed.
- Dictation with OpenAI uses `gpt-transcribe`. The old model goes away on 2027-02-26; until then it is tried once when
  OpenAI refuses the new one.
- From 2027-02-26 OpenAI cannot tell speakers apart. Conversations then need ElevenLabs, Deepgram or AssemblyAI, and the
  app says so. It does not send the recording to another provider by itself.
- Conversations over 30 seconds with OpenAI: the request now has `chunking_strategy`, which OpenAI requires for them.
- An answer of OpenAI that was cut off or refused is not pasted in place of your text.
- AI cleanup with Anthropic uses Claude Haiku 5.5, and a retired Claude model saved in the settings is replaced. Claude
  Sonnet 5 and Opus 4.8 refused every request, because the app sent them a temperature; it no longer does. An answer that
  was cut off or refused is not pasted in place of your text.
- Mistral: dictation uses `voxtral-mini-transcribe-3`. AssemblyAI: with automatic language detection, languages that its
  newest model does not know go to the older one again.

### Security
- The OpenAI key goes to OpenAI only. Before, AI cleanup sent it to whatever stood in "Server address", even without a
  word when a local model did not answer. Another server has a key of its own now. **If you use OpenAI through another
  address, AI cleanup waits until you choose its key** in Settings, Providers; one click brings the old way back.
- When the settings file was held by another program, damaged or deleted, the app used the default settings. Their provider is
  OpenAI, so with a stored OpenAI key the audio or text could go there although you had chosen another provider. Now the
  settings read last stay in force. When there are none, nothing is sent, the recording stays in Recordings and the app
  says why. A damaged file is kept as a copy, and nothing is sent until you confirm the new settings. When the file was held
  at the start, hotkeys and update checks come back by themselves once it is free.
- The key of your own server is sent only to the server it was entered for. Before, changing the address, also by a
  typing mistake, sent the old key to the new address.
- Deleting one recording now deletes its text as well. Before, the recording disappeared from the app and its audio was
  deleted, but the text stayed in the history file on this computer, and in its backup files. **Texts left there by earlier versions are removed at
  the first start of this version.** "Delete All" and "Delete this day" always removed them.
- Conversations are sent only to a provider that is turned on in Providers. Before, a stored key was enough: a
  conversation could go to ElevenLabs, OpenAI, Deepgram or AssemblyAI although you had turned that provider off. If none
  of the providers you turned on can tell speakers apart, nothing is sent and the app says so.
- Only pages inside the app's own folder can use the microphone or call the main process. Before, any local
  HTML file opened in a Whisperio window was trusted and could read the settings.
- The recording bar now runs in the sandbox like the other windows, and every message to the main process is checked.
- The app no longer asks a Google server for spelling dictionaries, and neither does its updater.
- With "Match tone to the app" on, the history also kept the title of the window you dictated into, although the
  settings promised that only the program's name is read. Titles are no longer kept. **The ones already in your history
  and in its backup files are deleted for good at the first start of this version**; nothing used them. Recordings and texts stay.
- The windows no longer contact Google for fonts; the same fonts now come with the app.
- The packaged app can no longer be started as a plain Node.js runtime or with a debugger attached.
- Updated build tools with known vulnerabilities.

### New
- First start: choose a provider, paste the key, and see whether the microphone and the hotkey work, all on one page.
- A recording says who got its audio: "Stayed on this computer", or the names of the providers, also of one that failed. For
  recordings made before this version it says "Not known".
- Recordings can be kept as text only: for every new dictation (Settings, Audio) or for one recording with "Delete audio,
  keep text".
- Delete old recordings by themselves, after 7, 30 or 90 days or a year: only the audio, or the text too. It is off until you
  choose it. Deleting starts after the next start of Whisperio, so you can still change your mind. After the clock of the
  computer jumps back by more than a day or forward by more than 30 days, nothing is deleted for a week.
- Categories for recordings: Work, Personal, Ideas, Messages, Code, To-do and your own. Choose one in the recording, and show
  only one category above the list.
- "Sort with AI" gives a category to the recordings of a day that have none, when you press it. The app asks
  before the text leaves, also if you already said yes to a summary; a category you chose is never changed.
- Summary of a day by your AI provider, when you press "Summarize day" and never by itself. Before the first one the app
  says who gets the text and waits for your yes; after a change of provider it asks again. The summary is encrypted like
  the history and is deleted together with any recording it was made from.
- Easier to read: days are called Today and Yesterday, the delete buttons are red only when you point at them, cleanup
  templates and the default vocabulary are folded, and Language is right below the providers.
- In the recordings, the arrow keys go from one to the next. Screen readers get headings and a main area.
- When another program holds a hotkey you try to set, the explanation stays on the screen.
- A notepad above the recordings: a page for every day, to write on next to what you dictated. It is saved as you type
  and encrypted when the history is. Text that cannot be saved, for example on a full disk, is kept while the window is
  open and tried again. Deleting recordings keeps it unless you choose otherwise, and nothing deletes it by
  age. "Erase all history" in Privacy deletes it too, and says so.
- Two more ready-made styles for Clean up, Key points and Summary, and "Describe your own style": your AI provider writes
  the instruction from your description. Existing lists are not changed; the ready-made ones are one click away.
- "Week" above the recordings: how many words you dictated, and a summary of the week by your AI provider when you ask for
  it. Same question before the text leaves as for a day.
- Save a note, or all notes of a day, as a Markdown or text file. The file is not encrypted; if your history is, the app
  says so before you save. If saving fails, a file that was there before stays as it was.
- Re-transcribe a recording or a conversation with an engine you pick, next to "Re-transcribe". Only that one gets the audio.
- Windows: the text can go to the window you started in, even if you go to another one while you speak. If that window
  is closed or cannot be reached, nothing is pasted, the text stays on the clipboard and the app says so. On for new
  users; if you update, turn it on in Settings, General.
- Windows: text is not pasted into a password field, where the system tells which one it is. Browsers, and programs built
  like them, are not asked, because the question itself would slow them down.
- Windows: "Always press Enter after pasting", off by default.
- The recording bar shows the name of the microphone in use, and the keys that finish and cancel.
- The first start opens the settings with three short steps, and the status says "Needs setup" until a
  provider can transcribe.
- After the first key the settings offer a field to try a dictation in.
- "Check key" asks the provider whether a key works, and a link opens the page where keys are made.
- Settings and history work from the keyboard and with a screen reader. Animations stop when the system
  asks for reduced motion.

### Changed
- A key that the provider refused no longer counts as ready. A busy provider or a lost connection is not shown as a wrong key.
- When no hotkey works, the settings say so instead of naming one that does nothing.
- Recordings show the time and two lines of text per row. Escape closes the details. "Re-transcribe" is off when the
  audio file is gone.
- The command mode has no hotkey until you choose one; Ctrl+Shift+C took copying away from terminals. If you already
  use Whisperio, your hotkey stays.
- Deleting a single recording asks first.

### Fixes
- A setting changed less than half a second before the window was closed was lost. It is saved now.
- Command mode without a key for an AI provider says that the key is missing, not "Rewrite failed".
- The last provider that is on says why it cannot be turned off, and the header names only providers that have a key.
- "Reset" in Usage asks before it deletes the numbers. Enter in a key field checks the key.
- The Sync tab is hidden in builds that cannot connect to GitHub.
- "Ready" means that the key works: a new key has to be accepted first, also after a restart, and a key refused during a dictation shows as
  "Key refused".
- Everything works behind a system proxy: "Check key", AI cleanup, Replicate and AssemblyAI did not.
- Linux: a hotkey that is held down no longer starts and stops again and again. A second press counts after 0.7 s.
- A busy provider (errors 429 and 5xx) gets one more try, after the time it asks for, if no other provider is behind it.
- The notification about a failed transcription says that the recording is kept.
- Hotkeys: a combination that another program uses gets a message instead of silence. "Hold to talk" is no longer
  offered on Linux, where it never worked.
- The bars on the recording bar show the real sound level. Flat bars mean that the microphone hears nothing.
- Linux: the tray icon was empty.
- The reason why "Re-transcribe" failed is shown even if you opened another tab meanwhile.
- A downloaded update can still be installed after a later update check fails, for example without internet.
- GitHub Pull no longer deletes a key saved on this computer when the copy on GitHub has no such key. To remove a key
  from a second computer, remove it there.
- The recording timer no longer starts over after a minute.
- Global hotkeys keep working when you leave the Hotkeys tab or close the window while setting a new one.
- Errors name the missing key or the microphone problem, and a click on the notification opens the right settings.
- The microphone is never on without a sign: one part of the app opens it, the recording bar is on screen on
  every display while it is open, and the bar has a Stop button. Before, the command hotkey during a dictation
  (or the other way round) and a double click on "New Conversation" could leave it on unseen.
- The microphone opens only after the recording bar with its Stop button is on screen. If the bar does not load
  within a second, nothing is recorded and the app says so.
- While a full-screen game or film covers the bar, a quiet sound marks the start and the end of a recording (Settings,
  Audio). On Linux it marks every recording, because the app cannot tell there whether the bar is covered. The tray icon shows every recording and has "Stop recording" in its menu.
- "Re-transcribe" that hears nothing keeps the earlier text and says so.
- Recordings are written to disk while you speak. Closing a window, quitting or a crash no longer loses them:
  they are in the history after the next start, ready to transcribe again. This also covers a provider that
  never answers. With "Save recordings to disk" off, dictations are still never written to disk.
- Switching "Save recordings" off, or history encryption on, also applies to the recording in progress.
- A full disk no longer leaves a second, cut-off copy or an empty file, and the message says what was kept.
- With "Save recordings to disk" off, a dictation that gave no text was lost. Now it waits on the bar, in memory only, with
  "Try again", "Save" and "Discard". Quitting Whisperio discards it.
- Another hotkey pressed during a dictation ends it and keeps it in the history; only Escape throws it away.
- A hotkey pressed while the app was still transcribing threw the text away without a word. Now the first press asks "Still
  transcribing. Press again to cancel." and only a second one within three seconds cancels.
- The bar has a Cancel button while a dictation is transcribed.
- "Cancel" ends the request that is on its way. Before, the audio still went to the provider, and to the next one.
- Your own server gets the name of the model and the terms you added. It does not get the built-in English terms: small
  models put them into speech in other languages.
- A local model (whisper.cpp) no longer breaks the line in the middle of a word, and "[BLANK_AUDIO]" or "[music]" is not
  pasted when nobody spoke.
- Conversations were given up after 45 seconds; they now get 15 minutes. In a dictation your own server gets twice the
  length of the recording on top of the 45 seconds, at most 5 minutes, or 2 when another provider comes after it.
- A long dictation gets more time with cloud providers too: a second more for every second of it, at most 5 minutes, or 2
  when another provider comes after it. Before, it was given up after 45 seconds.
- A conversation takes about a third of the space, so an hour fits into the 25 MB that OpenAI accepts. One that is too big
  says so before it is sent.
- "Hold to talk" switched in the tray menu is no longer put back by an open Settings window.
- Files left behind by a save that was cut off are deleted at the next start.
- The "Clean up" menu stays inside the window, and the version number can be read in the smallest Settings window.
- macOS and Linux: the first steps no longer offer a model download. The app can start a model only on Windows, and says so.
- Linux: in terminals the text is pasted with the keys they know: Ctrl+Shift+V, or Shift+Insert in xterm and urxvt. Ctrl+V
  does not paste there.
- "End" in a long history draws only the last recordings, not everything before them.
- The Updates tab says what really happens on your system: on Linux you download a new version yourself.
- An open list of recordings shows a new dictation by itself.
- Escape still cancels after the settings were changed during a dictation.
- Starting the program a second time (its icon, or "Whisperio --toggle") no longer disturbs a recording in progress.
- "Delete all" works on a full disk, and during an encrypted dictation it no longer costs you that dictation.
- Switching encryption on also covers the part of a recording that could not be saved.
- A conversation keeps recording when you close the window or change the tab.
- Opening the settings no longer turns the microphone on to read device names.
- Without a key or a local model, the hotkey says so at once instead of recording first. The settings also show
  when there is no microphone.
- Failed recordings say what happened and what to do instead of a technical message, and name the right provider.
- The key field opens by itself for a provider that has no key yet.
- A single letter saved as a hotkey by an older version is switched off, because it could not be typed anywhere else.
- A single letter, Ctrl+C, Ctrl+W and their like, Ctrl+Alt with a key that types letters such as ą, or a hotkey already in use can no longer be chosen as a global hotkey. One
  saved by an older version is pointed out.
- When another program owns the hotkey, the status says "Check hotkey" and shows the one that works.
- Recording a new hotkey no longer gets stuck when Shift is released first.
- "Re-transcribe" works with a local model and gives it up to 15 minutes. It shows that it is working, and a failure no
  longer hides the text you already had.
- The sound wave of a recording was made up; a plain progress line replaces it. A missing audio file is named as such.
- Failed recordings show their whole message in the list, and "AI cleanup" is only lit when every dictation is cleaned up.
- When nothing was recognised, the app says so. An account without credit is no longer reported as "too many requests".
- Switches can be told apart in the high contrast mode of the system.
- A notification and the history describe the same error in the same words.
- The menu no longer moves when you open Recordings, and the status strip has no scroll bar.
- Updates no longer says "You're up to date" before anything was checked.
- Lists have their arrow again, the search box has one focus ring, the recordings header no longer wraps, and
  the title bar mascot rests after a while instead of keeping the processor busy.
- Removed the "Output Device" setting: nothing used it.
- "Pasted" is shown after the text was pasted, and no longer stays over the next recording.
- "on-device" is shown only when every provider that could get the audio runs on this computer, also after one of them failed,
  and the text is not sent on for automatic cleanup.
- Text is readable in both themes with every accent color, and missing borders and backgrounds are back.
- The Sync tab no longer says that keys can be restored on another computer. They cannot.
- A voice command that finishes after you cancelled it is no longer pasted.
- Linux: when `xdotool` is missing or fails, you get a message and your text stays in the clipboard.
- Transcript cleanup through Claude uses the same default model as the model picker.

## v1.6.1 — 2026-11-04

Teal app icon, clear network error messages, and a retry for undeletable plain recordings.
Release notes: docs/release-notes-v1.6.1.md (EN), docs/release-notes-v1.6.1.pl.md (PL).
Platforms: Windows now (macOS separately).

### App icon (PR #108)
- App, installer, uninstaller, window and tray icons are now the teal ghost from the iOS
  app instead of the purple one (Windows .ico, macOS .icns, Linux png set; tray uses a
  cut-out ghost on a transparent background). Purple duplicates removed; a test guards the set.
- Windows caches icons: the old icon can stay on the shortcut or taskbar until Explorer is
  restarted or the user signs out and back in.

### Error messages (PR #102)
- Offline errors from Electron `net` (`net::ERR_*`) and Node (`ECONNRESET`, `EAI_AGAIN`) now
  map to "Network error. Check your connection." instead of showing the raw code.
- A Replicate request aborted at 55 s now says it timed out after 55s.

### Erase all, history encryption off (PRs #103, #104)
- Audio files and index backups that cannot be deleted are counted, reported ("Couldn't
  delete N file(s). Will retry on next start.") and retried by the startup sweep. Before,
  the index entry was dropped and the plaintext file stayed on disk unnoticed.

### Network (PR #92)
- Local-network address check judges IPv6 unique-local / link-local by value, not by text prefix.

### Tests
- Added tests for update signature and updater hooks, recordings path containment, usage and
  failure notifications, vocabulary/settings edges, model download and Parakeet
  (PRs #86, #87, #89-#91, #94, #97, #99-#101, #103, #105).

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

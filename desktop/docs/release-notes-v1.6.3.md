# Whisperio v1.6.3: models that keep working

Platforms: **Windows** and **Linux**. The macOS build follows separately.

OpenAI is switching off the models Whisperio used. Without this update, **AI cleanup and Command Mode with OpenAI stop
working on 14 January 2027, and dictation with OpenAI on 26 February 2027**.

- AI cleanup and Command Mode now use GPT-6 Luna. If you had chosen a model that is going away, the app switched to this
  one for you.
- Dictation now uses `gpt-transcribe`.
- **Conversations:** from 26 February OpenAI no longer has a model that tells speakers apart. Turn on ElevenLabs, Deepgram
  or AssemblyAI in Providers for them. Whisperio never sends a conversation to another provider by itself.
- Until then, conversations longer than 30 seconds work with OpenAI. It refused them, because the app left out a setting
  that OpenAI requires.
- When the AI stops halfway or refuses, your own text stays. Half an answer no longer takes its place.

OpenAI lists lower prices for both new models than for the default ones they replace.

## Other providers

- **Anthropic:** if you had not chosen a model, AI cleanup left your text as it was, because the app asked for a model that
  no longer exists. It now uses Claude Haiku 5.5. Claude Sonnet 5 and Opus 4.8 work again too.
- **Mistral:** dictation uses Voxtral Mini Transcribe 3.
- **AssemblyAI:** with automatic language detection, languages its newest model does not know are recognised by the older
  one again.

## API keys

- A stored key that could not be read for a moment could be deleted by the next change in Settings. That no longer happens,
  and Settings say when a key cannot be read.

## Privacy

- If the settings file could not be read, was damaged or was deleted, Whisperio could send audio or text to OpenAI, when an
  OpenAI key was stored, although you had chosen another provider. Now it keeps to the settings it read last. If it has
  none, it sends nothing and says why.
- The recording bar said "on-device" although the audio could go to a cloud provider after the local model failed, or to
  your own server at another address. Now it says so only when the audio cannot leave this computer.

## Hotkey

- Pressing the hotkey while Whisperio was still transcribing threw the text away. Now it asks first, and a second press
  within three seconds cancels. A double tap, or a key held down, counts as one press.
- After you cancelled, a text or a Command Mode answer could still be pasted. Now it is not.

Your settings, history and keys stay as they are.

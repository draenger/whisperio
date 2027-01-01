# Whisperio v1.6.2: conversations go only to providers you turned on

Platforms: **Windows** and **Linux**. The macOS build follows separately.

## What was wrong

In 1.5.0, 1.5.1 and 1.6.0, **New Conversation** looked only at which API keys were saved. The recording could go to
ElevenLabs, OpenAI, Deepgram or AssemblyAI even if you had turned that provider off. Ordinary dictation was not affected.

In AI cleanup and Command Mode, if your AI provider was not OpenAI, for example a local model, and it did not answer, a
second try could send your saved OpenAI key to the address in "AI Base URL".

## What changes

- A conversation goes to the first provider in your list that can tell speakers apart and has a key.
- If no such provider is turned on, nothing is sent. The button is off and the app tells you what to turn on.
- If you turn the provider off while recording, nothing is sent either. The recording stays in Recordings.
- With another AI provider, the OpenAI key no longer goes to that address. If you chose OpenAI and entered another address
  yourself, it still does.

If you saved a key for a provider you had turned off and recorded conversations, that provider may have received them.
You can check this in your account with that provider.

Your settings, history and keys stay as they are.

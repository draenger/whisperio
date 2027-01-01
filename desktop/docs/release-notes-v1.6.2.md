# Whisperio v1.6.2: conversations go only to providers you turned on

Platforms: **Windows** and **Linux**. The macOS build follows separately.

## What was wrong

In 1.5.0, 1.5.1 and 1.6.0, **New Conversation** looked only at which API keys were saved. The recording could go to
ElevenLabs, OpenAI, Deepgram or AssemblyAI even if you had turned that provider off. Ordinary dictation was not affected.

The same versions had a second problem, in AI cleanup and Command Mode. If your AI provider was not OpenAI, for example a
local model, and it did not answer, the app quietly tried once more and sent your text with your saved OpenAI key to the
address in "AI Base URL". This happened when that address was on your computer or local network.

## What changes

- A conversation goes to the first provider in your list that can tell speakers apart and has a key.
- If no such provider is turned on, nothing is sent. The button is off and the app tells you what to turn on.
- If you turn a provider off while recording, it does not get that recording. If no other suitable provider is on, nothing
  is sent and the recording stays in Recordings.
- With another AI provider, the OpenAI key no longer goes to that address. If you chose OpenAI and entered another address
  yourself, it still does.
- If your local model needs more than 1.5 seconds to respond to the first check, AI cleanup leaves your text as it was.
  Before, the second try could hide this.

If you saved a key for a provider you had turned off and recorded conversations, that provider may have received them.
Your account with that provider may show it.

If someone else runs the server at your "AI Base URL", replace your OpenAI key. That server may have received it.

Your settings, history and keys stay as they are.

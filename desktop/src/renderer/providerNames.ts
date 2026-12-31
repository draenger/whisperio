/** Names shown to people. Internal ids ("selfhosted") must not reach the screen. */
const PROVIDER_NAMES: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  elevenlabs: 'ElevenLabs',
  selfhosted: 'Local Model',
  local: 'Local Model',
  replicate: 'Replicate',
  groq: 'Groq',
  deepgram: 'Deepgram',
  assemblyai: 'AssemblyAI',
  mistral: 'Mistral',
  parakeet: 'Parakeet',
  conversation: 'Conversation',
  command: 'Command mode'
}

export const providerName = (id: string): string => PROVIDER_NAMES[id] ?? id

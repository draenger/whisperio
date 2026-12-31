/** What the providers in the chain need before the first dictation can work. */
export interface ProviderSetup {
  providerChain: string[]
  /** Provider id -> its key, or the server address for the local model. */
  credentials: Record<string, string>
}

/** Same rule as isProviderConfigured() in main/transcribe.ts: one usable provider is enough. */
export function isSetUp({ providerChain, credentials }: ProviderSetup): boolean {
  // Parakeet is only offered once it is installed, and it needs no key.
  return providerChain.some((id) => id === 'parakeet' || !!credentials[id]?.trim())
}

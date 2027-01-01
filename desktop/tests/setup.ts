import { vi } from 'vitest'

// Chromium's network exists only inside Electron. Tests answer requests by replacing the global fetch;
// netFetch.test.ts looks at the real module.
vi.mock('../src/main/netFetch', () => ({
  netFetch: (url: string, init: RequestInit) => fetch(url, { ...init, redirect: 'error' })
}))

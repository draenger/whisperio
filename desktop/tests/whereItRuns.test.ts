// @vitest-environment jsdom
import { createElement, type ComponentProps } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ProvidersTab } from '../src/renderer/components/settings/ProvidersTab'

afterEach(cleanup)

it.each([
  ['http://127.0.0.1:8178', 'Offline, private'], ['http://localhost:8080/v1', 'Offline, private'],
  ['http://nas:9000/v1', 'Your own server'], ['https://stt.example.com/v1', 'Your own server'],
  ['', 'On this computer, or your own server']
])('"%s" is called "%s"', (openaiBaseUrl, words) => {
  // @ts-expect-error only what this page asks for
  window.api = { parakeet: { status: async () => ({ runtimeInstalled: false }) } }
  render(createElement(ProvidersTab, {
    credentials: { openai: 'sk-1' }, providerChain: ['openai'], openaiBaseUrl, vocabulary: '', removedDefaultVocabulary: [], transcriptionLanguage: 'auto', s: {}, theme: {}
  } as unknown as ComponentProps<typeof ProvidersTab>))
  expect(screen.getByText(words)).toBeTruthy()
  if (words !== 'Offline, private') expect(screen.queryByText('Offline, private')).toBeNull()
})

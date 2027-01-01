// @vitest-environment jsdom
import { createElement, type ComponentProps } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => { cleanup(); vi.resetModules() })

it.each([['Linux x86_64', false], ['Win32', true], ['MacIntel', true]])('on %s "Hold to talk" is offered: %s', async (platform, offered) => {
  Object.defineProperty(navigator, 'platform', { value: platform, configurable: true })
  const { HotkeysTab } = await import('../src/renderer/components/settings/HotkeysTab')
  const nothing = (): void => {}
  const props = {
    dictationHotkey: '', setDictationHotkey: nothing, dictateAndSendHotkey: '', setDictateAndSendHotkey: nothing, commandHotkey: '', setCommandHotkey: nothing,
    hotkeyMode: 'hold', setHotkeyMode: nothing, outputRecordingHotkey: '', setOutputRecordingHotkey: nothing, status: null, s: {}, theme: {}
  } as unknown as ComponentProps<typeof HotkeysTab>
  render(createElement(HotkeysTab, props))
  // Nothing chosen, and yet a hotkey works.
  expect(screen.getByText('Space')).toBeTruthy()
  expect(screen.queryByText('Hold to talk') !== null).toBe(offered)
  expect(screen.queryByText(/does not exist on Linux/) !== null).toBe(!offered)
})

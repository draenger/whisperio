// @vitest-environment jsdom
import { createElement, useState, type ReactElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SelfhostedSettings } from '../src/renderer/components/settings/SelfhostedSettings'
import { ThemeProvider } from '../src/renderer/ThemeContext'
import { serverOrigin } from '../src/shared/serverOrigin'

const now = { key: '', server: '' }
function Form({ url, savedKey }: { url: string; savedKey: string }): ReactElement {
  const [address, setAddress] = useState(url)
  const [key, setKey] = useState(savedKey)
  const [server, setServer] = useState(savedKey ? serverOrigin(url) : '')
  Object.assign(now, { key, server })
  return createElement(SelfhostedSettings, {
    openaiBaseUrl: address, setOpenaiBaseUrl: setAddress, whisperModel: '', setWhisperModel: () => {},
    sttApiKey: key, sttApiKeyServer: server,
    setSttApiKey: (k: string) => { setKey(k); setServer(k ? serverOrigin(address) : '') },
    s: {}, theme: {}
  } as never)
}
const show = (url: string, savedKey = ''): void => { render(createElement(ThemeProvider, null, createElement(Form, { url, savedKey }))) }
const keyField = (): HTMLInputElement => screen.getByLabelText<HTMLInputElement>('Server API Key (optional)')
const address = (value: string): void => { fireEvent.change(screen.getByLabelText('Server URL'), { target: { value } }) }

beforeEach(() => {
  const nothing = (): (() => void) => () => {}
  // @ts-expect-error only what this part of the settings asks for
  window.api = {
    settings: { load: vi.fn(async () => ({})), keyStorageAvailable: vi.fn(async () => true) },
    models: { available: async () => [], local: async () => [], onDownloadProgress: nothing },
    server: { status: async () => ({ status: 'stopped', model: null, port: 8178, platform: 'win32' }), onStatusChanged: nothing }
  }
})
afterEach(cleanup)

it('the key of one server is not taken to another, and is back with the old address', () => {
  show('http://nas.local:9000/v1', 'secret')
  expect(keyField().value).toBe('secret')
  address('http://nas.local:9000/other')
  expect(keyField().value).toBe('secret')
  address('http://nas.locl:9000/v1')
  expect(keyField().value).toBe('')
  expect(screen.getByText(/saved key is for http:\/\/nas\.local:9000 and is not sent here/)).toBeTruthy()
  address('http://nas.local:9000/v1')
  expect(keyField().value).toBe('secret')
})

it('a key entered for the new server belongs to that one', () => {
  show('http://nas.local:9000', 'secret')
  address('https://stt.example.com/v1')
  fireEvent.change(keyField(), { target: { value: 'other' } })
  expect(now).toEqual({ key: 'other', server: 'https://stt.example.com' })
  expect(screen.queryByText(/is not sent here/)).toBeNull()
})

it('asks for the address first', () => {
  show('nas')
  expect(keyField().disabled).toBe(true)
  expect(screen.getByText('Enter the address of the server first.')).toBeTruthy()
  address('http://nas')
  expect(keyField().disabled).toBe(false)
})

it.each([['Linux x86_64', false], ['MacIntel', false], ['Win32', true]])('on %s models to download are offered: %s', async (platform, offered) => {
  Object.defineProperty(navigator, 'platform', { value: platform, configurable: true })
  try {
    show('')
    expect(!!screen.queryByText('Whisperio Server')).toBe(offered)
    expect(!!screen.queryByText('Custom model URL')).toBe(offered)
    expect(!!screen.queryByLabelText('Server URL')).toBe(!offered)
  } finally {
    Reflect.deleteProperty(navigator, 'platform') // the one of jsdom is back
  }
})

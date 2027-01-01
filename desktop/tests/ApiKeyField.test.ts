// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElement, useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ApiKeyField } from '../src/renderer/components/settings/ApiKeyField'
import { savedKey } from '../src/shared/savedKey'

const SAVED = savedKey('groqApiKey', 'gsk-0123456789abcdWXYZ')
const checkKey = vi.fn()
const changes: string[] = []

function Form({ start }: { start: string }): ReturnType<typeof createElement> {
  const [value, setValue] = useState(start)
  return createElement(ApiKeyField, { provider: 'Groq', check: 'groq', value, placeholder: 'gsk_...', onChange: (v) => { changes.push(v); setValue(v) }, s: { label: {}, input: {}, hint: {} } })
}
const field = (): HTMLInputElement => screen.getByLabelText('Groq API Key') as HTMLInputElement

beforeEach(() => {
  changes.length = 0
  checkKey.mockReset().mockResolvedValue({ ok: true, message: 'Groq accepts this key.' })
  // @ts-expect-error only what this field asks for
  window.api = { settings: { checkKey, openKeyPage: vi.fn(), keyStorageAvailable: vi.fn(async () => true) } }
})
afterEach(cleanup)

it('shows that there is a key and how it ends, and can check it', async () => {
  render(createElement(Form, { start: SAVED }))
  expect([field().value, field().readOnly]).toEqual(['Saved key, ends in WXYZ', true])
  fireEvent.click(screen.getByText('Check key'))
  await screen.findByText('Groq accepts this key.')
  expect(checkKey).toHaveBeenCalledWith('groq', SAVED)
  expect(changes).toEqual([])
})

it('"Change key" opens the field, and only typing replaces the key', () => {
  render(createElement(Form, { start: SAVED }))
  fireEvent.click(screen.getByText('Change key'))
  expect([field().value, field().readOnly, field().type]).toEqual(['', false, 'password'])
  expect(document.activeElement).toBe(field())
  expect(screen.queryByText('Check key')).toBeNull()
  fireEvent.click(screen.getByText('Keep the saved key'))
  expect(field().value).toBe('Saved key, ends in WXYZ')
  expect(changes).toEqual([])
  fireEvent.click(screen.getByText('Change key'))
  fireEvent.change(field(), { target: { value: 'gsk-new' } })
  expect([field().value, changes]).toEqual(['gsk-new', ['gsk-new']])
  expect(screen.queryByText('Remove key')).toBeNull()
})

it('"Remove key" asks first', () => {
  render(createElement(Form, { start: SAVED }))
  fireEvent.click(screen.getByText('Remove key'))
  expect(changes).toEqual([])
  fireEvent.click(screen.getByText('Really remove?'))
  expect([field().value, field().readOnly, changes]).toEqual(['', false, ['']])
})

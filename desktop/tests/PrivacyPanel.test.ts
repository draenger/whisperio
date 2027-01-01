// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createElement, type CSSProperties } from 'react'
import { render, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { PrivacyPanel } from '../src/renderer/components/settings/PrivacyPanel'
import { darkTheme } from '../src/renderer/theme'

// Not runnable locally (jsdom missing); CI runs it. No JSX, same convention as UsagePanel.test.ts.

const FAKE_STYLES: Record<'card' | 'cardTitle' | 'hint', CSSProperties> = { card: {}, cardTitle: {}, hint: {} }

function mockApi(opts: { locked?: boolean; github?: boolean } = {}) {
  const setEncryption = vi.fn().mockResolvedValue({ ok: true })
  const disconnect = vi.fn().mockResolvedValue({})
  const resetLocked = vi.fn().mockResolvedValue(true)
  const deleteAll = vi.fn().mockResolvedValue(undefined)
  ;(window as unknown as { api: unknown }).api = {
    history: {
      getEncryption: vi.fn().mockResolvedValue({
        enabled: false,
        sealedOnDisk: !!opts.locked,
        locked: !!opts.locked,
        vault: { ok: true }
      }),
      getEncryptionStatus: vi.fn().mockResolvedValue({ state: opts.locked ? 'locked' : 'off', done: 0, total: 0 }),
      setEncryption,
      resetLocked
    },
    github: {
      status: vi.fn().mockResolvedValue({ connected: !!opts.github, repo: opts.github ? 'a/b' : '' }),
      disconnect
    },
    recordings: { deleteAll }
  }
  return { setEncryption, disconnect, resetLocked, deleteAll }
}

afterEach(() => cleanup())

describe('PrivacyPanel', () => {
  it('turning ON needs a confirm, then calls setEncryption(true)', async () => {
    const api = mockApi()
    render(createElement(PrivacyPanel, { s: FAKE_STYLES, theme: darkTheme }))
    const box = await screen.findByRole('checkbox', { hidden: true })
    fireEvent.click(box)
    expect(api.setEncryption).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByText('Encrypt'))
    await waitFor(() => expect(api.setEncryption).toHaveBeenCalledWith(true))
  })

  it('shows GitHub warning and disconnects sync when confirmed', async () => {
    const api = mockApi({ github: true })
    render(createElement(PrivacyPanel, { s: FAKE_STYLES, theme: darkTheme }))
    fireEvent.click(await screen.findByRole('checkbox', { hidden: true }))
    await screen.findByText(/GitHub sync is on/)
    fireEvent.click(screen.getByText('Encrypt'))
    await waitFor(() => expect(api.disconnect).toHaveBeenCalled())
  })

  it('locked history shows the message and Reset history after confirm', async () => {
    const api = mockApi({ locked: true })
    render(createElement(PrivacyPanel, { s: FAKE_STYLES, theme: darkTheme }))
    await screen.findByRole('alert')
    fireEvent.click(screen.getByText('Reset history'))
    const buttons = await screen.findAllByText('Reset history', { selector: 'button' })
    fireEvent.click(buttons[buttons.length - 1])
    await waitFor(() => expect(api.resetLocked).toHaveBeenCalled())
  })

  it('erase all confirms before deleting', async () => {
    const api = mockApi()
    render(createElement(PrivacyPanel, { s: FAKE_STYLES, theme: darkTheme }))
    fireEvent.click(await screen.findByText('Erase all history', { selector: 'button' }))
    expect(api.deleteAll).not.toHaveBeenCalled()
    expect((await screen.findByRole('dialog')).textContent).toContain('the whole notepad')
    fireEvent.click(await screen.findByText('Erase all'))
    await waitFor(() => expect(api.deleteAll).toHaveBeenCalledWith(true))
  })

  it('the confirm dialog starts on Cancel, keeps Tab inside and closes on Escape', async () => {
    const api = mockApi()
    render(createElement(PrivacyPanel, { s: FAKE_STYLES, theme: darkTheme }))
    const trigger = await screen.findByText('Erase all history', { selector: 'button' })
    trigger.focus()
    fireEvent.click(trigger)
    const cancel = await screen.findByText('Cancel')
    const confirm = screen.getByText('Erase all')
    expect(document.activeElement).toBe(cancel)
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(confirm)
    fireEvent.keyDown(confirm, { key: 'Tab' })
    expect(document.activeElement).toBe(cancel)
    fireEvent.keyDown(cancel, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(api.deleteAll).not.toHaveBeenCalled()
  })

  it('a plain erase that left files says it will retry, not that they are unreadable', async () => {
    const api = mockApi()
    api.deleteAll.mockResolvedValue({ undeleted: 2, plaintext: true })
    render(createElement(PrivacyPanel, { s: FAKE_STYLES, theme: darkTheme }))
    fireEvent.click(await screen.findByText('Erase all history', { selector: 'button' }))
    fireEvent.click(await screen.findByText('Erase all'))
    await screen.findByText("Couldn't delete 2 file(s). Will retry on next start.")
    expect(screen.queryByText(/unreadable without the key/)).toBeNull()
  })
})

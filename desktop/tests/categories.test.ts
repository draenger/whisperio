import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ settings: { customCategories: [] as { id: string; label: string }[] }, clear: vi.fn(async () => {}) }))
vi.mock('../src/main/settingsManager', () => ({ loadSettings: () => h.settings, saveSettings: (s: object) => Object.assign(h.settings, s) }))
vi.mock('../src/main/recordingStore', () => ({ clearCategory: h.clear }))
import { addCategory, customCategories, removeCategory } from '../src/main/categories'
import { allCategories, sanitizeCategories } from '../src/shared/categories'

beforeEach(() => { h.settings = { customCategories: [] }; h.clear.mockClear() })

describe('categories', () => {
  it('adds one once, whatever the case, and gives back a built-in one with that name', () => {
    const id = addCategory('  Shopping ')
    expect(customCategories()).toEqual([{ id, label: 'Shopping' }])
    expect(addCategory('SHOPPING')).toBe(id)
    expect(addCategory('work')).toBe('work')
    expect(customCategories()).toHaveLength(1)
  })

  it('refuses nothing, other types and too many; cuts a long name', () => {
    for (const bad of ['', '   ', null, 5]) expect(addCategory(bad)).toBeNull()
    addCategory('x'.repeat(50))
    expect(customCategories()[0].label).toHaveLength(30)
    for (let i = 1; i < 30; i++) addCategory(`c${i}`)
    expect(addCategory('one more')).toBeNull()
    expect(customCategories()).toHaveLength(30)
  })

  it('deletes only own ones, after their recordings have let go of it', async () => {
    const id = addCategory('Shopping')!
    await removeCategory('work')
    expect(h.clear).not.toHaveBeenCalled()
    h.clear.mockRejectedValueOnce(new Error('locked'))
    await expect(removeCategory(id)).rejects.toThrow('locked')
    expect(customCategories()).toHaveLength(1)
    await removeCategory(id)
    expect(h.clear).toHaveBeenLastCalledWith(id)
    expect(customCategories()).toEqual([])
  })

  it('reads a settings file that was edited by hand', () => {
    expect(sanitizeCategories('x')).toEqual([])
    expect(sanitizeCategories([null, { id: 'a' }, { id: 'a', label: ' A ' }, { id: 'b', label: 'a' }, { id: 'work', label: 'Mine' }])).toEqual([{ id: 'a', label: 'A' }])
    const ids = allCategories([{ id: 'a', label: 'A' }]).map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

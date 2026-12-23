// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { planClaimTransfers, type ClaimTransferInput, type ClaimTransferResult } from '../lib/claimTransfers'
import { createEmptyData, exportTrackerData } from '../lib/storage'
import type { RaxTrackerData } from '../types/rax'
import ClaimTransfersPage from './ClaimTransfersPage'

let data: RaxTrackerData
vi.mock('../context/RaxDataContext', () => ({ useRaxData: () => ({ data, storageReady: true }) }))

let container: HTMLDivElement
let root: Root
const requests: ClaimTransferInput[] = []

class TestWorker {
  onmessage?: (event: { data: ClaimTransferResult }) => void
  terminated = false
  postMessage(input: ClaimTransferInput) {
    requests.push(input)
    queueMicrotask(() => {
      if (!this.terminated) this.onmessage?.({ data: planClaimTransfers(input) })
    })
  }
  terminate() { this.terminated = true }
}

function button(label: string) {
  return [...container.querySelectorAll('button')].find(element => element.textContent === label)!
}

function choose(name: string, label: string) {
  const select = container.querySelector<HTMLSelectElement>(`select[aria-label^="Plan choice for ${name} ("]`)!
  select.value = [...select.options].find(option => option.textContent === label)!.value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('Worker', TestWorker)
  requests.length = 0
  data = createEmptyData()
  data.settings.proBonusEnabled = false
  data.cards = ['Alpha', 'Beta', 'Gamma', 'Delta'].map(name => ({ id: name, name, sport: 'NBA', season: '2025-26', notes: '', createdAt: '' }))
  data.performances = data.cards.map((card, index) => ({ id: card.id, cardId: card.id, claimDay: '2026-01-01', raxEarned: 100 - index * 10, note: '', createdAt: '' }))
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(<MemoryRouter><ClaimTransfersPage /></MemoryRouter>))
  await act(async () => {
    const name = container.querySelector<HTMLInputElement>('input[placeholder="e.g. Alt 1"]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Second roster')
    name.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('Add alt').click())
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('previews manual moves and runs auto with per-pass choices and optional alt Pro', async () => {
  const pro = container.querySelector<HTMLInputElement>('input[aria-label="Pro bonus for Second roster"]')!
  expect(pro.checked).toBe(false)
  await act(async () => choose('Beta', 'Move to Second roster'))
  await act(async () => choose('Gamma', 'Keep on main'))
  await act(async () => button('Preview manual moves').click())
  expect(requests[0]?.automatic).toBe(false)
  expect(container.querySelector('.claim-transfer-moves')?.textContent).toContain('Beta')
  expect(container.querySelector('.claim-transfer-moves')?.textContent).not.toContain('Delta')

  await act(async () => pro.click())
  expect(container.querySelector('.claim-transfer-moves')).toBeNull()
  await act(async () => button('Find moves automatically').click())
  expect(requests[1]?.automatic).toBe(true)
  expect(requests[1]?.alts[0]?.collection.settings.proBonusEnabled).toBe(true)
  const moves = container.querySelector('.claim-transfer-moves')?.textContent
  expect(moves).toContain('Beta')
  expect(moves).toContain('Delta')
  expect(moves).not.toContain('Gamma')
})

it('loads an alt backup without copying its Pro setting or mutating the main collection', async () => {
  const backup = createEmptyData()
  backup.settings.savedUsername = 'alt-user'
  backup.cards = [{ ...data.cards[0]!, id: 'Existing', name: 'Existing' }]
  backup.performances = [{ ...data.performances[0]!, id: 'Existing', cardId: 'Existing' }]
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(input, 'files', { value: [{ text: async () => exportTrackerData(backup) }] })
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
  await act(async () => button('Find moves automatically').click())
  expect(requests[0]?.alts[0]?.collection).toMatchObject({ cards: [{ id: 'Existing' }], settings: { proBonusEnabled: false } })
  expect(requests[0]?.main.cards).toHaveLength(4)
  expect(data.cards).toHaveLength(4)
})

it('uses saved Packs accounts once as soon as they load and can exclude and restore them', async () => {
  data = {
    ...data,
    settings: { ...data.settings, savedUsername: 'my-main' },
    packAccountTemplates: [
      { id: 'main', name: 'Primary', username: '@My-Main', opensPacks: true },
      { id: 'shared', name: 'Shared alt', username: '@shared', opensPacks: false },
      { id: 'blank', name: 'Account 3', username: '', opensPacks: true },
    ],
    packTrackers: [{ id: 'pack', plannedPassId: 'planned', createdAt: '', updatedAt: '', accounts: [
      { id: 'shared-copy', name: 'Shared copy', username: 'SHARED', rating: 10, opensPacks: true },
      { id: 'player-alt', name: 'Player alt', username: 'player-alt', rating: 50, opensPacks: true },
      { id: 'manual-alt', name: 'Named alt', rating: 0, opensPacks: true },
    ] }],
  }
  await act(async () => root.render(<MemoryRouter><ClaimTransfersPage /></MemoryRouter>))
  expect(container.querySelectorAll('.claim-transfer-account')).toHaveLength(5)
  expect(container.textContent).not.toMatch(/Primary|Shared copy|Account 3/)
  await act(async () => choose('Beta', 'Move to Shared alt'))
  await act(async () => button('Preview manual moves').click())
  expect(requests[0]?.alts.map(alt => alt.name)).toEqual(['Shared alt', 'Player alt', 'Named alt', 'Second roster'])
  expect(requests[0]?.alts.every(alt => alt.collection.cards.length === 0 && !alt.collection.settings.proBonusEnabled)).toBe(true)

  const remove = container.querySelector<HTMLButtonElement>('[aria-label="Remove Shared alt"]')!
  await act(async () => remove.click())
  expect(button('Preview manual moves').disabled).toBe(true)
  await act(async () => button('Find moves automatically').click())
  expect(requests[1]?.alts.map(alt => alt.name)).not.toContain('Shared alt')
  await act(async () => button('Restore Packs alts (1)').click())
  expect(button('Preview manual moves').disabled).toBe(true)
  expect(container.querySelector('[aria-label="Pro bonus for Shared alt"]')).not.toBeNull()
  expect(data.packAccountTemplates).toHaveLength(3)
})

it('keeps high-rarity and personally protected passes on main unless the user overrides them', async () => {
  const labels = ['Iconic 2', 'Legendary 4', 'Mystic 3', 'Epic 1']
  data = { ...data, cards: data.cards.map((card, index) => ({ ...card, rarityLabel: labels[index] })) }
  await act(async () => root.render(<MemoryRouter><ClaimTransfersPage /></MemoryRouter>))
  await act(async () => choose('Beta', 'Keep on main'))
  await act(async () => button('Find moves automatically').click())
  expect(Object.fromEntries(requests[0]!.destinations)).toEqual({ Alpha: 'main', Beta: 'main', Gamma: 'main' })
  expect(container.querySelector('.claim-transfer-moves')?.textContent).toMatch(/Delta/)
  expect(container.querySelector('.claim-transfer-moves')?.textContent).not.toMatch(/Alpha|Beta|Gamma/)
  expect(container.textContent).toContain('2 protected by rarity')

  await act(async () => choose('Gamma', 'Allow in auto'))
  await act(async () => button('Find moves automatically').click())
  expect(Object.fromEntries(requests[1]!.destinations)).toEqual({ Alpha: 'main', Beta: 'main' })
  expect(container.querySelector('.claim-transfer-moves')?.textContent).toContain('Gamma')

  const protection = [...container.querySelectorAll('label')].find(label => label.textContent?.startsWith('Protect by rarity in auto'))!.querySelector('select')!
  await act(async () => {
    protection.value = 'off'
    protection.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => button('Find moves automatically').click())
  expect(Object.fromEntries(requests[2]!.destinations)).toEqual({ Beta: 'main' })

  await act(async () => {
    protection.value = 'Mystic'
    protection.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => choose('Alpha', 'Move to Second roster'))
  await act(async () => button('Preview manual moves').click())
  expect(container.querySelector('.claim-transfer-moves')?.textContent).toContain('Alpha')
})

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
    const name = container.querySelector<HTMLInputElement>('input[list]')!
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

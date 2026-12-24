// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setClaimMainPasses } from '../lib/claimMainPasses'
import { planClaimTransfers, type ClaimTransferInput, type ClaimTransferResult } from '../lib/claimTransfers'
import { createEmptyData, exportTrackerData, importTrackerData } from '../lib/storage'
import type { RaxTrackerData } from '../types/rax'
import ClaimTransfersPage from './ClaimTransfersPage'

let data: RaxTrackerData
vi.mock('../context/RaxDataContext', () => ({ useRaxData: () => ({
  data, storageReady: true,
  setClaimMainPasses: (ids: string[], keep: boolean) => { data = setClaimMainPasses(data, ids, keep) },
}) }))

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

function chooseAction(label: string) {
  const select = [...container.querySelectorAll('label')].find(element => element.textContent?.startsWith('Pass action'))!.querySelector('select')!
  select.value = [...select.options].find(option => option.textContent === label)!.value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

function choice(label: string) {
  return container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
}

function enterBudget(value: string) {
  const input = container.querySelector<HTMLInputElement>('input[type="number"]')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function sportChoice(group: string, label: string) {
  const checklist = [...container.querySelectorAll('fieldset')].find(element => element.querySelector('legend')?.textContent === group)!
  return [...checklist.querySelectorAll('label')].find(element => element.textContent?.trim() === label)!.querySelector('input')!
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('Worker', TestWorker)
  requests.length = 0
  data = createEmptyData()
  data.settings.proBonusEnabled = false
  data.cards = ['Alpha', 'Beta', 'Gamma', 'Delta'].map(name => ({
    id: name, name, sport: 'NBA', season: '2025-26', rarityLabel: 'Iconic 2', notes: '', createdAt: '',
  }))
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
  await act(async () => chooseAction('Move to Second roster'))
  await act(async () => choice('Move Beta to Second roster').click())
  await act(async () => chooseAction('Keep on main'))
  await act(async () => choice('Keep Gamma on main').click())
  await act(async () => button('Preview manual moves').click())
  expect(requests[0]?.automatic).toBe(false)
  expect(container.querySelector('.claim-transfer-moves')?.textContent).toContain('Beta')
  expect(container.querySelector('.claim-transfer-moves')?.textContent).not.toContain('Delta')
  expect(container.textContent).toContain('Your manual moves reduce Main’s projected claims by 10 RAX.')

  await act(async () => pro.click())
  expect(container.querySelector('.claim-transfer-moves')).toBeNull()
  await act(async () => button('Find moves automatically').click())
  expect(requests[1]?.automatic).toBe(true)
  expect(requests[1]?.alts[0]?.collection.settings.proBonusEnabled).toBe(true)
  expect(container.textContent).toContain('Your manual picks exceed the Main RAX loss budget.')
  expect(container.querySelector('.claim-transfer-moves')?.textContent).not.toContain('Delta')

  await act(async () => enterBudget('10'))
  await act(async () => button('Find moves automatically').click())
  const moves = container.querySelector('.claim-transfer-moves')?.textContent
  expect(moves).toContain('Beta')
  expect(moves).toContain('Delta')
  expect(moves).not.toContain('Gamma')
})

it('shows how much extra net the additional Main loss buys compared with a smaller limit', async () => {
  data.cards.push(...['Anchor', 'Upgrade', 'Reserve'].map(name => ({
    ...data.cards[0]!, name, id: name, sport: 'NHL' as const,
  })))
  data.performances.push(...[200, 110, 100].map((raxEarned, index) => ({
    ...data.performances[0]!, id: `extra-${index}`, cardId: data.cards[index + 4]!.id, raxEarned,
  })))
  data = { ...data, cards: [...data.cards], performances: [...data.performances] }
  await act(async () => root.render(<MemoryRouter><ClaimTransfersPage /></MemoryRouter>))
  await act(async () => choice('Keep Reserve on main').click())
  await act(async () => enterBudget('10'))
  await act(async () => button('Find moves automatically').click())
  expect(container.textContent).toContain('At a 5 RAX limit, net gain is +150 RAX.')
  expect(container.textContent).toContain('10 more RAX from Main adds +100 RAX net.')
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
  await act(async () => chooseAction('Move to Shared alt'))
  await act(async () => choice('Move Beta to Shared alt').click())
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

it('limits moves and the picker to Iconic players while team and lower-rarity passes still count', async () => {
  const labels = ['Iconic 2', 'Legendary 4', 'Iconic 3', 'Iconic 1']
  data = { ...data, cards: data.cards.map((card, index) => ({
    ...card, rarityLabel: labels[index], passKind: index === 3 ? 'team' : 'player',
  })) }
  await act(async () => root.render(<MemoryRouter><ClaimTransfersPage /></MemoryRouter>))
  expect(container.querySelectorAll('.claim-transfer-choices input')).toHaveLength(2)
  expect(choice('Keep Beta on main')).toBeNull()
  expect(choice('Keep Delta on main')).toBeNull()
  await act(async () => choice('Keep Alpha on main').click())
  await act(async () => button('Find moves automatically').click())
  expect(Object.fromEntries(requests[0]!.destinations)).toEqual({ Alpha: 'main' })
  expect(requests[0]?.main.cards).toHaveLength(4)
  expect(container.querySelector('.claim-transfer-moves')?.textContent).toContain('Gamma')
  expect(container.querySelector('.claim-transfer-moves')?.textContent).not.toMatch(/Alpha|Beta|Delta/)
  expect(container.querySelector('.claim-transfer-summary')?.textContent).toContain('Combined before190 RAX')
})

it('ships with zero Main RAX loss and uses all checked sports for auto', async () => {
  data = { ...data, cards: [
    ...data.cards,
    { ...data.cards[0]!, id: 'hockey', name: 'Hockey Player', sport: 'NHL' },
    { ...data.cards[0]!, id: 'football', name: 'Football Player', sport: 'NFL' },
  ] }
  await act(async () => root.render(<MemoryRouter><ClaimTransfersPage /></MemoryRouter>))
  const budget = container.querySelector<HTMLInputElement>('input[type="number"]')!
  expect(budget.value).toBe('0')
  expect(sportChoice('Sports for auto', 'All sports').checked).toBe(true)
  await act(async () => enterBudget('-1'))
  expect(button('Find moves automatically').disabled).toBe(true)
  await act(async () => {
    enterBudget('15')
    sportChoice('Sports for auto', 'NFL').click()
  })
  expect(sportChoice('Sports for auto', 'All sports').indeterminate).toBe(true)
  expect(sportChoice('Sports in list', 'NFL').checked).toBe(true)
  await act(async () => button('Find moves automatically').click())
  expect(requests[0]).toMatchObject({ mainLossBudget: 15, autoSports: ['NBA', 'NHL'] })
  expect(container.querySelector('.claim-transfer-moves')?.textContent).toContain('2 moves from main')
})

it('groups automatic moves by destination and shows the Main overlap before and after', async () => {
  const extras = [60, 50, 40].map(raxEarned => ({
    ...data.cards[0]!, id: `extra-${raxEarned}`, name: `Extra ${raxEarned}`,
  }))
  data = { ...data, cards: [...data.cards, ...extras],
    performances: [...data.performances, ...extras.map((card, index) => ({
      ...data.performances[0]!, id: card.id, cardId: card.id, raxEarned: 60 - index * 10,
    }))],
    packAccountTemplates: [{ id: 'first', name: 'First roster', username: 'first-alt', opensPacks: true }],
  }
  await act(async () => root.render(<MemoryRouter><ClaimTransfersPage /></MemoryRouter>))
  await act(async () => button('Find moves automatically').click())
  const first = container.querySelector('[aria-label="Automatic moves to First roster"]')!
  const second = container.querySelector('[aria-label="Automatic moves to Second roster"]')!
  expect(first.textContent).toMatch(/Delta.*Gamma/)
  expect(first.textContent).not.toContain('Extra')
  expect(second.textContent).toMatch(/Extra 50.*Extra 60/)
  expect(second.textContent).not.toContain('Gamma')
  expect(container.querySelector('table[aria-label="Main RAX by sport before and after"]')?.textContent).toContain('300 → 40')
})

it('applies the selected action to matches across pages while preserving filtered-out choices', async () => {
  data = { ...data, cards: [
    ...Array.from({ length: 33 }, (_, index) => ({
      ...data.cards[0]!, id: `reserve-${index}`, name: `Reserve ${index.toString().padStart(2, '0')}`,
    })),
    { ...data.cards[0]!, id: 'hidden', name: 'Hidden' },
    { ...data.cards[0]!, id: 'legendary', name: 'Reserve Legendary', rarityLabel: 'Legendary 5' },
  ] }
  await act(async () => root.render(<MemoryRouter><ClaimTransfersPage /></MemoryRouter>))
  await act(async () => choice('Keep Hidden on main').click())
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'reserve')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(container.querySelectorAll('.claim-transfer-choices input')).toHaveLength(30)
  await act(async () => button('Keep all matches').click())
  expect(Object.keys(data.claimMainPasses ?? {})).toHaveLength(34)
  expect(data.claimMainPasses).not.toHaveProperty('card:legendary')
  await act(async () => button('Next').click())
  expect(choice('Keep Reserve 32 on main').checked).toBe(true)

  await act(async () => chooseAction('Move to Second roster'))
  await act(async () => button('Assign all matches').click())
  await act(async () => button('Preview manual moves').click())
  expect(requests[0]?.destinations.get('reserve-32')).toBe(requests[0]?.alts[0]?.id)
  expect(requests[0]?.destinations.get('hidden')).toBe('main')
  expect(requests[0]?.destinations.has('legendary')).toBe(false)
  await act(async () => button('Clear matching assignments').click())
  expect(button('Preview manual moves').disabled).toBe(true)
  await act(async () => chooseAction('Keep on main'))
  await act(async () => button('Clear matching keeps').click())
  expect(data.claimMainPasses).toEqual({ 'card:hidden': true })
})

it('restores saved keeps from a backup after returning to the planner and lets the user remove them', async () => {
  const pass = data.cards.find(card => card.id === 'Gamma')!
  pass.externalKey = '318|2026|NBA'
  await act(async () => root.render(<MemoryRouter><ClaimTransfersPage /></MemoryRouter>))
  await act(async () => choice('Keep Gamma on main').click())
  expect(data.claimMainPasses).toEqual({ 'pass:318|2026|NBA': true })

  await act(async () => chooseAction('Allow saved keeps in auto for this plan'))
  await act(async () => choice('Allow Gamma in auto for this plan').click())
  await act(async () => button('Find moves automatically').click())
  expect(requests[0]?.destinations.has('Gamma')).toBe(false)
  expect(data.claimMainPasses).toEqual({ 'pass:318|2026|NBA': true })

  data = importTrackerData(exportTrackerData(data))
  data.cards.find(card => card.id === 'Gamma')!.id = 'reimported-gamma'
  await act(async () => root.render(<MemoryRouter><ClaimTransfersPage key="return" /></MemoryRouter>))
  expect(choice('Keep Gamma on main').checked).toBe(true)
  await act(async () => choice('Keep Gamma on main').click())
  expect(data.claimMainPasses).toEqual({})
  expect(choice('Keep Gamma on main').checked).toBe(false)
})

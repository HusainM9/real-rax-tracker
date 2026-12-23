import { expect, it } from 'vitest'
import type { Sport } from '../types/rax'
import { computeClaimDayResults } from './claimOptimizer'
import { MAIN_CLAIM_ACCOUNT, planClaimTransfers, type ClaimTransferCollection, type ClaimTransferInput } from './claimTransfers'

type FixturePass = { name: string; sport?: Sport; amounts: number[]; dates?: string[] }

function collection(passes: FixturePass[], proBonusEnabled = false): ClaimTransferCollection {
  return {
    settings: { savedUsername: '', proBonusEnabled },
    cards: passes.map(({ name, sport = 'NBA' }) => ({
      id: name, name, sport, season: '2025-26', notes: '', createdAt: '',
    })),
    performances: passes.flatMap(({ name, amounts, dates }) => amounts.map((raxEarned, index) => ({
      id: `${name}-${index}`, cardId: name, claimDay: dates?.[index] ?? `2025-01-0${index + 1}`,
      raxEarned, note: '', createdAt: '',
    }))),
  }
}

const rax = (data: ClaimTransferCollection) => computeClaimDayResults(data).reduce((total, day) => total + day.totalClaimableRax, 0)

it('spreads overlaps across alts, respects exclusions and leaves zero-gain passes on main', () => {
  const main = collection([
    ...[100, 90, 80, 70, 60, 50].map((amount, index) => ({ name: `Pass ${index}`, amounts: [amount] })),
    { name: 'Solo', sport: 'NHL', amounts: [20] },
  ])
  const result = planClaimTransfers({ main, alts: [
    { id: 'first', name: 'First', collection: collection([]) },
    { id: 'second', name: 'Second', collection: collection([]) },
  ], destinations: new Map([['Pass 5', MAIN_CLAIM_ACCOUNT]]), automatic: true })
  expect(result.moves).toEqual([
    { cardId: 'Pass 2', destination: 'first', fixed: false },
    { cardId: 'Pass 3', destination: 'first', fixed: false },
    { cardId: 'Pass 0', destination: 'second', fixed: false },
    { cardId: 'Pass 4', destination: 'second', fixed: false },
  ])
  expect(result.accounts.map(({ before, after }) => [before, after])).toEqual([[210, 160], [0, 150], [0, 160]])
  expect(main.cards).toHaveLength(7)
})

it('uses the destination Pro toggle independently and finds gains against existing alt passes', () => {
  const main = collection([100, 90, 80].map((amount, index) => ({ name: `Pass ${index}`, amounts: [amount] })))
  const alt = collection([{ name: 'Alt card 1', amounts: [110] }, { name: 'Alt card 2', amounts: [105] }])
  const input: ClaimTransferInput = { main, alts: [{ id: 'alt', name: 'Alt', collection: alt }], destinations: new Map(), automatic: true }
  expect(planClaimTransfers(input).moves).toEqual([])
  alt.settings.proBonusEnabled = true
  expect(planClaimTransfers(input).moves).toEqual([{ cardId: 'Pass 2', destination: 'alt', fixed: false }])
  expect(planClaimTransfers(input).accounts[1]).toMatchObject({ before: 215, after: 295 })
})

it('keeps manual choices in auto mode and reports passes already held by their destination', () => {
  const input: ClaimTransferInput = {
    main: collection([{ name: 'Duplicate', amounts: [20] }, { name: 'Fixed', amounts: [50] }]),
    alts: [
      { id: 'alt1', name: 'Alt 1', collection: collection([{ name: 'duplicate', amounts: [5] }]) },
      { id: 'alt2', name: 'Alt 2', collection: collection([]) },
    ],
    destinations: new Map([['Duplicate', 'alt1'], ['Fixed', 'alt2']]), automatic: true,
  }
  expect(planClaimTransfers(input)).toMatchObject({
    moves: [{ cardId: 'Fixed', destination: 'alt2', fixed: true }],
    conflicts: [{ cardId: 'Duplicate', destination: 'alt1' }],
  })
})

it('scores manual projections exactly like the claim engine across days, sports, tied RAX and UFC fights', () => {
  const dates = ['2024-01-03', '2025-01-03', '2025-01-05']
  const main = collection([
    ...[100, 90, 80, 80, 70].map((amount, index) => ({ name: `NBA ${index}`, amounts: [amount, amount + 20, index * 10], dates })),
    ...[50, 40, 35, 25].map((amount, index) => ({ name: `UFC ${index}`, sport: 'UFC' as const, amounts: [amount, amount + 5, index * 15], dates })),
  ], true)
  const alt = collection([{ name: 'Existing', amounts: [95, 110, 5], dates }, { name: 'Existing UFC', sport: 'UFC', amounts: [62, 45, 40], dates }], true)
  for (const automatic of [false, true]) {
    const result = planClaimTransfers({ main, alts: [{ id: 'alt', name: 'Alt', collection: alt }],
      destinations: new Map([['NBA 2', 'alt'], ['UFC 0', 'alt'], ['UFC 3', MAIN_CLAIM_ACCOUNT]]), automatic })
    const movedIds = new Set(result.moves.map(move => move.cardId))
    expect(movedIds.has('NBA 2')).toBe(true)
    expect(movedIds.has('UFC 0')).toBe(true)
    expect(movedIds.has('UFC 3')).toBe(false)
    if (!automatic) expect(result.moves).toHaveLength(2)
    expect(result.accounts.map(({ before, after }) => [before, after])).toEqual([
      [rax(main), rax({ ...main, cards: main.cards.filter(card => !movedIds.has(card.id)), performances: main.performances.filter(row => !movedIds.has(row.cardId)) })],
      [rax(alt), rax({ ...alt, cards: [...alt.cards, ...main.cards.filter(card => movedIds.has(card.id))], performances: [...alt.performances, ...main.performances.filter(row => movedIds.has(row.cardId))] })],
    ])
  }
})

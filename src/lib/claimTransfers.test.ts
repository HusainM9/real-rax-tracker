import { expect, it } from 'vitest'
import type { PlayerCard, Sport } from '../types/rax'
import { computeClaimDayResults } from './claimOptimizer'
import { MAIN_CLAIM_ACCOUNT, planClaimTransfers, type ClaimTransferCollection, type ClaimTransferInput } from './claimTransfers'

type FixturePass = { name: string; sport?: Sport; passKind?: PlayerCard['passKind']; amounts: number[]; dates?: string[] }

function collection(passes: FixturePass[], proBonusEnabled = false): ClaimTransferCollection {
  return {
    settings: { savedUsername: '', proBonusEnabled },
    cards: passes.map(({ name, sport = 'NBA', passKind }) => ({
      id: name, name, sport, passKind, rarityLabel: 'Iconic 1', season: '2025-26', notes: '', createdAt: '',
    })),
    performances: passes.flatMap(({ name, amounts, dates }) => amounts.map((raxEarned, index) => ({
      id: `${name}-${index}`, cardId: name, claimDay: dates?.[index] ?? `2025-01-0${index + 1}`,
      raxEarned, note: '', createdAt: '',
    }))),
  }
}

const rax = (data: ClaimTransferCollection) => computeClaimDayResults(data).reduce((total, day) => total + day.totalClaimableRax, 0)

it('spreads surplus claims across alts without giving up Main claims or touching excluded passes', () => {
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
    { cardId: 'Pass 4', destination: 'second', fixed: false },
  ])
  expect(result.accounts.map(({ before, after }) => [before, after])).toEqual([[210, 210], [0, 150], [0, 60]])
  expect(main.cards).toHaveLength(7)
})

it('protects Main Pro while taking every beneficial surplus move, and can focus on one sport', () => {
  const main = collection([
    ...[120, 110, 105, 90, 80].map(amount => ({ name: `NBA ${amount}`, amounts: [amount] })),
    ...[100, 97, 92, 85, 75].map(amount => ({ name: `NHL ${amount}`, sport: 'NHL' as const, amounts: [amount] })),
  ], true)
  const input: ClaimTransferInput = {
    main, alts: [{ id: 'alt', name: 'Alt', collection: collection([]) }], destinations: new Map(), automatic: true,
  }
  const result = planClaimTransfers(input)
  expect(result.moves.map(move => move.cardId)).toEqual(['NBA 80', 'NBA 90', 'NHL 85', 'NHL 92'])
  expect(result.accounts[0]).toMatchObject({ before: 532, after: 532 })
  expect(result.mainSports).toContainEqual({
    sport: 'NBA', before: { guaranteed: 230, pro: 105, overlap: 170 }, after: { guaranteed: 230, pro: 105, overlap: 0 },
  })

  const focused = planClaimTransfers({ ...input, autoSports: ['NBA'] })
  expect(focused.moves.map(move => move.cardId)).toEqual(['NBA 80', 'NBA 90'])
  expect(focused.accounts[0]?.after).toBe(532)
})

it('excludes team passes from manual and auto moves while keeping team RAX and UFC fighters in the model', () => {
  const main = collection([
    { name: 'LAL Lakers', amounts: [100] }, { name: 'Lead Guard', amounts: [90] },
    { name: 'Seattle', passKind: 'team', amounts: [80] }, { name: 'Reserve Guard', amounts: [70] },
    { name: 'Fighter One', sport: 'UFC', passKind: 'team', amounts: [100] },
    { name: 'Fighter Two', sport: 'UFC', passKind: 'team', amounts: [90] },
    { name: 'Fighter Three', sport: 'UFC', passKind: 'team', amounts: [80] },
  ])
  const alt = collection([{ name: 'BOS Celtics', passKind: 'team', amounts: [110] }])
  const input: ClaimTransferInput = { main, alts: [{ id: 'alt', name: 'Alt', collection: alt }],
    destinations: new Map([['LAL Lakers', 'alt'], ['Seattle', 'alt']]), automatic: true }
  expect(planClaimTransfers({ ...input, automatic: false }).moves).toEqual([])
  const plan = planClaimTransfers(input)
  expect(plan.moves.map(move => move.cardId)).toEqual(['Fighter Three', 'Reserve Guard'])
  expect(plan.accounts.map(account => [account.before, account.after])).toEqual([[380, 380], [110, 260]])
  expect(plan.mainSports).toContainEqual({
    sport: 'NBA', before: { guaranteed: 190, pro: 0, overlap: 150 }, after: { guaranteed: 190, pro: 0, overlap: 80 },
  })
})

it('keeps a pass that would cost Main on one day even when it has excess on another', () => {
  const main = collection([
    { name: 'Leader', amounts: [100, 100] }, { name: 'Brings claims', amounts: [90, 60] },
    { name: 'Mixed', amounts: [80, 96] }, { name: 'Surplus', amounts: [70, 25] },
  ])
  const result = planClaimTransfers({ main, alts: [{ id: 'alt', name: 'Alt', collection: collection([]) }],
    destinations: new Map(), automatic: true })
  expect(result.moves.map(move => move.cardId)).toEqual(['Surplus'])
  expect(result.accounts[0]).toMatchObject({ before: 386, after: 386 })
})

it('counts manual losses in the budget and preserves manual-only previews', () => {
  const main = collection([100, 90, 80, 70].map(amount => ({ name: `Pass ${amount}`, amounts: [amount] })))
  const input: ClaimTransferInput = {
    main, alts: [{ id: 'alt', name: 'Alt', collection: collection([]) }],
    destinations: new Map([['Pass 100', 'alt']]), automatic: true,
  }
  const overBudget = planClaimTransfers(input)
  expect(overBudget.moves.map(move => move.cardId)).toEqual(['Pass 100'])
  expect(overBudget.manualMainLoss).toBe(20)
  expect(planClaimTransfers({ ...input, automatic: false }).moves).toEqual(overBudget.moves)
  const result = planClaimTransfers({ ...input, mainLossBudget: 20 })
  expect(result.moves.map(move => [move.cardId, move.fixed])).toEqual([['Pass 100', true], ['Pass 70', false]])
  expect(result.accounts[0]).toMatchObject({ before: 190, after: 170 })
})

it('can shed more than five passes with zero Main loss', () => {
  const main = collection((['NBA', 'NHL'] as const).flatMap(sport =>
    [140, 130, 120, 110, 100, 90, 80, 70].map(amount => ({ name: `${sport} ${amount}`, sport, amounts: [amount] })),
  ))
  const alts = ['First', 'Second', 'Third'].map(name => ({ id: name, name, collection: collection([]) }))
  const result = planClaimTransfers({ main, alts, destinations: new Map(), automatic: true })
  expect(result.moves).toHaveLength(12)
  expect(result.accounts[0]).toMatchObject({ before: 540, after: 540 })
})

it('spends the chosen Main RAX budget across sports and prefers smaller losses for equal net gains', () => {
  const main = collection([
    ...[100, 90, 80].map(amount => ({ name: `NBA ${amount}`, amounts: [amount] })),
    ...[120, 110, 100].map(amount => ({ name: `NHL ${amount}`, sport: 'NHL' as const, amounts: [amount] })),
  ])
  const alt = collection([{ name: 'NBA 80', amounts: [80] }, { name: 'NHL 100', sport: 'NHL', amounts: [100] }])
  const input: ClaimTransferInput = {
    main, alts: [{ id: 'alt', name: 'Alt', collection: alt }], destinations: new Map(), automatic: true,
  }
  expect(planClaimTransfers({ ...input, mainLossBudget: 9 }).moves).toEqual([])
  const result = planClaimTransfers({ ...input, mainLossBudget: 15 })
  expect(result.moves.map(move => move.cardId)).toEqual(['NHL 110'])
  expect(result.accounts[0]).toMatchObject({ before: 420, after: 410 })
  const larger = planClaimTransfers({ ...input, mainLossBudget: 20 })
  expect(larger.moves.map(move => move.cardId)).toEqual(['NBA 90', 'NHL 110'])
  expect(larger.accounts[0]?.after).toBe(400)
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

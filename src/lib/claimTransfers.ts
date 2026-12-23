import { catalogPassIdentityKey, parseSeasonYearFromExternalKey } from '../../lib/catalogPassIdentity'
import type { PlayerCard, RaxTrackerData, Sport } from '../types/rax'
import { computeClaimDayResults, GUARANTEED_CLAIMS_PER_SPORT } from './claimOptimizer'
import { isTeamPass } from './passKind'

export const MAIN_CLAIM_ACCOUNT = 'main'
export const CLAIM_AUTO_MOVE_LIMITS = [1, 2, 3, 5] as const
export const DEFAULT_CLAIM_AUTO_MOVE_LIMIT = 3
export type ClaimAutoMoveLimit = (typeof CLAIM_AUTO_MOVE_LIMITS)[number]
export type ClaimTransferCollection = Pick<RaxTrackerData, 'cards' | 'performances' | 'settings'>
export type ClaimTransferAlt = { id: string; name: string; collection: ClaimTransferCollection }
export type ClaimTransferInput = {
  main: ClaimTransferCollection
  alts: ClaimTransferAlt[]
  /** Missing = available to auto, main = keep, alt id = fixed move. */
  destinations: ReadonlyMap<string, string>
  automatic: boolean
  autoMoveLimit?: ClaimAutoMoveLimit
  autoSport?: Sport
}

export type ClaimTransferResult = {
  accounts: { id: string; name: string; before: number; after: number }[]
  moves: { cardId: string; destination: string; fixed: boolean }[]
  conflicts: { cardId: string; destination: string }[]
}

type Earnings = { day: string; amount: number }[]
type ClaimDay = { sports: Map<Sport, number[]>; proSport?: Sport; pro: number; nextPro: number }
type Account = {
  id: string
  name: string
  proEnabled: boolean
  days: Map<string, ClaimDay>
  held: Set<string>
  before: number
}
type Pass = {
  card: PlayerCard
  keys: string[]
  earnings: Earnings
  overlap: number
  account: Account
}

const BONUS_INDEX = GUARANTEED_CLAIMS_PER_SPORT
const IMPROVEMENT_EPSILON = 1e-8

function passKeys(card: PlayerCard): string[] {
  const identity = catalogPassIdentityKey({
    name: card.name, sport: card.sport, seasonLabel: card.season,
    seasonYear: parseSeasonYearFromExternalKey(card.externalKey) ?? 0,
    passKind: isTeamPass(card) ? 'team' : 'player',
  })
  return card.externalKey?.trim() ? [identity, `external|${card.externalKey.trim()}`] : [identity]
}

function refreshBonus(day: ClaimDay, enabled: boolean) {
  if (!enabled) return
  day.pro = 0
  day.nextPro = 0
  day.proSport = undefined
  for (const [sport, amounts] of day.sports) {
    const bonus = amounts[BONUS_INDEX] ?? 0
    if (bonus > day.pro) {
      day.nextPro = day.pro
      day.pro = bonus
      day.proSport = sport
    } else if (bonus > day.nextPro) {
      day.nextPro = bonus
    }
  }
}

function prepareAccount(
  id: string, name: string, collection: ClaimTransferCollection, mainPasses?: Map<string, Pass>,
): Account {
  const account: Account = {
    id, name, proEnabled: collection.settings.proBonusEnabled, days: new Map(),
    held: new Set(), before: 0,
  }
  for (const card of collection.cards) {
    const keys = passKeys(card)
    keys.forEach(key => account.held.add(key))
    mainPasses?.set(card.id, { card, keys, earnings: [], overlap: 0, account })
  }
  // The existing claim engine supplies effective rarity, claim-day pooling, and UFC sums.
  for (const result of computeClaimDayResults(collection)) {
    const day: ClaimDay = { sports: new Map(), pro: 0, nextPro: 0 }
    for (const sport of result.sports) {
      const amounts = []
      for (const candidate of [...sport.guaranteed, ...sport.overlaps]) {
        const amount = candidate.performance.raxEarned
        amounts.push(amount)
        const pass = mainPasses?.get(candidate.card.id)
        if (pass) {
          pass.earnings.push({ day: result.claimDay, amount })
          if (candidate.status === 'overlap') pass.overlap += amount
        }
      }
      day.sports.set(sport.sport, amounts)
    }
    refreshBonus(day, account.proEnabled)
    account.days.set(result.claimDay, day)
    account.before += result.totalClaimableRax
  }
  return account
}

function canReceive(account: Account, pass: Pass): boolean {
  return pass.keys.every(key => !account.held.has(key))
}

function changeInClaims(account: Account, pass: Pass, adding: boolean): number {
  let delta = 0
  for (const { day: key, amount } of pass.earnings) {
    const day = account.days.get(key)
    const amounts = day?.sports.get(pass.card.sport)
    const cutoff = amounts?.[BONUS_INDEX - 1] ?? 0
    const third = amounts?.[BONUS_INDEX] ?? 0
    // A single move can only change the cutoff in its sport and that day's best Pro overlap.
    delta += adding ? Math.max(0, amount - cutoff) : Math.min(0, third - amount)
    if (account.proEnabled) {
      const otherBonus = day?.proSport === pass.card.sport ? day.nextPro : day?.pro ?? 0
      const newThird = adding
        ? Math.max(third, Math.min(cutoff, amount))
        : amount >= third ? amounts?.[BONUS_INDEX + 1] ?? 0 : third
      delta += Math.max(otherBonus, newThird) - (day?.pro ?? 0)
    }
  }
  return delta
}

function updateAccount(account: Account, pass: Pass, adding: boolean) {
  if (adding) pass.keys.forEach(key => account.held.add(key))
  for (const { day: key, amount } of pass.earnings) {
    let day = account.days.get(key)
    if (!day) {
      day = { sports: new Map(), pro: 0, nextPro: 0 }
      account.days.set(key, day)
    }
    const amounts = day.sports.get(pass.card.sport) ?? []
    if (adding) {
      const index = amounts.findIndex(value => value < amount)
      amounts.splice(index < 0 ? amounts.length : index, 0, amount)
      day.sports.set(pass.card.sport, amounts)
    } else {
      amounts.splice(amounts.indexOf(amount), 1)
    }
    refreshBonus(day, account.proEnabled)
  }
}

function movePass(pass: Pass, destination: Account) {
  updateAccount(pass.account, pass, false)
  updateAccount(destination, pass, true)
  pass.account = destination
}

function projectedRax(account: Account): number {
  let total = 0
  for (const day of account.days.values()) {
    total += day.pro
    for (const amounts of day.sports.values()) {
      for (let rank = 0; rank < BONUS_INDEX; rank += 1) total += amounts[rank] ?? 0
    }
  }
  return total
}

export function planClaimTransfers({
  main, alts, destinations, automatic, autoMoveLimit = DEFAULT_CLAIM_AUTO_MOVE_LIMIT, autoSport,
}: ClaimTransferInput): ClaimTransferResult {
  const passes = new Map<string, Pass>()
  const mainAccount = prepareAccount(MAIN_CLAIM_ACCOUNT, 'Main', main, passes)
  const accounts = [mainAccount, ...alts.map(alt => prepareAccount(alt.id, alt.name, alt.collection))]
  const accountById = new Map(accounts.map(account => [account.id, account]))
  const conflicts: ClaimTransferResult['conflicts'] = []
  let remainingMoves: number = autoMoveLimit

  for (const [cardId, destination] of destinations) {
    const pass = passes.get(cardId)
    const account = accountById.get(destination)
    if (!pass || !account || account === mainAccount) continue
    if (canReceive(account, pass)) {
      movePass(pass, account)
      remainingMoves -= 1
    } else conflicts.push({ cardId, destination })
  }

  if (automatic && remainingMoves > 0 && alts.length > 0) {
    const eligible = [...passes.values()]
      .filter(pass => pass.earnings.length > 0 && !destinations.has(pass.card.id) && (!autoSport || pass.card.sport === autoSport))
      .sort((a, b) => b.overlap - a.overlap || a.card.name.localeCompare(b.card.name) || a.card.id.localeCompare(b.card.id))
    const altAccounts = accounts.slice(1)
    // Choose the largest available gain one move at a time. A removal can only lower
    // Main's claims, so a zero delta protects every day, including Main's Pro bonus.
    while (remainingMoves > 0) {
      let best: { pass: Pass; account: Account } | undefined
      let bestGain = IMPROVEMENT_EPSILON
      for (const pass of eligible) {
        if (pass.account !== mainAccount || changeInClaims(mainAccount, pass, false) < 0) continue
        for (const account of altAccounts) {
          if (!canReceive(account, pass)) continue
          const gain = changeInClaims(account, pass, true)
          if (gain > bestGain) {
            best = { pass, account }
            bestGain = gain
          }
        }
      }
      if (!best) break
      movePass(best.pass, best.account)
      remainingMoves -= 1
    }
  }

  const moves = [...passes.values()]
    .filter(pass => pass.account !== mainAccount)
    .sort((a, b) => a.account.name.localeCompare(b.account.name) || a.card.name.localeCompare(b.card.name))
    .map(pass => ({ cardId: pass.card.id, destination: pass.account.id, fixed: destinations.has(pass.card.id) }))
  return {
    accounts: accounts.map(account => ({
      id: account.id, name: account.name, before: account.before, after: projectedRax(account),
    })),
    moves,
    conflicts,
  }
}

import { catalogPassIdentityKey, parseSeasonYearFromExternalKey } from '../../lib/catalogPassIdentity'
import type { ClaimDayResult, PlayerCard, RaxTrackerData, Sport } from '../types/rax'
import { computeClaimDayResults, GUARANTEED_CLAIMS_PER_SPORT } from './claimOptimizer'
import { isTeamPass } from './passKind'
import { normalizeRarityTier } from './rarityFilter'

export const MAIN_CLAIM_ACCOUNT = 'main'
export type ClaimTransferCollection = Pick<RaxTrackerData, 'cards' | 'performances' | 'settings'>
export type ClaimTransferAlt = { id: string; name: string; collection: ClaimTransferCollection }
export type ClaimTransferInput = {
  main: ClaimTransferCollection
  alts: ClaimTransferAlt[]
  /** Missing = available to auto, main = keep, alt id = fixed move. */
  destinations: ReadonlyMap<string, string>
  automatic: boolean
  /** Maximum projected RAX Main may lose across the full automatic plan, including manual picks. */
  mainLossBudget?: number
  autoSports?: readonly Sport[]
}

type SportRax = { guaranteed: number; pro: number; overlap: number }
export type ClaimTransferResult = {
  accounts: { id: string; name: string; before: number; after: number }[]
  moves: { cardId: string; destination: string; fixed: boolean }[]
  conflicts: { cardId: string; destination: string }[]
  manualMainLoss: number
  lowerBudget?: { budget: number; mainLoss: number; netGain: number }
  mainSports: { sport: Sport; before: SportRax; after: SportRax }[]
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
type Placement = { pass: Pass; account: Account }
type MoveProposal = Placement & {
  mainLoss: number
  netGain: number
  revision: number
  order: number
}

const BONUS_INDEX = GUARANTEED_CLAIMS_PER_SPORT
const IMPROVEMENT_EPSILON = 1e-8

export function isClaimTransferEligible(card: PlayerCard): boolean {
  return normalizeRarityTier(card.rarityLabel ?? '') === 'Iconic' && !isTeamPass(card)
}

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
  results = computeClaimDayResults(collection),
): Account {
  const account: Account = {
    id, name, proEnabled: collection.settings.proBonusEnabled, days: new Map(),
    held: new Set(), before: 0,
  }
  for (const card of collection.cards) {
    const keys = passKeys(card)
    keys.forEach(key => account.held.add(key))
    if (mainPasses && isClaimTransferEligible(card)) {
      mainPasses.set(card.id, { card, keys, earnings: [], overlap: 0, account })
    }
  }
  // The existing claim engine supplies effective rarity, claim-day pooling, and UFC sums.
  for (const result of results) {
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

function sportRaxTotals(days: ClaimDayResult[]): Map<Sport, SportRax> {
  const totals = new Map<Sport, SportRax>()
  for (const day of days) {
    for (const sport of day.sports) {
      const total = totals.get(sport.sport) ?? { guaranteed: 0, pro: 0, overlap: 0 }
      const pro = day.proBonus?.card.sport === sport.sport ? day.totalProBonusRax : 0
      total.guaranteed += sport.totalGuaranteedRax
      total.pro += pro
      total.overlap += Math.max(0, sport.totalOverlapRax - pro)
      totals.set(sport.sport, total)
    }
  }
  return totals
}

function undoMove(pass: Pass, main: Account) {
  updateAccount(pass.account, pass, false)
  // canReceive checked both keys before this placement. Main retains its original keys.
  for (const key of pass.keys) pass.account.held.delete(key)
  updateAccount(main, pass, true)
  pass.account = main
}

function scoreMove(
  pass: Pass, main: Account, alts: Account[], revision: number, order: number,
): MoveProposal | undefined {
  const mainLoss = -changeInClaims(main, pass, false)

  let best: Account | undefined
  let netGain = IMPROVEMENT_EPSILON
  for (const account of alts) {
    if (!canReceive(account, pass)) continue
    const gain = changeInClaims(account, pass, true) - mainLoss
    if (gain > netGain) {
      best = account
      netGain = gain
    }
  }
  if (best) return { pass, account: best, mainLoss, netGain, revision, order }
}

type MovePriority = (proposal: MoveProposal) => number

function insertMoveProposal(
  queue: MoveProposal[], proposal: MoveProposal, compare: (a: MoveProposal, b: MoveProposal) => number,
) {
  let start = 0
  let end = queue.length
  while (start < end) {
    const middle = Math.floor((start + end) / 2)
    if (compare(queue[middle]!, proposal) < 0) start = middle + 1
    else end = middle
  }
  queue.splice(start, 0, proposal)
}

type TransferPlan = { moves: Placement[]; loss: number; gain: number }
// Bound exhaustive work in the planner worker. Larger pools still consider every eligible pass.
const EXACT_PLAN_LIMIT = 50_000

function findAutomaticMoves(eligible: Pass[], main: Account, alts: Account[], budget: number) {
  const path: Placement[] = []
  let best: TransferPlan = { moves: [], loss: 0, gain: 0 }
  const halfBudget = Math.floor(budget / 2)
  let cheaper = { loss: 0, gain: 0 }

  function consider(loss: number, gain: number) {
    const improves = (plan: { gain: number; loss: number }) =>
      gain > plan.gain + IMPROVEMENT_EPSILON || (Math.abs(gain - plan.gain) <= IMPROVEMENT_EPSILON && loss < plan.loss)
    if (improves(best)) best = { moves: [...path], loss, gain }
    if (loss <= halfBudget && improves(cheaper)) cheaper = { loss, gain }
  }

  // Main's replacements get weaker as passes leave, and alt slots get harder
  // to improve. A move with no initial net gain cannot help later in a plan.
  const initial = eligible.map((pass, order) => scoreMove(pass, main, alts, 0, order))
    .filter((proposal): proposal is MoveProposal => proposal !== undefined)

  function search(start: number, loss: number, gain: number) {
    for (let i = start; i < initial.length; i += 1) {
      const { pass } = initial[i]!
      const mainLoss = -changeInClaims(main, pass, false)
      if (loss + mainLoss > budget) continue
      for (const account of alts) {
        if (!canReceive(account, pass)) continue
        const netGain = changeInClaims(account, pass, true) - mainLoss
        if (netGain <= IMPROVEMENT_EPSILON) continue
        movePass(pass, account)
        path.push({ pass, account })
        consider(loss + mainLoss, gain + netGain)
        search(i + 1, loss + mainLoss, gain + netGain)
        path.pop()
        undoMove(pass, main)
      }
    }
  }

  // Try finishing a low-cost sequence with one higher-value move. Looking at
  // every affordable finish preserves alternatives even when a pricier move
  // becomes available. No branch here changes the sequence we follow next.
  function considerFinishes(loss: number, gain: number) {
    for (const { pass, mainLoss, netGain, order } of initial) {
      if (pass.account !== main || loss + mainLoss > budget) continue
      const canImproveHalf = loss + mainLoss <= halfBudget && gain + netGain >= cheaper.gain
      if (gain + netGain < best.gain && !canImproveHalf) continue
      const finish = scoreMove(pass, main, alts, path.length, order)
      if (!finish || loss + finish.mainLoss > budget) continue
      path.push(finish)
      consider(loss + finish.mainLoss, gain + finish.netGain)
      path.pop()
    }
  }

  function follow(priority: MovePriority, tryFinishes = false) {
    const compare = (a: MoveProposal, b: MoveProposal) =>
      priority(a) - priority(b) || a.netGain - b.netGain || b.mainLoss - a.mainLoss || b.order - a.order
    const queue = [...initial].sort(compare)
    let loss = 0
    let gain = 0
    while (queue.length) {
      const proposal = queue.pop()!
      // Cached priorities are upper bounds. Reprice after each change to Main or an alt.
      if (proposal.revision !== path.length) {
        const updated = scoreMove(proposal.pass, main, alts, path.length, proposal.order)
        if (updated) insertMoveProposal(queue, updated, compare)
        continue
      }
      // The limit only cuts a path short. Skipping a costly move here would
      // change later choices as the limit rises and could lose a cheaper plan.
      if (tryFinishes && proposal.mainLoss > 0 && loss < budget) considerFinishes(loss, gain)
      if (loss + proposal.mainLoss > budget) break
      movePass(proposal.pass, proposal.account)
      path.push(proposal)
      loss += proposal.mainLoss
      gain += proposal.netGain
      consider(loss, gain)
    }
    while (path.length) undoMove(path.pop()!.pass, main)
  }

  // Choose the search method independently of the budget so every smaller
  // limit's candidates are also considered at every larger limit.
  if ((alts.length + 1) ** initial.length <= EXACT_PLAN_LIMIT) {
    search(0, 0, 0)
  } else {
    follow(move => -move.mainLoss, true)
    if (budget > 0) {
      follow(move => move.netGain / (1 + move.mainLoss))
      follow(move => move.netGain)
    }
  }
  const comparison = best.loss > cheaper.loss
    ? { budget: halfBudget, mainLoss: cheaper.loss, netGain: cheaper.gain }
    : undefined
  return { moves: best.moves, comparison }
}

export function planClaimTransfers({
  main, alts, destinations, automatic, mainLossBudget = 0, autoSports,
}: ClaimTransferInput): ClaimTransferResult {
  const passes = new Map<string, Pass>()
  const mainBefore = computeClaimDayResults(main)
  const mainAccount = prepareAccount(MAIN_CLAIM_ACCOUNT, 'Main', main, passes, mainBefore)
  const accounts = [mainAccount, ...alts.map(alt => prepareAccount(alt.id, alt.name, alt.collection))]
  const accountById = new Map(accounts.map(account => [account.id, account]))
  const conflicts: ClaimTransferResult['conflicts'] = []
  let manualMainLoss = 0

  for (const [cardId, destination] of destinations) {
    const pass = passes.get(cardId)
    const account = accountById.get(destination)
    if (!pass || !account || account === mainAccount) continue
    if (canReceive(account, pass)) {
      manualMainLoss -= changeInClaims(mainAccount, pass, false)
      movePass(pass, account)
    } else conflicts.push({ cardId, destination })
  }

  const budget = Number.isFinite(mainLossBudget) && mainLossBudget >= 0 ? mainLossBudget : 0
  const remainingBudget = budget - manualMainLoss
  let lowerBudget: ClaimTransferResult['lowerBudget']
  if (automatic && remainingBudget >= 0 && alts.length > 0) {
    const selectedSports = autoSports ? new Set(autoSports) : undefined
    const eligible = [...passes.values()]
      .filter(pass => pass.earnings.length > 0 && !destinations.has(pass.card.id) && (!selectedSports || selectedSports.has(pass.card.sport)))
      .sort((a, b) => b.overlap - a.overlap || a.card.name.localeCompare(b.card.name) || a.card.id.localeCompare(b.card.id))
    const altAccounts = accounts.slice(1)
    const { moves, comparison } = findAutomaticMoves(eligible, mainAccount, altAccounts, remainingBudget)
    if (comparison) {
      const manualNet = altAccounts.reduce((sum, alt) => sum + projectedRax(alt) - alt.before, 0) - manualMainLoss
      lowerBudget = {
        budget: manualMainLoss + comparison.budget,
        mainLoss: manualMainLoss + comparison.mainLoss,
        netGain: manualNet + comparison.netGain,
      }
    }
    for (const move of moves) movePass(move.pass, move.account)
  }

  const moves = [...passes.values()]
    .filter(pass => pass.account !== mainAccount)
    .sort((a, b) => a.account.name.localeCompare(b.account.name) || a.card.name.localeCompare(b.card.name))
    .map(pass => ({ cardId: pass.card.id, destination: pass.account.id, fixed: destinations.has(pass.card.id) }))
  const beforeBySport = sportRaxTotals(mainBefore)
  // Use the shared engine for the breakdown so tied Pro bonuses are attributed to the same sport as on the calendar.
  const movedIds = new Set(moves.map(move => move.cardId))
  const afterBySport = moves.length ? sportRaxTotals(computeClaimDayResults({
    ...main, cards: main.cards.filter(card => !movedIds.has(card.id)),
  })) : beforeBySport
  return {
    accounts: accounts.map(account => ({
      id: account.id, name: account.name, before: account.before, after: projectedRax(account),
    })),
    moves,
    conflicts,
    manualMainLoss,
    lowerBudget,
    mainSports: [...beforeBySport].map(([sport, before]) => ({
      sport, before, after: afterBySport.get(sport) ?? { guaranteed: 0, pro: 0, overlap: 0 },
    })).sort((a, b) => b.before.overlap - a.before.overlap || a.sport.localeCompare(b.sport)),
  }
}

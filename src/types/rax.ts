export const SPORTS = [
  'NBA',
  'WNBA',
  'NFL',
  'CFB',
  'MLB',
  'NHL',
  'CBB',
  'Golf',
  'FC',
  'UFC',
  'Other',
] as const

export type Sport = (typeof SPORTS)[number]

export type PlayerCard = {
  id: string
  name: string
  sport: Sport
  season: string
  notes: string
  externalKey?: string
  rarityLabel?: string
  passKind?: 'player' | 'team'
  /** Real CDN avatar key for player faces / team badges. */
  avatar?: string
  simulatedRarityLabel?: string
  createdAt: string
}

export type RaxPerformance = {
  id: string
  cardId: string
  claimDay: string
  raxEarned: number
  baseRaxEarned?: number
  note: string
  createdAt: string
}

export type PotentialRaxRow = {
  claimDay: string
  raxEarned: number
  note: string
}

export type SavedPotentialCard = {
  id: string
  name: string
  sport: Sport
  season: string
  notes: string
  rawJson: string
  rows: PotentialRaxRow[]
  simulatedRarityLabel?: string
  createdAt: string
  updatedAt: string
}

export type SavedCardEarningsRow = {
  claimDay: string
  raxEarned: number
  baseRaxEarned?: number
  note: string
}

export type SavedCardProfile = {
  id: string
  externalKey?: string
  name: string
  sport: Sport
  season: string
  notes: string
  rarityLabel?: string
  passKind?: 'player' | 'team'
  rawJson: string
  rows: SavedCardEarningsRow[]
  createdAt: string
  updatedAt: string
}

export type CachedPlayerEarningsProfile = {
  cacheKey: string
  entityId: number
  sport: Sport
  season: string
  seasonYear: number
  passKind: 'player' | 'team'
  name: string
  rarityLabel?: string
  externalKey: string
  rows: SavedCardEarningsRow[]
  source: 'username_import' | 'manual'
  updatedAt: string
}

export type SavedSellRankRow = {
  cardId: string
  name: string
  sport: Sport
  season: string
  rarityLabel?: string
  passKind?: 'player' | 'team'
  avatar?: string
  claimableNow: number
  lostClaimableRax: number
  freedClaimableRax: number
  netClaimableDelta: number
}

export type SavedSkippedSellRankPass = {
  cardId: string
  name: string
  sport: Sport
  season: string
  rarityLabel?: string
  passKind?: 'player' | 'team'
  avatar?: string
  reason: 'no_earnings' | 'analysis_failed'
  detail: string
}

export type SavedSellRankings = {
  calculatedAt: string
  skippedWithoutEarnings: number
  skippedTeamPasses: number
  skippedPlayerPasses: SavedSkippedSellRankPass[]
  rows: SavedSellRankRow[]
}

/** Catalog pass saved on the Plan page — lightweight ref, earnings fetched at analysis time. */
export type PlannedPassProgress =
  | 'nearly-finished'
  | 'on-the-way'
  | 'just-started'
  | 'future'

export type PlannedPass = {
  id: string
  externalKey: string
  name: string
  sport: Sport
  season: string
  passKind: 'player' | 'team'
  simulatedRarityLabel: string
  totalBaseRax: number
  rowCount: number
  notes: string
  source: 'catalog' | 'ranking' | 'manual'
  /** Purchase progress bucket on the Plan page. */
  progress: PlannedPassProgress
  /** Real CDN avatar key for player faces / team badges. */
  avatar?: string
  addedAt: string
}

export type PackOwnershipStatus = 'owned' | 'missing' | 'unknown'

/** One account contributing rating toward Iconic for a planned player pack. */
export type PackTrackerAccount = {
  id: string
  name: string
  rating: number
  /** Whether this account opens the daily player pack for this pass. */
  opensPacks: boolean
  /** Optional Real @username used to import live play rating. */
  username?: string
  /** Last rarity label seen from a Real import. */
  rarityLabel?: string
  lastImportedAt?: string
  /** Whether Real ownership of this tracker's pass was confirmed on import. */
  ownershipStatus?: PackOwnershipStatus
  /** When true, hide the missing-ownership warning for this account+pass. */
  ignoredMissing?: boolean
  /** Inferred only from timestamped ownership imports, never manual edits. */
  packObservation?: import('../lib/dailyPacks').PackObservation
  /** Legacy account-image metadata, kept inert for old exports. Avatars are retired. */
  realProfile?: import('../lib/dailyPacks').AccountProfile
}

/** Reusable account definition applied across pack trackers. */
export type PackAccountTemplate = {
  id: string
  name: string
  /** Real @username used to match/import across passes. */
  username: string
  opensPacks: boolean
}

/** One logged weekly pack open for ETA / next-pack projections. */
export type WeeklyPackOpen = {
  id: string
  /** Local calendar day the pack was opened (`YYYY-MM-DD`). */
  openedOn: string
  /** Optional account that opened this pack. */
  accountId?: string
}

/**
 * Tracks player-pack rating progress toward Iconic for a planned pass.
 * Rating is sourced from Real imports (and optional manual edits) across named accounts.
 */
export type PackTracker = {
  id: string
  plannedPassId: string
  accounts: PackTrackerAccount[]
  ratingTarget?: import('../lib/dailyPacks').PackRatingTarget
  /** Estimate divisor for packs needed / days remaining (default 10). */
  ratingPerPack?: number
  /**
   * Extra packs of this player opened per day via swaps from unrelated player packs.
   * Counts toward daily gain on top of accounts with “Opens packs”.
   * Ignored when `weeklyPacksOnly` is set.
   */
  dailySwaps?: number
  /**
   * When true, this player only has weekly packs (no daily). Estimates use packs/week
   * from opening accounts; logged `weeklyPackOpens` refine next-pack / finish dates.
   */
  weeklyPacksOnly?: boolean
  /**
   * Extra accounts assumed to open this weekly pack each week (not listed under Accounts).
   * Treated as opening on the same day as account 1 / the logged open cadence.
   */
  weeklyExtraAccounts?: number
  /** Dates accounts opened a weekly pack (newest last preferred in UI). */
  weeklyPackOpens?: WeeklyPackOpen[]
  /** Mean |Real Rating| per play from `/plays/top` (or recent fallback); negatives absolutized. */
  averagePlayRating?: number
  /** Number of rated plays included in the average. */
  playCount?: number
  /** When play averages were last imported from Real. */
  lastPlaysImportedAt?: string
  /** @deprecated Auto-increment removed — ratings come from Real import. */
  lastAutoIncrementDay?: string
  createdAt: string
  updatedAt: string
}

export type AppSettings = {
  proBonusEnabled: boolean
  savedUsername: string
  lastCloudSyncAt?: string
  cloudSyncAuto?: boolean
  /** When true, username import also pulls Rare (default Legendary+ only). */
  importRarePasses?: boolean
  /** When true, username import also pulls Epic (default Legendary+ only). */
  importEpicPasses?: boolean
}

export type RaxTrackerData = {
  version: number
  settings: AppSettings
  cards: PlayerCard[]
  performances: RaxPerformance[]
  potentialCards: SavedPotentialCard[]
  savedCardProfiles: SavedCardProfile[]
  cachedPlayerEarnings?: CachedPlayerEarningsProfile[]
  savedSellRankings?: SavedSellRankings | null
  plannedPasses?: PlannedPass[]
  /**
   * Owned card ids treated as sold when scoring Plan (simulation only).
   * Persisted with the plan; never removes cards from the collection.
   */
  planSoldCardIds?: string[]
  /** Independent saved Keep on main choices, keyed by imported pass identity or local card ID. */
  claimMainPasses?: Record<string, true>
  /**
   * Pass keys omitted from If sold rankings / sell analysis baselines
   * (`externalKey`, or `id:<cardId>` when a pass has no external key).
   * Persisted with the account; never removes cards from the collection.
   */
  sellExcludedPassKeys?: string[]
  /**
   * @deprecated Legacy card-id exclusions — migrated to sellExcludedPassKeys on load.
   */
  sellExcludedCardIds?: string[]
  packTrackers?: PackTracker[]
  /** Shared accounts reused when seeding / applying across pack trackers. */
  packAccountTemplates?: PackAccountTemplate[]
  /** Per-tracker-user pass keys skipped on username import (`entityId|seasonYear|Sport`). */
  ignoredPassKeys?: string[]
}

export type ClaimStatus = 'guaranteed' | 'pro-bonus' | 'overlap'

export type ClaimCandidate = {
  performance: RaxPerformance
  card: PlayerCard
  status: ClaimStatus
  rankInSport: number
}

export type SportClaimResult = {
  sport: Sport
  guaranteed: ClaimCandidate[]
  overlaps: ClaimCandidate[]
  totalGuaranteedRax: number
  totalOverlapRax: number
}

export type ClaimDayResult = {
  claimDay: string
  sports: SportClaimResult[]
  proBonus: ClaimCandidate | null
  totalGuaranteedRax: number
  totalProBonusRax: number
  totalClaimableRax: number
  totalOverlapRax: number
}

export type CardRollup = {
  card: PlayerCard
  totalBaseRax: number
  guaranteedRax: number
  proBonusRax: number
  overlapRax: number
  totalClaimableRax: number
  guaranteedClaims: number
  proBonusClaims: number
  overlapCount: number
  performanceCount: number
}

export type SportRollup = {
  sport: Sport
  guaranteedRax: number
  proBonusRax: number
  overlapRax: number
  totalClaimableRax: number
  guaranteedClaims: number
  proBonusClaims: number
  overlapCount: number
}

export type YearRollup = {
  totalGuaranteedRax: number
  totalProBonusRax: number
  totalClaimableRax: number
  totalOverlapRax: number
  claimDays: number
  cards: CardRollup[]
  sports: SportRollup[]
}

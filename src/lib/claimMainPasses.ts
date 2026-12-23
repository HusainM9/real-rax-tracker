import type { PlayerCard, RaxTrackerData } from '../types/rax'

export function claimMainPassKey(card: Pick<PlayerCard, 'externalKey' | 'id'>): string {
  const externalKey = card.externalKey?.trim()
  return externalKey ? `pass:${externalKey}` : `card:${card.id}`
}

export function hydrateClaimMainPasses(value: unknown): Record<string, true> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([key, keep]) =>
    keep === true && /^(pass|card):\S/.test(key),
  )) as Record<string, true>
}

export function setClaimMainPasses(data: RaxTrackerData, cardIds: readonly string[], keep: boolean): RaxTrackerData {
  const selected = new Set(cardIds)
  const next = { ...data.claimMainPasses }
  let changed = false
  for (const card of data.cards) {
    if (!selected.has(card.id)) continue
    const key = claimMainPassKey(card)
    if (Object.hasOwn(next, key) === keep) continue
    if (keep) next[key] = true
    else delete next[key]
    changed = true
  }
  return changed ? { ...data, claimMainPasses: next } : data
}

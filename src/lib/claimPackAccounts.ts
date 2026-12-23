import type { RaxTrackerData } from '../types/rax'
import { normalizePackUsername, packUsernameKey } from './packTracker'

export type ClaimPackAccount = { id: string; name: string; username: string }

/** Read saved account identities only. Pack progress does not describe a full OTD collection. */
export function claimAccountsFromPacks(
  data: Pick<RaxTrackerData, 'packAccountTemplates' | 'packTrackers'>,
  mainUsername: string,
): ClaimPackAccount[] {
  const accounts = [...(data.packAccountTemplates ?? []), ...(data.packTrackers ?? []).flatMap(tracker => tracker.accounts)]
  const mainKey = packUsernameKey(mainUsername.trim())
  const knownNames = new Set(accounts.flatMap(account => {
    const username = packUsernameKey(account.username?.trim())
    return username ? [username, packUsernameKey(account.name.trim())] : []
  }))
  const byId = new Map<string, ClaimPackAccount>()

  for (const account of accounts) {
    const name = account.name.trim()
    const nameKey = packUsernameKey(name)
    const username = normalizePackUsername(account.username?.trim())
    const usernameKey = packUsernameKey(username)
    if (nameKey === 'main' || nameKey === 'main account' || (mainKey && (usernameKey || nameKey) === mainKey)) continue
    const named = nameKey && !/^account\s*\d*$/i.test(nameKey)
    if (!usernameKey && (!named || knownNames.has(nameKey))) continue
    const id = usernameKey ? `packs-user:${usernameKey}` : `packs-name:${nameKey}`
    if (!byId.has(id)) byId.set(id, { id, name: named ? name : `@${username}`, username })
  }

  const nameCounts = new Map<string, number>()
  for (const { name } of byId.values()) {
    const key = packUsernameKey(name)
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1)
  }
  return [...byId.values()].map(account => ({
    ...account,
    name: (nameCounts.get(packUsernameKey(account.name)) ?? 0) > 1 && account.username
      ? `${account.name} · @${account.username}` : account.name,
  }))
}

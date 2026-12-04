import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketplaceAlertNotification, MarketplaceAlertRule } from './marketplaceAlerts'

const values = new Map<string, unknown>()
const expires = new Map<string, number>()
function expire(key: string) {
  if ((expires.get(key) ?? Infinity) <= Date.now()) { values.delete(key); expires.delete(key) }
}
const sets = new Map<string, Set<string>>()
const lists = new Map<string, unknown[]>()
const calls = {
  get: [] as string[],
  mget: [] as string[][],
  set: [] as string[],
  lpush: [] as string[],
}

vi.mock('@vercel/kv', () => ({
  kv: {
    get: async (key: string) => {
      expire(key)
      calls.get.push(key)
      return values.get(key) ?? null
    },
    pttl: async (key: string) => {
      expire(key)
      return values.has(key) ? (expires.get(key) ?? Infinity) - Date.now() : -2
    },
    mget: async (...keys: string[]) => {
      calls.mget.push(keys)
      return keys.map((key) => values.get(key) ?? null)
    },
    set: async (key: string, value: unknown, options?: { nx?: boolean; ex?: number }) => {
      expire(key)
      calls.set.push(key)
      if (options?.nx && values.has(key)) return null
      values.set(key, value)
      if (options?.ex) expires.set(key, Date.now() + options.ex * 1000)
      return 'OK'
    },
    eval: async (_script: string, keys: string[], args: string[]) => {
      expire(keys[0]!)
      if (values.get(keys[0]!) !== args[0]) return 0
      values.delete(keys[0]!)
      return 1
    },
    del: async (...keys: string[]) => {
      let removed = 0
      for (const key of keys) {
        removed += Number(values.delete(key) || sets.delete(key) || lists.delete(key))
      }
      return removed
    },
    sadd: async (key: string, ...members: string[]) => {
      const target = sets.get(key) ?? new Set<string>()
      for (const member of members) target.add(member)
      sets.set(key, target)
      return members.length
    },
    srem: async (key: string, ...members: string[]) => {
      const target = sets.get(key)
      if (!target) return 0
      let removed = 0
      for (const member of members) removed += Number(target.delete(member))
      return removed
    },
    smembers: async (key: string) => [...(sets.get(key) ?? [])],
    lpush: async (key: string, value: unknown) => {
      calls.lpush.push(key)
      const target = lists.get(key) ?? []
      target.unshift(value)
      lists.set(key, target)
      return target.length
    },
    lrange: async (key: string, start: number, end: number) =>
      (lists.get(key) ?? []).slice(start, end + 1),
    ltrim: async (key: string, start: number, end: number) => {
      lists.set(key, (lists.get(key) ?? []).slice(start, end + 1))
      return 'OK'
    },
  },
}))

vi.mock('./adminEventStore.js', () => ({ adminStorageConfigured: () => true }))

import {
  acquireMarketplaceScanLease,
  ignoreMarketplaceListing,
  listMarketplaceAlertOwners,
  marketplaceAccountRoutingEnabled,
  markMarketplaceNotificationsDelivered,
  readMarketplaceAlertRules,
  readMarketplaceDeliverySettings,
  readMarketplaceNotifications,
  readMarketplaceScanStatus,
  readMarketplaceScanLog,
  readPendingMarketplaceNotifications,
  releaseMarketplaceScanLease,
  saveMarketplaceAlertRules,
  saveMarketplaceDeliverySettings,
  saveMarketplaceScanStatus,
  saveNewMarketplaceNotifications,
} from './marketplaceAlertStore'

const rule: MarketplaceAlertRule = {
  id: 'rule-1', name: 'NFL watch', enabled: true, sport: 'nfl', season: 2026,
  entityScope: 'all', entityId: null, entityName: '', ratingMin: null, ratingMax: null,
  rarities: [], listingMode: 'all', prestigeMode: 'all', itemType: 'bulk',
  priceMin: null, priceMax: 1000, atTargetPrice: true, noBids: true, maxSerial: null,
  createdAt: '2026-10-12T00:00:00.000Z', updatedAt: '2026-10-12T00:00:00.000Z',
}

const notification: MarketplaceAlertNotification = {
  id: 'rule-1:listing-1', ruleId: 'rule-1', ruleName: 'NFL watch', listingId: 'listing-1',
  playerName: 'Player One', sport: 'nfl', season: 2026, price: 900, numBids: 0,
  rarity: 'Rare', serialNumber: null, endsAt: null, foundAt: '2026-10-12T09:50:00.000Z',
}

beforeEach(() => {
  values.clear()
  expires.clear()
  sets.clear()
  lists.clear()
  calls.get.length = 0
  calls.mget.length = 0
  calls.set.length = 0
  calls.lpush.length = 0
})
afterEach(() => vi.useRealTimers())

describe('marketplace alert storage', () => {
  it('waits for a slightly early scheduled tick instead of losing the next four-minute scan', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-09T02:00:01.600Z'))
    const first = await acquireMarketplaceScanLease()
    await vi.advanceTimersByTimeAsync(6_000)
    await releaseMarketplaceScanLease(first!)
    await vi.advanceTimersByTimeAsync(233_000)
    let settled = false
    const next = acquireMarketplaceScanLease({ waitForCooldown: true }).then(value => {
      settled = true
      return value
    })
    await vi.advanceTimersByTimeAsync(999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await next).toEqual(expect.any(String))
  })

  it('does not wait for a two-minute legacy scheduler delivery', async () => {
    vi.useFakeTimers()
    const first = await acquireMarketplaceScanLease()
    await releaseMarketplaceScanLease(first!)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(await acquireMarketplaceScanLease({ waitForCooldown: true })).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels a pending scheduled admission without claiming another scan', async () => {
    vi.useFakeTimers()
    const first = await acquireMarketplaceScanLease()
    await releaseMarketplaceScanLease(first!)
    await vi.advanceTimersByTimeAsync(239_000)
    const abort = new AbortController()
    const pending = acquireMarketplaceScanLease({ waitForCooldown: true, signal: abort.signal })
    const outcome = pending.then(() => null, error => error)
    await vi.advanceTimersByTimeAsync(0)
    abort.abort()
    expect(await outcome).toMatchObject({ name: 'AbortError' })
    expect(vi.getTimerCount()).toBe(0)
    expect(calls.set).toHaveLength(2)
  })

  it('admits one of two scheduled arrivals waiting for the same cooldown', async () => {
    vi.useFakeTimers()
    const first = await acquireMarketplaceScanLease()
    await releaseMarketplaceScanLease(first!)
    await vi.advanceTimersByTimeAsync(239_000)
    const arrivals = Promise.all([
      acquireMarketplaceScanLease({ waitForCooldown: true }),
      acquireMarketplaceScanLease({ waitForCooldown: true }),
    ])
    await vi.advanceTimersByTimeAsync(1_000)
    expect((await arrivals).filter(Boolean)).toHaveLength(1)
  })

  it('admits only one scan per four minutes from its start, even when a two-minute trigger persists', async () => {
    vi.useFakeTimers()
    const first = await acquireMarketplaceScanLease()
    await vi.advanceTimersByTimeAsync(30_000)
    await releaseMarketplaceScanLease(first!)
    await vi.advanceTimersByTimeAsync(90_000)
    expect(await acquireMarketplaceScanLease()).toBeNull() // old 2-minute tick
    await vi.advanceTimersByTimeAsync(119_000)
    expect(await acquireMarketplaceScanLease()).toBeNull() // 239 s
    await vi.advanceTimersByTimeAsync(1_000)
    const arrivals = await Promise.all([acquireMarketplaceScanLease(), acquireMarketplaceScanLease()])
    expect(arrivals.filter(Boolean)).toHaveLength(1) // exactly 240 s, not 270 s
  })
  it('allows only one active marketplace scan lease and protects its owner token', async () => {
    const lease = await acquireMarketplaceScanLease()
    expect(lease).toEqual(expect.any(String))
    expect(await acquireMarketplaceScanLease()).toBeNull()

    await releaseMarketplaceScanLease('not-the-owner')
    expect(await acquireMarketplaceScanLease()).toBeNull()

    await releaseMarketplaceScanLease(lease!)
    expect(await acquireMarketplaceScanLease()).toBeNull()
  })

  it('stores a Discord recipient per normalized account and enables account routing', async () => {
    expect(await marketplaceAccountRoutingEnabled()).toBe(false)
    expect(await readMarketplaceDeliverySettings('husain')).toEqual({ discordUserId: null })

    await saveMarketplaceDeliverySettings('  Husain  ', {
      discordUserId: '123456789012345678',
    })

    expect(await marketplaceAccountRoutingEnabled()).toBe(true)
    expect(await readMarketplaceDeliverySettings('HUSAIN')).toEqual({
      discordUserId: '123456789012345678',
    })
    expect(await readMarketplaceDeliverySettings('another-user')).toEqual({ discordUserId: null })
  })

  it('rejects invalid Discord recipients before saving them', async () => {
    await expect(saveMarketplaceDeliverySettings('husain', { discordUserId: 'not-an-id' }))
      .rejects.toThrow('valid Discord User ID')
    expect(await marketplaceAccountRoutingEnabled()).toBe(false)
  })

  it('normalizes owner keys and lists only owners with saved rules', async () => {
    await saveMarketplaceAlertRules('  Husain  ', [rule])
    expect(await listMarketplaceAlertOwners()).toEqual(['husain'])
    expect(await readMarketplaceAlertRules('HUSAIN')).toEqual([rule])

    await saveMarketplaceAlertRules('husain', [])
    expect(await listMarketplaceAlertOwners()).toEqual([])
  })

  it('drops malformed rules and limits each account to fifty', async () => {
    const candidates = [
      { nope: true } as unknown as MarketplaceAlertRule,
      ...Array.from({ length: 55 }, (_, index) => ({ ...rule, id: `rule-${index}` })),
    ]
    const saved = await saveMarketplaceAlertRules('husain', candidates)
    expect(saved).toHaveLength(50)
    expect(saved[0].id).toBe('rule-0')
    expect(saved.at(-1)?.id).toBe('rule-49')
  })

  it('atomically deduplicates matches and replaces the visible feed on every scan', async () => {
    const first = await saveNewMarketplaceNotifications('husain', [notification])
    const duplicate = await saveNewMarketplaceNotifications('HUSAIN', [notification])
    const second = { ...notification, id: 'rule-1:listing-2', listingId: 'listing-2' }
    await saveNewMarketplaceNotifications('husain', [second])

    expect(first).toEqual([notification])
    expect(duplicate).toEqual([])
    expect(await readMarketplaceNotifications('husain')).toEqual([second])

    await saveNewMarketplaceNotifications('husain', [])
    expect(await readMarketplaceNotifications('husain')).toEqual([])
  })

  it('checks a full unchanged feed with bulk reads and one snapshot write', async () => {
    const notifications = Array.from({ length: 200 }, (_, index) => ({
      ...notification,
      id: `rule-1:listing-${index}`,
      listingId: `listing-${index}`,
    }))
    await saveNewMarketplaceNotifications('husain', notifications)
    calls.get.length = 0
    calls.mget.length = 0
    calls.set.length = 0
    calls.lpush.length = 0

    expect(await saveNewMarketplaceNotifications('husain', notifications)).toEqual([])
    expect(calls.get).toEqual([])
    expect(calls.mget).toHaveLength(2)
    expect(calls.set).toEqual(['rax:marketplace-alerts:notification-snapshot:husain'])
    expect(calls.lpush).toEqual([])
  })

  it('queues new matches until successful external delivery', async () => {
    const rules = await saveMarketplaceAlertRules('husain', [rule])
    await saveNewMarketplaceNotifications('husain', [notification])
    expect(await readPendingMarketplaceNotifications('husain', { matches: [], rules })).toEqual([])
    const scan = { matches: [notification], rules }
    expect(await readPendingMarketplaceNotifications('husain', scan)).toEqual([notification])

    await markMarketplaceNotificationsDelivered('husain', [notification.id])
    expect(await readPendingMarketplaceNotifications('husain', scan)).toEqual([])
    expect(await readMarketplaceNotifications('husain')).toEqual([notification])
  })

  it('delivers current match details even when an older backlog fills the batch', async () => {
    const rules = await saveMarketplaceAlertRules('husain', [rule])
    const backlog = Array.from({ length: 25 }, (_, index) => ({
      ...notification,
      id: `rule-1:old-${index}`,
      listingId: `old-${index}`,
    }))
    await saveNewMarketplaceNotifications('husain', [...backlog, notification])
    const confirmed = { ...notification, price: 700, foundAt: '2026-10-12T10:00:00.000Z' }
    await saveNewMarketplaceNotifications('husain', [confirmed])

    expect(await readPendingMarketplaceNotifications('husain', { matches: [confirmed], rules })).toEqual([confirmed])
  })

  it.each(['edited', 'paused', 'removed'] as const)('holds matches if their rule was %s during the scan', async (change) => {
    const rules = await saveMarketplaceAlertRules('husain', [rule])
    await saveNewMarketplaceNotifications('husain', [notification])
    const changedRule = change === 'edited' ? { ...rule, priceMax: 700 } : { ...rule, enabled: false }
    await saveMarketplaceAlertRules('husain', change === 'removed' ? [] : [changedRule])

    expect(await readPendingMarketplaceNotifications('husain', { matches: [notification], rules })).toEqual([])
  })

  it('does not deliver a confirmed match after the auction has ended', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-12T10:00:00.000Z'))
    const rules = await saveMarketplaceAlertRules('husain', [rule])
    const ended = { ...notification, endsAt: '2026-10-12T09:59:59.000Z' }
    await saveNewMarketplaceNotifications('husain', [ended])

    expect(await readPendingMarketplaceNotifications('husain', { matches: [ended], rules })).toEqual([])
  })

  it('loads a pending delivery batch with one bulk read', async () => {
    const rules = await saveMarketplaceAlertRules('husain', [rule])
    const notifications = Array.from({ length: 25 }, (_, index) => ({
      ...notification,
      id: `rule-1:pending-${index}`,
      listingId: `pending-${index}`,
    }))
    await saveNewMarketplaceNotifications('husain', notifications)
    calls.get.length = 0
    calls.mget.length = 0

    expect(await readPendingMarketplaceNotifications('husain', { matches: notifications, rules })).toHaveLength(25)
    expect(calls.get).toEqual(['rax:marketplace-alerts:rules:husain'])
    expect(calls.mget).toHaveLength(1)
  })

  it('cleans orphaned pending ids instead of returning invalid items', async () => {
    await saveNewMarketplaceNotifications('husain', [notification])
    values.delete(`rax:marketplace-alerts:pending:husain:${notification.id}`)
    expect(await readPendingMarketplaceNotifications('husain', { matches: [], rules: [] })).toEqual([])
    expect(sets.get('rax:marketplace-alerts:pending-ids:husain')).toEqual(new Set())
  })

  it('stores and returns the latest background scan status', async () => {
    const status = {
      startedAt: '2026-10-12T09:50:00.000Z',
      finishedAt: '2026-10-12T09:50:01.000Z',
      checkedListings: 30,
      requests: 3,
      newMatches: 2,
      delivered: 2,
      deliveryChannel: 'discord',
      error: null,
    }
    expect(await readMarketplaceScanStatus('husain')).toBeNull()
    await saveMarketplaceScanStatus('husain', status)
    expect(await readMarketplaceScanStatus('HUSAIN')).toEqual(status)
    expect(await readMarketplaceScanLog('HUSAIN')).toEqual([{
      ...status,
      id: `${status.startedAt}:automatic`,
      source: 'automatic',
    }])
  })

  it('retains manual and automatic scan history newest first', async () => {
    const first = {
      startedAt: '2026-10-12T09:50:00.000Z', finishedAt: '2026-10-12T09:50:01.000Z',
      checkedListings: 30, requests: 3, newMatches: 2, delivered: 2,
      deliveryChannel: 'discord', error: null,
    }
    const second = { ...first, startedAt: '2026-10-12T09:55:00.000Z', finishedAt: '2026-10-12T09:55:01.000Z' }
    await saveMarketplaceScanStatus('husain', first)
    await saveMarketplaceScanStatus('husain', second, 'manual')

    expect((await readMarketplaceScanLog('husain')).map((entry) => entry.source)).toEqual([
      'manual', 'automatic',
    ])
  })

  it('ignores a listing across rules and removes visible and pending matches', async () => {
    const rules = await saveMarketplaceAlertRules('husain', [rule])
    const sameListingOtherRule = { ...notification, id: 'rule-2:listing-1', ruleId: 'rule-2' }
    const otherListing = { ...notification, id: 'rule-1:listing-2', listingId: 'listing-2' }
    await saveNewMarketplaceNotifications('husain', [notification, sameListingOtherRule, otherListing])

    expect(await ignoreMarketplaceListing('husain', 'listing-1')).toEqual([otherListing])
    expect(await readMarketplaceNotifications('husain')).toEqual([otherListing])
    expect(await readPendingMarketplaceNotifications('husain', {
      matches: [notification, sameListingOtherRule, otherListing], rules,
    })).toEqual([otherListing])

    const newRuleMatch = { ...notification, id: 'rule-3:listing-1', ruleId: 'rule-3' }
    expect(await saveNewMarketplaceNotifications('husain', [newRuleMatch])).toEqual([])
    expect(await readMarketplaceNotifications('husain')).toEqual([])
  })
})

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useRaxData } from '../context/RaxDataContext'
import { claimAccountsFromPacks } from '../lib/claimPackAccounts'
import { monthDayKeyFromClaimDay } from '../lib/claimDayKey'
import {
  MAIN_CLAIM_ACCOUNT,
  type ClaimTransferAlt,
  type ClaimTransferCollection,
  type ClaimTransferInput,
  type ClaimTransferResult,
} from '../lib/claimTransfers'
import { cardRarityTier, matchesCardSearch } from '../lib/cardSort'
import { formatRax } from '../lib/format'
import { createId } from '../lib/id'
import { packUsernameKey } from '../lib/packTracker'
import { RARITY_TIERS } from '../lib/rarityFilter'
import { formatSignedRax } from '../lib/removeCardAnalysis'
import { importTrackerData } from '../lib/storage'
import { SPORTS, type PlayerCard } from '../types/rax'
import './ClaimTransfersPage.css'

const PAGE_SIZE = 30
const ALLOW_AUTO = 'allow-auto'
type RarityProtection = 'Legendary' | 'Mystic' | 'Iconic' | 'off'

const EMPTY_ALT: ClaimTransferCollection = {
  cards: [], performances: [], settings: { savedUsername: '', proBonusEnabled: false },
}

function passMeta(card: PlayerCard) {
  return [card.sport, card.season, card.rarityLabel].filter(Boolean).join(' · ')
}

function readAltBackup(json: string): ClaimTransferCollection {
  const parsed = JSON.parse(json)
  if (!Array.isArray(parsed?.cards) || !Array.isArray(parsed?.performances)) {
    throw new Error('Invalid tracker backup')
  }
  const { cards, performances, settings } = importTrackerData(json)
  return { cards, performances, settings }
}

export default function ClaimTransfersPage() {
  const { data, storageReady } = useRaxData()
  const [manualAlts, setManualAlts] = useState<Pick<ClaimTransferAlt, 'id' | 'name'>[]>([])
  const [excludedPackAlts, setExcludedPackAlts] = useState<ReadonlySet<string>>(new Set())
  const [altCollections, setAltCollections] = useState<ReadonlyMap<string, ClaimTransferCollection>>(new Map())
  const [altName, setAltName] = useState('')
  const [passChoices, setPassChoices] = useState(new Map<string, string>())
  const [rarityProtection, setRarityProtection] = useState<RarityProtection>('Mystic')
  const [search, setSearch] = useState('')
  const [sport, setSport] = useState('')
  const [page, setPage] = useState(1)
  const [notice, setNotice] = useState('')
  const [readingBackup, setReadingBackup] = useState(false)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<{ plan: ClaimTransferResult; automatic: boolean } | null>(null)
  const workerRef = useRef<Worker | null>(null)
  const resultsRef = useRef<HTMLElement | null>(null)
  const main = useMemo(() => ({ cards: data.cards, performances: data.performances, settings: data.settings }),
    [data.cards, data.performances, data.settings])
  const packAlts = useMemo(() => claimAccountsFromPacks({
    packAccountTemplates: data.packAccountTemplates,
    packTrackers: data.packTrackers,
  }, data.settings.savedUsername), [data.packAccountTemplates, data.packTrackers, data.settings.savedUsername])
  const packAltsById = useMemo(() => new Map(packAlts.map(alt => [alt.id, alt])), [packAlts])
  const alts = useMemo((): ClaimTransferAlt[] => [
    ...packAlts.filter(alt => !excludedPackAlts.has(alt.id)),
    ...manualAlts,
  ].map(({ id, name }) => ({ id, name, collection: altCollections.get(id) ?? EMPTY_ALT })),
  [packAlts, excludedPackAlts, manualAlts, altCollections])
  const activeChoices = useMemo(() => {
    const altIds = new Set(alts.map(alt => alt.id))
    return new Map([...passChoices].filter(([, choice]) =>
      choice === MAIN_CLAIM_ACCOUNT || choice === ALLOW_AUTO || altIds.has(choice),
    ))
  }, [alts, passChoices])
  const protectedCardIds = useMemo(() => {
    if (rarityProtection === 'off') return new Set<string>()
    const cutoff = RARITY_TIERS.indexOf(rarityProtection)
    return new Set(main.cards.filter(card => {
      const tier = cardRarityTier(card)
      return tier !== 'Unknown' && RARITY_TIERS.indexOf(tier) >= cutoff
    }).map(card => card.id))
  }, [main.cards, rarityProtection])
  const { destinations, protectedCount } = useMemo(() => {
    const destinations = new Map([...activeChoices].filter(([, choice]) => choice !== ALLOW_AUTO))
    let protectedCount = 0
    for (const id of protectedCardIds) {
      if (activeChoices.has(id)) continue
      destinations.set(id, MAIN_CLAIM_ACCOUNT)
      protectedCount += 1
    }
    return { destinations, protectedCount }
  }, [activeChoices, protectedCardIds])
  const excludedPackCount = packAlts.filter(alt => excludedPackAlts.has(alt.id)).length

  useEffect(() => {
    setResult(null)
    setRunning(false)
    return () => {
      workerRef.current?.terminate()
      workerRef.current = null
    }
  }, [main, alts])

  const byCardId = useMemo(() => new Map(main.cards.map(card => [card.id, card])), [main.cards])
  const withEarnings = useMemo(() => new Set(main.performances
    .filter(row => row.raxEarned > 0 && monthDayKeyFromClaimDay(row.claimDay))
    .map(row => row.cardId)), [main.performances])
  const availableSports = SPORTS.filter(option => main.cards.some(card => card.sport === option))
  const filtered = useMemo(() => main.cards
    .filter(card => (!sport || card.sport === sport) && matchesCardSearch(search, card))
    .sort((a, b) => a.name.localeCompare(b.name) || a.season.localeCompare(b.season)), [main.cards, search, sport])
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount)
  const matchingPasses = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)
  const fixedCount = main.cards.filter(card => {
    const destination = destinations.get(card.id)
    return destination && destination !== MAIN_CLAIM_ACCOUNT
  }).length
  const eligibleCount = main.cards.filter(card => withEarnings.has(card.id) && !destinations.has(card.id)).length
  const combined = result?.plan.accounts.reduce((total, account) => ({
    before: total.before + account.before, after: total.after + account.after,
  }), { before: 0, after: 0 })

  function cancelRun() {
    workerRef.current?.terminate()
    workerRef.current = null
    setRunning(false)
  }

  function invalidateResult() {
    cancelRun()
    setResult(null)
    setNotice('')
  }

  function addAlt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = altName.trim()
    if (!name) return
    const normalized = packUsernameKey(name)
    if (!normalized || normalized === 'main' || normalized === 'main account' || normalized === packUsernameKey(main.settings.savedUsername) ||
      packAlts.some(alt => normalized === packUsernameKey(alt.username) || normalized === packUsernameKey(alt.name)) ||
      alts.some(alt => normalized === packUsernameKey(alt.name) || normalized === packUsernameKey(alt.collection.settings.savedUsername))) {
      setNotice('Use a different name for each alt.')
      return
    }
    invalidateResult()
    setManualAlts(current => [...current, { id: createId('alt'), name }])
    setAltName('')
  }

  function removeAlt(id: string) {
    invalidateResult()
    if (packAltsById.has(id)) {
      setExcludedPackAlts(current => new Set([...current, id]))
    } else {
      setManualAlts(current => current.filter(alt => alt.id !== id))
      setAltCollections(current => {
        const next = new Map(current)
        next.delete(id)
        return next
      })
    }
    setPassChoices(current => new Map([...current].filter(([, choice]) => choice !== id)))
  }

  function updateAltCollection(id: string, update: (current: ClaimTransferCollection) => ClaimTransferCollection) {
    invalidateResult()
    setAltCollections(current => new Map(current).set(id, update(current.get(id) ?? EMPTY_ALT)))
  }

  async function loadBackup(id: string, file: File) {
    try {
      const collection = readAltBackup(await file.text())
      const username = packUsernameKey(collection.settings.savedUsername)
      const packsUsername = packUsernameKey(packAltsById.get(id)?.username)
      if (username && packsUsername && username !== packsUsername) {
        setNotice('Choose a backup for this Packs account.')
        return
      }
      if (username && (username === packUsernameKey(main.settings.savedUsername) ||
        packAlts.some(alt => alt.id !== id && username === packUsernameKey(alt.username)) ||
        alts.some(alt => alt.id !== id && username === packUsernameKey(alt.collection.settings.savedUsername)))) {
        setNotice('This backup belongs to the main account or an alt already in the plan.')
        return
      }
      updateAltCollection(id, current => ({
        ...collection, settings: { ...collection.settings, proBonusEnabled: current.settings.proBonusEnabled },
      }))
    } catch {
      setNotice('Could not read that file. Choose a JSON backup exported from the tracker.')
    } finally {
      setReadingBackup(false)
    }
  }

  function choosePasses(cards: PlayerCard[], choice: string) {
    invalidateResult()
    setPassChoices(current => {
      const next = new Map(current)
      for (const card of cards) {
        if (choice) next.set(card.id, choice)
        else next.delete(card.id)
      }
      return next
    })
  }

  function run(automatic: boolean) {
    invalidateResult()
    setRunning(true)
    const request: ClaimTransferInput = { main, alts, destinations, automatic }
    try {
      const worker = new Worker(new URL('../lib/claimTransfers.worker.ts', import.meta.url), { type: 'module' })
      workerRef.current = worker
      worker.onmessage = (event: MessageEvent<ClaimTransferResult>) => {
        if (workerRef.current !== worker) return
        cancelRun()
        setResult({ plan: event.data, automatic })
        resultsRef.current?.focus()
      }
      worker.onerror = () => {
        if (workerRef.current !== worker) return
        cancelRun()
        setNotice('Could not calculate this plan. Try running it again.')
      }
      worker.postMessage(request)
    } catch {
      cancelRun()
      setNotice('Could not start the claim planner in this browser.')
    }
  }

  const planLocked = running || readingBackup

  return (
    <div className="page-stack refresh-page claim-transfers">
      <header className="section-heading claim-transfers-heading">
        <div><h1>Claim planner</h1><p>Find which passes to move to your alts to increase your combined OTD claims.</p></div>
        <Link to="/overlaps">View overlaps</Link>
      </header>

      <section className="panel">
        <div className="section-heading">
          <div><h2>Accounts</h2><p>Your saved Packs accounts are included automatically. Load a tracker backup to count an alt’s existing passes.</p></div>
          {excludedPackCount > 0 ? <button className="button" type="button" disabled={planLocked} onClick={() => {
            invalidateResult()
            setExcludedPackAlts(new Set())
          }}>Restore Packs alts ({excludedPackCount})</button> : null}
        </div>
        <div className="claim-transfer-accounts">
          <div className="claim-transfer-account">
            <div><strong>Main</strong><small>{main.cards.length} passes · Pro bonus {main.settings.proBonusEnabled ? 'on' : 'off'}</small></div>
            <Link to="/?import=1">Claim settings</Link>
          </div>
          {alts.map(alt => (
            <div className="claim-transfer-account" key={alt.id}>
              <div><strong>{alt.name}</strong><small>{packAltsById.has(alt.id) ? 'From Packs · ' : ''}{alt.collection.cards.length} existing passes in estimate</small></div>
              <label className="toggle">
                <input type="checkbox" aria-label={`Pro bonus for ${alt.name}`} disabled={planLocked}
                  checked={alt.collection.settings.proBonusEnabled} onChange={event => {
                    const proBonusEnabled = event.target.checked
                    updateAltCollection(alt.id, current => ({
                      ...current, settings: { ...current.settings, proBonusEnabled },
                    }))
                  }} /> Pro bonus
              </label>
              <label className="button">
                Load backup<input className="sr-only" type="file" accept="application/json,.json" disabled={planLocked}
                  aria-label={`Load backup for ${alt.name}`} onChange={event => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (file) {
                      setReadingBackup(true)
                      void loadBackup(alt.id, file)
                    }
                  }} />
              </label>
              <button className="button" type="button" disabled={planLocked} onClick={() => removeAlt(alt.id)} aria-label={`Remove ${alt.name}`}>Remove</button>
            </div>
          ))}
        </div>
        <form onSubmit={addAlt} className="claim-transfer-add">
          <label className="field"><span>Alt name</span><input value={altName} maxLength={60} disabled={!storageReady || planLocked}
            onChange={event => setAltName(event.target.value)} placeholder="e.g. Alt 1" /></label>
          <button className="button" type="submit" disabled={!storageReady || planLocked || !altName.trim()}>Add alt</button>
        </form>
        {notice ? <p role="alert">{notice}</p> : null}
      </section>

      <section className="panel" ref={resultsRef} tabIndex={-1} aria-labelledby="claim-transfer-results">
        <div className="section-heading">
          <div><h2 id="claim-transfer-results">Transfer plan</h2><p>{eligibleCount} passes available for auto · {fixedCount} assigned by you{protectedCount ? ` · ${protectedCount} protected by rarity` : ''}</p></div>
          <div className="button-row">
            <button className="button" type="button" onClick={() => run(false)} disabled={planLocked || fixedCount === 0}>Preview manual moves</button>
            <button className="button primary" type="button" onClick={() => run(true)} disabled={planLocked || alts.length === 0 || eligibleCount + fixedCount === 0}>Find moves automatically</button>
            {running ? <button className="button" type="button" onClick={cancelRun}>Cancel</button> : null}
          </div>
        </div>
        <div className="claim-transfer-protection">
          <label className="field"><span>Protect by rarity in auto</span><select value={rarityProtection} disabled={planLocked}
            onChange={event => {
              invalidateResult()
              setRarityProtection(event.target.value as RarityProtection)
            }}>
            <option value="Mystic">Mystic and Iconic</option>
            <option value="Iconic">Iconic only</option>
            <option value="Legendary">Legendary and higher</option>
            <option value="off">Off</option>
          </select></label>
          <p className="claim-transfer-note">Use <strong>Keep on main</strong> for other passes you value. Choose <strong>Allow in auto</strong> on a protected pass to make an exception.</p>
        </div>
        <p className="claim-transfer-note">Estimates use saved OTD earnings. The plan is a preview of moves you can make in Real.</p>
        {!result && alts.length === 0 ? <p className="empty">Add an alt to start planning moves.</p> : null}
        {running ? <p role="status">Calculating moves…</p> : null}
        {result && combined ? (
          <>
            <div className="claim-transfer-summary" aria-live="polite">
              <div><span>Combined before</span><strong>{formatRax(combined.before)} RAX</strong></div>
              <div><span>Combined after</span><strong>{formatRax(combined.after)} RAX</strong></div>
              <div><span>Net change</span><strong>{formatSignedRax(combined.after - combined.before)} RAX</strong></div>
            </div>
            <div className="table-wrap"><table>
              <thead><tr><th scope="col">Account</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Change</th></tr></thead>
              <tbody>{result.plan.accounts.map(account => <tr key={account.id}>
                <th scope="row">{account.name}</th><td>{formatRax(account.before)}</td><td>{formatRax(account.after)}</td><td>{formatSignedRax(account.after - account.before)}</td>
              </tr>)}</tbody>
            </table></div>
            {result.plan.conflicts.length > 0 ? <p role="status">Kept on main because the destination already has the same pass: {result.plan.conflicts.map(conflict => `${byCardId.get(conflict.cardId)?.name} → ${alts.find(alt => alt.id === conflict.destination)?.name}`).join(', ')}.</p> : null}
            {result.plan.moves.length ? (
              <div className="claim-transfer-moves">
                <h3>{result.plan.moves.length} {result.plan.moves.length === 1 ? 'move' : 'moves'} from main</h3>
                <div className="table-wrap"><table>
                  <thead><tr><th scope="col">Pass</th><th scope="col">Move to</th><th scope="col">Selection</th></tr></thead>
                  <tbody>{result.plan.moves.map(move => {
                    const card = byCardId.get(move.cardId)
                    if (!card) return null
                    return <tr key={move.cardId}><th scope="row">{card.name}<small>{passMeta(card)}</small></th>
                      <td>{alts.find(alt => alt.id === move.destination)?.name}</td><td>{move.fixed ? 'Manual' : 'Automatic'}</td></tr>
                  })}</tbody>
                </table></div>
              </div>
            ) : <p className="empty">{result.automatic ? 'No beneficial moves found for the available passes.' : 'No manual moves could be applied.'}</p>}
          </>
        ) : null}
      </section>

      <section className="panel">
        <div className="section-heading">
          <div><h2>Choose passes</h2><p>Include a pass in auto, keep it on main, or pick an alt for a manual move.</p></div>
        </div>
        {!storageReady ? <p role="status">Loading your collection…</p> : null}
        {storageReady && main.cards.length === 0 ? <p className="empty"><Link to="/?import=1">Add passes from Dashboard</Link> to start planning.</p> : null}
        {main.cards.length > 0 ? (
          <>
            <div className="claim-transfer-filters">
              <label className="field"><span>Search passes</span><input type="search" value={search} onChange={event => { setSearch(event.target.value); setPage(1) }} /></label>
              <label className="field"><span>Sport</span><select value={sport} onChange={event => { setSport(event.target.value); setPage(1) }}>
                <option value="">All sports</option>{availableSports.map(option => <option key={option}>{option}</option>)}
              </select></label>
              <div className="button-row">
                <button className="button" type="button" disabled={planLocked || !filtered.length} onClick={() => choosePasses(filtered, '')}>Use defaults for matches</button>
                <button className="button" type="button" disabled={planLocked || !filtered.length} onClick={() => choosePasses(filtered, MAIN_CLAIM_ACCOUNT)}>Keep matching on main</button>
              </div>
            </div>
            <p className="claim-transfer-note">{filtered.length} matching passes. Auto uses passes with saved earnings.</p>
            {matchingPasses.length ? <div className="table-wrap"><table>
              <thead><tr><th scope="col">Pass</th><th scope="col">Plan choice</th></tr></thead>
              <tbody>{matchingPasses.map(card => <tr key={card.id}>
                <th scope="row">{card.name}<small>{passMeta(card)}{withEarnings.has(card.id) ? '' : ' · No saved earnings'}</small></th>
                <td><select aria-label={`Plan choice for ${card.name} (${passMeta(card)})`} disabled={planLocked}
                  value={activeChoices.get(card.id) ?? ''} onChange={event => choosePasses([card], event.target.value)}>
                  <option value="">{protectedCardIds.has(card.id) ? 'Protected by rarity' : 'Include in auto'}</option>
                  <option value={MAIN_CLAIM_ACCOUNT}>Keep on main</option>
                  {protectedCardIds.has(card.id) || activeChoices.get(card.id) === ALLOW_AUTO ? <option value={ALLOW_AUTO}>Allow in auto</option> : null}
                  {alts.map(alt => <option key={alt.id} value={alt.id}>Move to {alt.name}</option>)}
                </select></td>
              </tr>)}</tbody>
            </table></div> : <p className="empty">No passes match these filters.</p>}
            {pageCount > 1 ? <div className="button-row claim-transfer-pagination">
              <button className="button" type="button" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous</button>
              <span>Page {currentPage} of {pageCount}</span>
              <button className="button" type="button" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>Next</button>
            </div> : null}
          </>
        ) : null}
      </section>
    </div>
  )
}

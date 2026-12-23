import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useRaxData } from '../context/RaxDataContext'
import { monthDayKeyFromClaimDay } from '../lib/claimDayKey'
import {
  MAIN_CLAIM_ACCOUNT,
  type ClaimTransferAlt,
  type ClaimTransferCollection,
  type ClaimTransferInput,
  type ClaimTransferResult,
} from '../lib/claimTransfers'
import { matchesCardSearch } from '../lib/cardSort'
import { formatRax } from '../lib/format'
import { createId } from '../lib/id'
import { packUsernameKey } from '../lib/packTracker'
import { formatSignedRax } from '../lib/removeCardAnalysis'
import { importTrackerData } from '../lib/storage'
import { SPORTS, type PlayerCard } from '../types/rax'
import './ClaimTransfersPage.css'

const PAGE_SIZE = 30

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
  const [alts, setAlts] = useState<ClaimTransferAlt[]>([])
  const [altName, setAltName] = useState('')
  const [destinations, setDestinations] = useState(new Map<string, string>())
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

  useEffect(() => {
    setResult(null)
    setRunning(false)
    return () => {
      workerRef.current?.terminate()
      workerRef.current = null
    }
  }, [main])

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
    if (normalized === 'main' || normalized === packUsernameKey(main.settings.savedUsername) ||
      alts.some(alt => normalized === packUsernameKey(alt.name))) {
      setNotice('Use a different name for each alt.')
      return
    }
    invalidateResult()
    setAlts(current => [...current, {
      id: createId('alt'), name,
      collection: { cards: [], performances: [], settings: { savedUsername: '', proBonusEnabled: false } },
    }])
    setAltName('')
  }

  function removeAlt(id: string) {
    invalidateResult()
    setAlts(current => current.filter(alt => alt.id !== id))
    setDestinations(current => new Map([...current].filter(([, destination]) => destination !== id)))
  }

  async function loadBackup(id: string, file: File) {
    try {
      const collection = readAltBackup(await file.text())
      const username = packUsernameKey(collection.settings.savedUsername)
      if (username && (username === packUsernameKey(main.settings.savedUsername) ||
        alts.some(alt => alt.id !== id && username === packUsernameKey(alt.collection.settings.savedUsername)))) {
        setNotice('This backup belongs to the main account or an alt already in the plan.')
        return
      }
      invalidateResult()
      setAlts(current => current.map(alt => alt.id === id ? {
        ...alt,
        collection: { ...collection, settings: { ...collection.settings, proBonusEnabled: alt.collection.settings.proBonusEnabled } },
      } : alt))
    } catch {
      setNotice('Could not read that file. Choose a JSON backup exported from the tracker.')
    } finally {
      setReadingBackup(false)
    }
  }

  function setPassDestinations(cards: PlayerCard[], destination: string) {
    invalidateResult()
    setDestinations(current => {
      const next = new Map(current)
      for (const card of cards) {
        if (destination) next.set(card.id, destination)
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
          <div><h2>Accounts</h2><p>Add empty alts or load their tracker backups to include passes they already own.</p></div>
        </div>
        <div className="claim-transfer-accounts">
          <div className="claim-transfer-account">
            <div><strong>Main</strong><small>{main.cards.length} passes · Pro bonus {main.settings.proBonusEnabled ? 'on' : 'off'}</small></div>
            <Link to="/?import=1">Claim settings</Link>
          </div>
          {alts.map(alt => (
            <div className="claim-transfer-account" key={alt.id}>
              <div><strong>{alt.name}</strong><small>{alt.collection.cards.length ? `${alt.collection.cards.length} existing passes` : 'Empty collection'}</small></div>
              <label className="toggle">
                <input type="checkbox" aria-label={`Pro bonus for ${alt.name}`} disabled={planLocked}
                  checked={alt.collection.settings.proBonusEnabled} onChange={event => {
                    const proBonusEnabled = event.target.checked
                    invalidateResult()
                    setAlts(current => current.map(item => item.id === alt.id ? {
                      ...item, collection: { ...item.collection, settings: { ...item.collection.settings, proBonusEnabled } },
                    } : item))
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
          <label className="field"><span>Alt name</span><input list="claim-transfer-saved-alts" value={altName} maxLength={60} disabled={!storageReady || planLocked}
            onChange={event => setAltName(event.target.value)} placeholder="e.g. Alt 1" /></label>
          <datalist id="claim-transfer-saved-alts">
            {data.packAccountTemplates?.map(template => <option key={template.id} value={template.username ? `@${template.username}` : template.name} label={template.name} />)}
          </datalist>
          <button className="button" type="submit" disabled={!storageReady || planLocked || !altName.trim()}>Add alt</button>
        </form>
        {notice ? <p role="alert">{notice}</p> : null}
      </section>

      <section className="panel" ref={resultsRef} tabIndex={-1} aria-labelledby="claim-transfer-results">
        <div className="section-heading">
          <div><h2 id="claim-transfer-results">Transfer plan</h2><p>{eligibleCount} passes available for auto · {fixedCount} assigned by you</p></div>
          <div className="button-row">
            <button className="button" type="button" onClick={() => run(false)} disabled={planLocked || fixedCount === 0}>Preview manual moves</button>
            <button className="button primary" type="button" onClick={() => run(true)} disabled={planLocked || alts.length === 0 || eligibleCount + fixedCount === 0}>Find moves automatically</button>
            {running ? <button className="button" type="button" onClick={cancelRun}>Cancel</button> : null}
          </div>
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
                <button className="button" type="button" disabled={planLocked || !filtered.length} onClick={() => setPassDestinations(filtered, '')}>Include matching in auto</button>
                <button className="button" type="button" disabled={planLocked || !filtered.length} onClick={() => setPassDestinations(filtered, MAIN_CLAIM_ACCOUNT)}>Keep matching on main</button>
              </div>
            </div>
            <p className="claim-transfer-note">{filtered.length} matching passes. Auto uses passes with saved earnings.</p>
            {matchingPasses.length ? <div className="table-wrap"><table>
              <thead><tr><th scope="col">Pass</th><th scope="col">Plan choice</th></tr></thead>
              <tbody>{matchingPasses.map(card => <tr key={card.id}>
                <th scope="row">{card.name}<small>{passMeta(card)}{withEarnings.has(card.id) ? '' : ' · No saved earnings'}</small></th>
                <td><select aria-label={`Plan choice for ${card.name} (${passMeta(card)})`} disabled={planLocked}
                  value={destinations.get(card.id) ?? ''} onChange={event => setPassDestinations([card], event.target.value)}>
                  <option value="">Include in auto</option><option value={MAIN_CLAIM_ACCOUNT}>Keep on main</option>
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

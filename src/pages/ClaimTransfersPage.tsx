import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import ClaimSportChecklist from '../components/ClaimSportChecklist'
import ClaimTransferOverview, { claimPassMeta } from '../components/ClaimTransferOverview'
import { useRaxData } from '../context/RaxDataContext'
import { claimMainPassKey } from '../lib/claimMainPasses'
import { claimAccountsFromPacks } from '../lib/claimPackAccounts'
import { monthDayKeyFromClaimDay } from '../lib/claimDayKey'
import {
  isClaimTransferEligible,
  MAIN_CLAIM_ACCOUNT,
  type ClaimTransferAlt,
  type ClaimTransferCollection,
  type ClaimTransferInput,
  type ClaimTransferResult,
} from '../lib/claimTransfers'
import { matchesCardSearch } from '../lib/cardSort'
import { createId } from '../lib/id'
import { packUsernameKey } from '../lib/packTracker'
import { importTrackerData } from '../lib/storage'
import { SPORTS, type PlayerCard, type Sport } from '../types/rax'
import './ClaimTransfersPage.css'

const PAGE_SIZE = 30
const ALLOW_AUTO = 'allow-auto'

const EMPTY_ALT: ClaimTransferCollection = {
  cards: [], performances: [], settings: { savedUsername: '', proBonusEnabled: false },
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
  const { data, storageReady, setClaimMainPasses } = useRaxData()
  const [manualAlts, setManualAlts] = useState<Pick<ClaimTransferAlt, 'id' | 'name'>[]>([])
  const [excludedPackAlts, setExcludedPackAlts] = useState<ReadonlySet<string>>(new Set())
  const [altCollections, setAltCollections] = useState<ReadonlyMap<string, ClaimTransferCollection>>(new Map())
  const [altName, setAltName] = useState('')
  const [passChoices, setPassChoices] = useState(new Map<string, string>())
  const [selectedAction, setSelectedAction] = useState(MAIN_CLAIM_ACCOUNT)
  const [lossBudgetInput, setLossBudgetInput] = useState('0')
  const [autoSports, setAutoSports] = useState<ReadonlySet<Sport> | null>(null)
  const [search, setSearch] = useState('')
  const [filterSports, setFilterSports] = useState<ReadonlySet<Sport> | null>(null)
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
  const altNames = useMemo(() => new Map(alts.map(alt => [alt.id, alt.name])), [alts])
  const actionAlt = altNames.get(selectedAction)
  const action = selectedAction === ALLOW_AUTO || actionAlt ? selectedAction : MAIN_CLAIM_ACCOUNT
  const iconicCards = useMemo(() => main.cards.filter(isClaimTransferEligible), [main.cards])
  const iconicIds = useMemo(() => new Set(iconicCards.map(card => card.id)), [iconicCards])
  const savedKeeps = useMemo(() => new Set(iconicCards
    .filter(card => data.claimMainPasses?.[claimMainPassKey(card)] === true)
    .map(card => card.id)), [iconicCards, data.claimMainPasses])
  const temporaryChoices = useMemo(() => new Map([...passChoices].filter(([id, choice]) =>
    iconicIds.has(id) && (choice === ALLOW_AUTO ? savedKeeps.has(id) : altNames.has(choice)),
  )), [altNames, iconicIds, passChoices, savedKeeps])
  const destinations = useMemo(() => {
    const assignments = new Map<string, string>()
    for (const { id } of iconicCards) {
      const choice = temporaryChoices.get(id)
      if (!choice && savedKeeps.has(id)) assignments.set(id, MAIN_CLAIM_ACCOUNT)
      else if (choice && choice !== ALLOW_AUTO) assignments.set(id, choice)
    }
    return assignments
  }, [iconicCards, savedKeeps, temporaryChoices])
  const excludedPackCount = packAlts.filter(alt => excludedPackAlts.has(alt.id)).length

  useEffect(() => {
    setResult(null)
    setRunning(false)
    return () => {
      workerRef.current?.terminate()
      workerRef.current = null
    }
  }, [main, alts, savedKeeps])

  const byCardId = useMemo(() => new Map(main.cards.map(card => [card.id, card])), [main.cards])
  const withEarnings = useMemo(() => new Set(main.performances
    .filter(row => row.raxEarned > 0 && monthDayKeyFromClaimDay(row.claimDay))
    .map(row => row.cardId)), [main.performances])
  const availableSports = SPORTS.filter(option => iconicCards.some(card => card.sport === option))
  const filtered = useMemo(() => iconicCards
    .filter(card => (!filterSports || filterSports.has(card.sport)) && matchesCardSearch(search, card))
    .sort((a, b) => a.name.localeCompare(b.name) || a.season.localeCompare(b.season)), [iconicCards, search, filterSports])
  const actionableMatches = action === ALLOW_AUTO ? filtered.filter(card => savedKeeps.has(card.id)) : filtered
  const checkedForAction = (id: string) => action === MAIN_CLAIM_ACCOUNT ? savedKeeps.has(id) : temporaryChoices.get(id) === action
  const hasCheckedMatches = actionableMatches.some(card => checkedForAction(card.id))
  const hasUncheckedMatches = actionableMatches.some(card => !checkedForAction(card.id))
  const keepNeedsReset = action === MAIN_CLAIM_ACCOUNT && actionableMatches.some(card => temporaryChoices.has(card.id))
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount)
  const matchingPasses = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)
  const fixedCount = [...temporaryChoices.values()].filter(choice => choice !== ALLOW_AUTO).length
  const eligibleCount = iconicCards.filter(card =>
    (!autoSports || autoSports.has(card.sport)) && withEarnings.has(card.id) && !destinations.has(card.id),
  ).length
  const mainLossBudget = Number(lossBudgetInput)
  const budgetIsValid = Number.isSafeInteger(mainLossBudget) && mainLossBudget >= 0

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
    setSelectedAction(current => current === id ? MAIN_CLAIM_ACCOUNT : current)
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

  function applyPassAction(cards: PlayerCard[], checked: boolean) {
    invalidateResult()
    if (action === MAIN_CLAIM_ACCOUNT) setClaimMainPasses(cards.map(card => card.id), checked)
    setPassChoices(current => {
      const next = new Map(current)
      for (const card of cards) {
        if (action !== MAIN_CLAIM_ACCOUNT && checked) next.set(card.id, action)
        else if ((action === MAIN_CLAIM_ACCOUNT && checked) || next.get(card.id) === action ||
          (action === MAIN_CLAIM_ACCOUNT && next.get(card.id) === ALLOW_AUTO)) next.delete(card.id)
      }
      return next
    })
  }

  function run(automatic: boolean) {
    if (automatic && !budgetIsValid) return
    invalidateResult()
    setRunning(true)
    const request: ClaimTransferInput = {
      main, alts, destinations, automatic, mainLossBudget, autoSports: autoSports ? [...autoSports] : undefined,
    }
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
        <div><h1>Claim planner</h1><p>Move surplus Iconic player passes to alts within your Main RAX loss budget.</p></div>
        <div className="button-row">
          <a className="button" href="#claim-transfer-choices">Choose Iconics</a>
          <Link to="/overlaps">View overlaps</Link>
        </div>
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
          <div><h2 id="claim-transfer-results">Transfer plan</h2><p>{eligibleCount} Iconics available for auto · {fixedCount} assigned by you</p></div>
          <div className="button-row">
            <button className="button" type="button" onClick={() => run(false)} disabled={planLocked || fixedCount === 0}>Preview manual moves</button>
            <button className="button primary" type="button" onClick={() => run(true)} disabled={planLocked || !budgetIsValid || alts.length === 0 || eligibleCount + fixedCount === 0}>Find moves automatically</button>
            {running ? <button className="button" type="button" onClick={cancelRun}>Cancel</button> : null}
          </div>
        </div>
        <div className="claim-transfer-auto-options">
          <ClaimSportChecklist label="Sports for auto" sports={availableSports} selected={autoSports} disabled={planLocked} onChange={selected => {
            invalidateResult()
            setAutoSports(selected)
          }} />
          <label className="field"><span>Max Main RAX loss</span><input type="number" min="0" step="1" placeholder="0"
            value={lossBudgetInput} disabled={planLocked} aria-invalid={!budgetIsValid} onChange={event => {
              invalidateResult()
              setLossBudgetInput(event.target.value)
            }} /></label>
        </div>
        <p className="claim-transfer-note">Auto compares plans by combined net gain and prefers less Main loss on ties. Manual picks count toward the limit. At 0 RAX, auto protects Main’s claims, including Pro.</p>
        {!budgetIsValid ? <p role="alert">Enter a whole number of RAX, zero or higher.</p> : null}
        {!result && alts.length === 0 ? <p className="empty">Add an alt to start planning moves.</p> : null}
        {running ? <p role="status">Calculating moves…</p> : null}
        {result ? <ClaimTransferOverview plan={result.plan} automatic={result.automatic} mainLossBudget={mainLossBudget} cardsById={byCardId} /> : null}
      </section>

      <section className="panel" id="claim-transfer-choices">
        <div className="section-heading">
          <div><h2>Choose Iconics</h2><p>Pick an action once, then check passes or apply it to all matches. Keeps are saved with your collection.</p></div>
        </div>
        {!storageReady ? <p role="status">Loading your collection…</p> : null}
        {storageReady && iconicCards.length === 0 ? <p className="empty">There are no eligible Iconic player passes in your collection. <Link to="/?import=1">Open collection import</Link></p> : null}
        {iconicCards.length > 0 ? (
          <>
            <div className="claim-transfer-filters">
              <label className="field"><span>Search Iconics</span><input type="search" value={search} onChange={event => { setSearch(event.target.value); setPage(1) }} /></label>
              <label className="field"><span>Pass action</span><select value={action} disabled={planLocked || !storageReady} onChange={event => setSelectedAction(event.target.value)}>
                <option value={MAIN_CLAIM_ACCOUNT}>Keep on main</option>
                <option value={ALLOW_AUTO} disabled={savedKeeps.size === 0}>Allow saved keeps in auto for this plan</option>
                {alts.map(alt => <option key={alt.id} value={alt.id}>Move to {alt.name}</option>)}
              </select></label>
            </div>
            <ClaimSportChecklist label="Sports in list" sports={availableSports} selected={filterSports} onChange={selected => { setFilterSports(selected); setPage(1) }} />
            <div className="claim-transfer-bulk">
              <p className="claim-transfer-note">{filtered.length} {filtered.length === 1 ? 'match' : 'matches'} · {savedKeeps.size} saved to keep on main</p>
              <div className="button-row">
                <button className="button" type="button" disabled={planLocked || !storageReady || !(hasUncheckedMatches || keepNeedsReset)}
                  onClick={() => applyPassAction(actionableMatches, true)}>
                  {action === MAIN_CLAIM_ACCOUNT ? 'Keep all matches' : action === ALLOW_AUTO ? 'Allow matching keeps' : 'Assign all matches'}
                </button>
                <button className="button" type="button" disabled={planLocked || !storageReady || !hasCheckedMatches}
                  onClick={() => applyPassAction(actionableMatches, false)}>
                  {action === MAIN_CLAIM_ACCOUNT ? 'Clear matching keeps' : action === ALLOW_AUTO ? 'Clear matching exceptions' : 'Clear matching assignments'}
                </button>
              </div>
            </div>
            {matchingPasses.length ? <ul className="claim-transfer-choices">
              {matchingPasses.map(card => {
                const temporary = temporaryChoices.get(card.id)
                const saved = savedKeeps.has(card.id)
                const status = temporary === ALLOW_AUTO ? 'Allowed in auto for this plan'
                  : temporary ? `Move to ${altNames.get(temporary)}` : saved ? 'Kept on main' : ''
                const label = actionAlt ? `Move ${card.name} to ${actionAlt}`
                  : action === ALLOW_AUTO ? `Allow ${card.name} in auto for this plan` : `Keep ${card.name} on main`
                return (
                  <li key={card.id}>
                    <label className="claim-transfer-choice">
                      <input type="checkbox" aria-label={label} checked={checkedForAction(card.id)}
                        disabled={planLocked || !storageReady || (action === ALLOW_AUTO && !saved)}
                        onChange={event => applyPassAction([card], event.target.checked)} />
                      <span><strong>{card.name}</strong><small>{claimPassMeta(card)}{withEarnings.has(card.id) ? '' : ' · No saved earnings'}</small></span>
                      {status ? <span className="claim-transfer-choice-status">{status}</span> : null}
                    </label>
                  </li>
                )
              })}
            </ul> : <p className="empty">No Iconics match these filters.</p>}
            <div className="claim-transfer-list-footer">
              {pageCount > 1 ? <div className="button-row">
                <button className="button" type="button" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous</button>
                <span>Page {currentPage} of {pageCount}</span>
                <button className="button" type="button" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>Next</button>
              </div> : null}
              <a href="#claim-transfer-results">View transfer plan</a>
            </div>
          </>
        ) : null}
      </section>
    </div>
  )
}

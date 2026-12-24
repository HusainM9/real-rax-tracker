import { MAIN_CLAIM_ACCOUNT, type ClaimTransferResult } from '../lib/claimTransfers'
import { formatRax } from '../lib/format'
import { formatSignedRax } from '../lib/removeCardAnalysis'
import type { PlayerCard } from '../types/rax'

type OverviewProps = {
  plan: ClaimTransferResult
  automatic: boolean
  mainLossBudget: number
  cardsById: ReadonlyMap<string, PlayerCard>
}

export function claimPassMeta(card: PlayerCard) {
  return [card.sport, card.season, card.rarityLabel].filter(Boolean).join(' · ')
}

export default function ClaimTransferOverview({ plan, automatic, mainLossBudget, cardsById }: OverviewProps) {
  const combined = plan.accounts.reduce((total, account) => ({
    before: total.before + account.before, after: total.after + account.after,
  }), { before: 0, after: 0 })
  const main = plan.accounts.find(account => account.id === MAIN_CLAIM_ACCOUNT)!
  const mainLoss = Math.max(0, Math.round(main.before) - Math.round(main.after))
  const overlapBefore = plan.mainSports.reduce((sum, sport) => sum + sport.before.overlap, 0)
  const overlapAfter = plan.mainSports.reduce((sum, sport) => sum + sport.after.overlap, 0)
  const accountNames = new Map(plan.accounts.map(account => [account.id, account.name]))
  const automaticByAlt = new Map<string, string[]>()
  const manual = plan.moves.filter(move => move.fixed)
  for (const move of plan.moves) {
    if (move.fixed) continue
    const cards = automaticByAlt.get(move.destination) ?? []
    cards.push(move.cardId)
    automaticByAlt.set(move.destination, cards)
  }

  return (
    <>
      {Math.round(plan.manualMainLoss) > 0 ? <p className="sale-negative" role="status">Your manual moves reduce Main’s projected claims by {formatRax(plan.manualMainLoss)} RAX.</p> : null}
      <div className="claim-transfer-summary" aria-live="polite">
        <div><span>Main RAX loss</span><strong>{formatRax(mainLoss)} RAX</strong>{automatic ? <span>{formatRax(mainLossBudget)} RAX budget</span> : null}</div>
        <div><span>Main overlap after</span><strong>{formatRax(overlapAfter)} RAX</strong><span>{formatRax(overlapBefore)} RAX before</span></div>
        <div><span>Combined before</span><strong>{formatRax(combined.before)} RAX</strong></div>
        <div><span>Combined after</span><strong>{formatRax(combined.after)} RAX</strong><span>{formatSignedRax(combined.after - combined.before)} RAX net</span></div>
      </div>
      {automatic && plan.lowerBudget ? <p className="claim-transfer-note">
        At a {formatRax(plan.lowerBudget.budget)} RAX limit, net gain is {formatSignedRax(plan.lowerBudget.netGain)} RAX.{' '}
        {formatRax(mainLoss - plan.lowerBudget.mainLoss)} more RAX from Main adds {formatSignedRax(combined.after - combined.before - plan.lowerBudget.netGain)} RAX net.
      </p> : null}
      <div className="table-wrap"><table aria-label="Claimable RAX by account">
        <thead><tr><th scope="col">Account</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Change</th></tr></thead>
        <tbody>{plan.accounts.map(account => <tr key={account.id}>
          <th scope="row">{account.name}</th><td>{formatRax(account.before)}</td><td>{formatRax(account.after)}</td><td>{formatSignedRax(account.after - account.before)}</td>
        </tr>)}</tbody>
      </table></div>
      {plan.conflicts.length > 0 ? <p role="status">Some passes stay on Main because their destinations already have them. {plan.conflicts.map(conflict => `${cardsById.get(conflict.cardId)?.name} → ${accountNames.get(conflict.destination)}`).join(', ')}.</p> : null}
      {plan.moves.length ? (
        <div className="claim-transfer-moves">
          <h3>{plan.moves.length} {plan.moves.length === 1 ? 'move' : 'moves'} from main</h3>
          {automaticByAlt.size > 0 ? <section className="claim-transfer-auto-results" aria-label="Automatic moves by alt">
            <h4>Automatic moves by alt</h4>
            <div className="claim-transfer-alt-results">
              {plan.accounts.map(account => {
                const cardIds = automaticByAlt.get(account.id)
                if (!cardIds) return null
                return <section className="claim-transfer-alt-result" key={account.id} aria-label={`Automatic moves to ${account.name}`}>
                  <h5>{account.name}</h5>
                  <p>{cardIds.length} {cardIds.length === 1 ? 'pass' : 'passes'} · {formatSignedRax(account.after - account.before)} RAX for this alt</p>
                  <ul>{cardIds.map(id => {
                    const card = cardsById.get(id)
                    return card ? <li key={id}><strong>{card.name}</strong><small>{claimPassMeta(card)}</small></li> : null
                  })}</ul>
                </section>
              })}
            </div>
          </section> : null}
          {manual.length > 0 ? <section className="claim-transfer-manual-results">
            <h4>Manual moves ({manual.length})</h4>
            <div className="table-wrap"><table aria-label="Manual moves">
              <thead><tr><th scope="col">Pass</th><th scope="col">Move to</th></tr></thead>
              <tbody>{manual.map(move => {
                const card = cardsById.get(move.cardId)
                if (!card) return null
                return <tr key={move.cardId}><th scope="row">{card.name}<small>{claimPassMeta(card)}</small></th><td>{accountNames.get(move.destination)}</td></tr>
              })}</tbody>
            </table></div>
          </section> : null}
        </div>
      ) : null}
      {automatic && automaticByAlt.size === 0 ? <p className="empty">{plan.manualMainLoss > mainLossBudget
        ? 'Your manual picks exceed the Main RAX loss budget. Adjust those picks or raise the budget to run auto.'
        : 'No more moves improve combined claims within the Main RAX loss budget.'}</p> : null}
      {!automatic && plan.moves.length === 0 ? <p className="empty">No manual moves could be applied.</p> : null}
      {plan.mainSports.length ? <section className="claim-transfer-sport-results">
        <h3>Main RAX by sport</h3>
        <p className="claim-transfer-note">Before → after. Unclaimed RAX is the overlap left after Pro.</p>
        <div className="table-wrap"><table aria-label="Main RAX by sport before and after">
          <thead><tr><th scope="col">Sport</th><th scope="col">Guaranteed</th><th scope="col">Pro bonus</th><th scope="col">Unclaimed</th></tr></thead>
          <tbody>{plan.mainSports.map(({ sport, before, after }) => <tr key={sport}>
            <th scope="row">{sport}</th>
            <td>{formatRax(before.guaranteed)} → {formatRax(after.guaranteed)}</td>
            <td>{formatRax(before.pro)} → {formatRax(after.pro)}</td>
            <td>{formatRax(before.overlap)} → {formatRax(after.overlap)}</td>
          </tr>)}</tbody>
        </table></div>
      </section> : null}
    </>
  )
}

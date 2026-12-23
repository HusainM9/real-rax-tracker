import type { Sport } from '../types/rax'

type ChecklistProps = {
  label: string
  sports: readonly Sport[]
  selected: ReadonlySet<Sport> | null
  onChange: (selected: ReadonlySet<Sport> | null) => void
  disabled?: boolean
}

export default function ClaimSportChecklist({ label, sports, selected, onChange, disabled }: ChecklistProps) {
  const allSelected = sports.every(sport => !selected || selected.has(sport))
  const partiallySelected = !allSelected && sports.some(sport => selected?.has(sport))
  return (
    <fieldset className="claim-transfer-sports" disabled={disabled || sports.length === 0}>
      <legend>{label}</legend>
      <div className="claim-transfer-sport-options">
        <label><input type="checkbox" checked={allSelected} ref={input => { if (input) input.indeterminate = partiallySelected }}
          onChange={event => onChange(event.target.checked ? null : new Set())} /> All sports</label>
        {sports.map(sport => <label key={sport}>
          <input type="checkbox" checked={!selected || selected.has(sport)} onChange={event => {
            const next = new Set(selected ?? sports)
            if (event.target.checked) next.add(sport)
            else next.delete(sport)
            onChange(sports.every(option => next.has(option)) ? null : next)
          }} /> {sport}
        </label>)}
      </div>
    </fieldset>
  )
}

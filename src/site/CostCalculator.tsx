'use client'
import { useState, useSyncExternalStore } from 'react'
import { estimate } from './cost'
import type { CostRow } from './data'
import { Fact } from './Fact'
import { money } from './rules'
import { text } from './text'

const t = text.calculator
const never = () => () => undefined

// Runs only in the browser, on the figures the page was given. Nothing here sends or stores what is chosen:
// no form submit, no request, no storage.
export function CostCalculator({ figures }: { figures: CostRow[] }) {
  const [area, setArea] = useState('dublin')
  const [chosen, setType] = useState<string>()
  const [insurance, setInsurance] = useState(false)
  // Chosen before the scripts are ready, or put back by the browser (autocomplete), a choice would show and not count.
  const ready = useSyncExternalStore(never, () => true, () => false)
  // Until somebody chooses: the first kind of room that has a figure, so that the first total does not miss the rent.
  const accommodationType = chosen ?? Object.keys(t.accommodations).find((type) => figures.some((f) => f.area === area && f.category === 'rent' && f.accommodationType === type)) ?? 'shared_room'
  const result = estimate(figures, { area, accommodationType, insurance })
  return (
    <div>
      <fieldset disabled={!ready}>
        <legend>{t.title}</legend>
        <p>
          <label>
            {t.area}{' '}
            <select style={{ maxWidth: '100%' }} autoComplete="off" value={area} onChange={(e) => setArea(e.target.value)}>
              {Object.entries(t.areas).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
        </p>
        <p>
          <label>
            {t.accommodation}{' '}
            <select style={{ maxWidth: '100%' }} autoComplete="off" value={accommodationType} onChange={(e) => setType(e.target.value)}>
              {Object.entries(t.accommodations).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
        </p>
        <p>
          <label>
            <input type="checkbox" autoComplete="off" checked={insurance} onChange={(e) => setInsurance(e.target.checked)} /> {t.insurance}
          </label>
        </p>
      </fieldset>
      <div role="region" aria-label={t.title} tabIndex={0} style={{ overflowX: 'auto' }}>
      <table>
        <caption>{t.perMonth}</caption>
        <thead>
          <tr>
            <th scope="col">{t.title}</th>
            <th scope="col">{t.perMonth}</th>
            <th scope="col">{text.source}</th>
          </tr>
        </thead>
        <tbody>
          {result.lines.map((l, i) => (
            <tr key={`${l.category}-${i}`}>
              <th scope="row">{t.categories[l.category] ?? l.category}</th>
              <td>{l.figure ? money(l.monthlyCents!) : t.missing}</td>
              <td>{l.figure ? <Fact key={l.figure.id} meta={l.figure} /> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <p aria-live="polite">
        {result.monthlyCents === null || result.yearlyCents === null ? (
          t.noFigures
        ) : (
          <span>
            <strong>{t.total}:</strong>{' '}
            {/* One text in one element: a browser that translates the page takes loose texts away from React. */}
            <span>{`${money(result.monthlyCents)} ${t.perMonth}, ${money(result.yearlyCents)} ${t.perYear}.${result.incomplete ? ` ${t.incomplete}` : ''}`}</span>
          </span>
        )}
      </p>
      <p>{t.estimate}</p>
    </div>
  )
}

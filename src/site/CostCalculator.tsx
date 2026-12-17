'use client'
import { useState } from 'react'
import { estimate } from './cost'
import type { CostRow } from './data'
import { Fact } from './Fact'
import { money } from './rules'
import { text } from './text'

const t = text.calculator

// Runs only in the browser, on the figures the page was given. Nothing here sends or stores what is chosen:
// no form submit, no request, no storage.
export function CostCalculator({ figures }: { figures: CostRow[] }) {
  const [area, setArea] = useState('dublin')
  const [accommodationType, setType] = useState('shared_room')
  const [insurance, setInsurance] = useState(false)
  const result = estimate(figures, { area, accommodationType, insurance })
  return (
    <div>
      <fieldset>
        <legend>{t.title}</legend>
        <p>
          <label>
            {t.area}{' '}
            <select style={{ maxWidth: '100%' }} value={area} onChange={(e) => setArea(e.target.value)}>
              {Object.entries(t.areas).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
        </p>
        <p>
          <label>
            {t.accommodation}{' '}
            <select style={{ maxWidth: '100%' }} value={accommodationType} onChange={(e) => setType(e.target.value)}>
              {Object.entries(t.accommodations).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
        </p>
        <p>
          <label>
            <input type="checkbox" checked={insurance} onChange={(e) => setInsurance(e.target.checked)} /> {t.insurance}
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
              <td>{l.figure ? <Fact meta={l.figure} /> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <p aria-live="polite">
        {result.monthlyCents === null || result.yearlyCents === null ? (
          t.noFigures
        ) : (
          <>
            <strong>{t.total}:</strong> {money(result.monthlyCents)} {t.perMonth}, {money(result.yearlyCents)} {t.perYear}. {result.incomplete ? t.incomplete : ''}
          </>
        )}
      </p>
      <p>{t.estimate}</p>
    </div>
  )
}

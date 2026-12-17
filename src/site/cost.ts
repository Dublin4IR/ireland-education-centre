import type { CostRow } from './data'

// The calculator's arithmetic, in the browser and in tests. It adds only figures that exist: a missing one is
// reported, never counted as zero or filled in (L1-09).
export type Choice = { area: string; accommodationType: string; insurance: boolean }
export type Line = { category: string; figure: CostRow | null; monthlyCents: number | null; yearlyCents: number | null }

// Exact whole cents for a year (weeks are 52 a year, months 12): nothing is rounded here, so a total cannot drift.
export const yearly = (f: Pick<CostRow, 'amountCents' | 'period'>): number => (f.period === 'month' ? f.amountCents * 12 : f.period === 'week' ? f.amountCents * 52 : f.amountCents)
// A figure per month, rounded: for showing one line. Totals never add these up.
export const monthly = (f: Pick<CostRow, 'amountCents' | 'period'>): number =>
  f.period === 'month' ? f.amountCents : f.period === 'week' ? Math.round((f.amountCents * 52) / 12) : Math.round(f.amountCents / 12)

const REQUIRED = ['rent', 'food', 'transport', 'utilities', 'phone']
// Two figures for one thing: the one checked most recently.
const newest = (figures: CostRow[]): CostRow | null => [...figures].sort((a, b) => (b.checkedOn ?? '').localeCompare(a.checkedOn ?? ''))[0] ?? null
const line = (category: string, figure: CostRow | null): Line => ({ category, figure, monthlyCents: figure ? monthly(figure) : null, yearlyCents: figure ? yearly(figure) : null })

export const estimate = (figures: CostRow[], c: Choice) => {
  const here = figures.filter((f) => f.area === c.area)
  const lines: Line[] = [
    ...[...REQUIRED, ...(c.insurance ? ['insurance'] : [])].map((category) =>
      line(category, newest(here.filter((f) => f.category === category && (category !== 'rent' || f.accommodationType === c.accommodationType)))),
    ),
    // "Other" is not one thing: every figure of that category is its own cost, listed and added.
    ...here.filter((f) => f.category === 'other').map((f) => line('other', f)),
  ]
  const found = lines.filter((l) => l.yearlyCents !== null)
  // The year is the exact sum; the month is that sum divided and rounded once, at the end. With no figure at all there is no total.
  const yearlyCents = found.length ? found.reduce((sum, l) => sum + l.yearlyCents!, 0) : null
  return {
    lines,
    yearlyCents,
    monthlyCents: yearlyCents === null ? null : Math.round(yearlyCents / 12),
    incomplete: lines.some((l) => l.figure === null),
  }
}

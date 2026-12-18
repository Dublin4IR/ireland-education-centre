import axe from 'axe-core'
import { Window } from 'happy-dom'

// M5: axe-core with the named WCAG 2.0, 2.1 and 2.2 level A and AA rules plus best practice, on one page's HTML in happy-dom.
// Colour contrast needs real layout and the designs; the <title> is put in the head by Next, not by a page render.
export const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']

export type Problem = { id: string; where: string }
export const run = async (html: string) => {
  const window = new Window()
  window.document.write(html)
  const g = globalThis as Record<string, unknown>
  const saved = { window: g.window, document: g.document }
  Object.assign(g, { window, document: window.document })
  try {
    // Colour contrast needs real layout and the designs; the <title> is put in the head by Next, not by a page render.
    const r = await axe.run(window.document.documentElement as never, { runOnly: { type: 'tag', values: TAGS }, rules: { 'color-contrast': { enabled: false }, 'document-title': { enabled: false } } })
    return {
      violations: r.violations.map((v): Problem => ({ id: v.id, where: v.nodes.map((n) => n.html.slice(0, 80)).join(' | ') })),
      incomplete: r.incomplete.map((v) => v.id),
      passed: r.passes.map((v) => v.id),
    }
  } finally {
    Object.assign(g, saved)
    await window.happyDOM.close()
  }
}

import axe from 'axe-core'
import { Window } from 'happy-dom'

// Runs axe-core on a page's HTML in happy-dom and returns the problems it found, one line each.
// Colour contrast needs real layout and design, which come later (D-165), so that rule is off. The <title> is put in
// the head by Next from each page's metadata, which a render of the page alone does not run: checked on the running site.
export const a11yProblems = async (html: string): Promise<string[]> => {
  const window = new Window()
  window.document.write(html)
  const g = globalThis as Record<string, unknown>
  const saved = { window: g.window, document: g.document }
  Object.assign(g, { window, document: window.document })
  try {
    const { violations } = await axe.run(window.document.documentElement as never, { rules: { 'color-contrast': { enabled: false }, 'document-title': { enabled: false } } })
    return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 80)).join(' | ')}`)
  } finally {
    Object.assign(g, saved)
    await window.happyDOM.close()
  }
}

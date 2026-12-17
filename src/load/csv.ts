// Minimal CSV reader (RFC 4180): quotes, doubled quotes, commas and line breaks inside quotes, CRLF, a leading BOM.
// Returns one record per spreadsheet row, the heading first, so record n is spreadsheet row n+1. Blank lines are
// kept as records ([''] ) for that reason; the caller skips them. A line break inside quotes is not a new row.
export const parseCsv = (input: string): string[][] => {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let closed = false // just after a closing quote: only a comma or a line end may follow
  let touched = false
  const fail = (what: string) => {
    throw Object.assign(new Error(`Row ${rows.length + 1}: ${what}`), { row: rows.length + 1 })
  }
  const endRow = () => {
    rows.push(touched ? [...row, cell] : [''])
    row = []
    cell = ''
    touched = false
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') {
        cell += '"'
        i++
      } else {
        quoted = false
        closed = true
      }
    } else if (closed && c !== ',' && c !== '\n' && c !== '\r') {
      fail('text after a closing quote. Put the whole cell inside the quotes, or double any quote inside it ("").')
    } else if (c === '"' && cell === '') {
      quoted = true
      touched = true
    } else if (c === ',') {
      row.push(cell)
      cell = ''
      touched = true
      closed = false
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      closed = false
      endRow()
    } else {
      cell += c
      touched = true
    }
  }
  if (quoted) fail('a quoted cell is never closed (missing closing ").')
  if (touched) endRow()
  return rows
}

// Fatal on bytes that are not UTF-8 (a Windows-1252 export), so "Café" never becomes "Caf" plus a replacement mark.
export const decodeUtf8 = (bytes: Uint8Array): string => {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error('This file is not saved as UTF-8 (accented letters would break). In your spreadsheet program choose Save As or Export, then "CSV UTF-8".')
  }
}

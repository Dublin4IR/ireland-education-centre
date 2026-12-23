import { readFileSync } from 'node:fs'
import { SourceMap } from 'node:module'

// The built place of an error, from Sentry or the Vercel logs, to our own file and line (RUNBOOK "Error reports"):
//   node scripts/place.ts .next/server/chunks/ssr/_1act3eokgkkp6._.js:10:82542
// Needs `npm run build` of the same commit: the same code always builds the same file names.
const [, file, line, column] = /^(.+):(\d+):(\d+)$/.exec(process.argv[2] ?? '') ?? []
if (!file) throw new Error('usage: node scripts/place.ts <file>:<line>:<column>')
const place = new SourceMap(JSON.parse(readFileSync(`${file}.map`, 'utf8'))).findOrigin(Number(line), Number(column))
console.log('fileName' in place ? `${decodeURIComponent(place.fileName).replace(/^(\.\.\/)+/, '')}:${place.lineNumber}` : 'nothing of ours there')

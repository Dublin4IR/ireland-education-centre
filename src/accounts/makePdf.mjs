// Run by exportPdf.ts as its own process: some rare letter mixes abort Typst, and that takes the whole process with it.
import { NodeCompiler } from '@myriaddreamin/typst-ts-node-compiler'
import path from 'node:path'
import { stdin, stdout } from 'node:process'
import { json } from 'node:stream/consumers'

const { template, data } = await json(stdin)
// The workspace is the fonts folder, which is public anyway, so a template can reach nothing else.
const fonts = path.join(import.meta.dirname, 'fonts')
const typst = NodeCompiler.create({ workspace: fonts, fontArgs: [{ fontPaths: [fonts] }] })
stdout.write(typst.pdf({ mainFileContent: template, inputs: { data: JSON.stringify(data) } }))

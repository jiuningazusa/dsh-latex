// Test double for `latex`: writes a DVI placeholder, or a fatal log when asked.
import { writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
if (args.includes('--version')) {
  process.stdout.write('pdfTeX 3.141592653-2.6-1.40.26 (fake)\n')
  process.exit(0)
}
const source = args.find((arg) => arg.endsWith('.tex')) ?? 'formula.tex'
if (process.env.FAKE_LATEX_FAIL === '1') {
  writeFileSync('formula.log', 'This is pdfTeX\n! Undefined control sequence.\nl.7 $\\frac{a}{$\n')
  process.exit(1)
}
writeFileSync('formula.dvi', Buffer.from([0xf7, 0x02, 0x00, 0x00]))
writeFileSync('formula.log', `fake run for ${source}\n`)
process.exit(0)

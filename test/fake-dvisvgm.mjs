// Test double for `dvisvgm`: writes a dvisvgm-shaped SVG (pt sizes, black fills).
import { writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
if (args.includes('--version')) {
  process.stdout.write('dvisvgm 3.4.2 (fake)\n')
  process.exit(0)
}
const out = args[args.indexOf('-o') + 1] ?? 'formula.svg'
const svg = [
  "<svg xmlns='http://www.w3.org/2000/svg' width='100.4pt' height='36.2pt' viewBox='0 0 100.4 36.2'>",
  "<g id='page1' fill='#000000' transform='translate(0,36.2) scale(0.1,-0.1)'>",
  "<path d='M10 10 L90 90'/>",
  "<path d='M10 90 L90 10' fill='black'/>",
  '</g></svg>',
].join('')
writeFileSync(out, svg)
process.exit(0)

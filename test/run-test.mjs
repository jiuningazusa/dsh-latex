// End-to-end check of the `latex` tool without a real TeX installation:
// the native driver is exercised through test doubles, and every other path is
// asserted by its observable outcome (engine tag, fallback reason, cleanup).
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { apply } from '../index.js'
import { toWslPath, normalizeTexSvg } from '../engines.js'

const here = import.meta.dirname
const node = process.execPath
const fakeLatex = [node, path.join(here, 'fake-latex.mjs')]
const fakeDvisvgm = [node, path.join(here, 'fake-dvisvgm.mjs')]

function load(config) {
  let tool
  const ctx = {
    effect(fn) {
      return fn()
    },
    tools: {
      register(definition) {
        tool = definition
        return () => {}
      },
    },
    get(name) {
      return name === 'systemPrompt' ? { section: () => () => {} } : undefined
    },
  }
  apply(ctx, config)
  return tool
}

const exec = { agent: { session: { header: { cwd: path.join(here, 'sandbox') } } } }

// 1. native driver through test doubles
{
  const tool = load({ engine: 'tex', outputDir: 'out', tex: { driver: 'native', latex: fakeLatex, dvisvgm: fakeDvisvgm, workDir: 'work' } })
  const value = await tool.execute({ latex: '$$\\frac{a}{b}$$', theme: 'paper' }, exec)
  assert.equal(value.engine, 'tex')
  assert.equal(value.latex, '\\frac{a}{b}')
  const expectedWidth = Math.round((100.4 + (8 / (96 / 72)) * 2) * (96 / 72) * 100) / 100
  assert.ok(Math.abs(value.width - expectedWidth) < 0.02, `width ${value.width} vs ${expectedWidth}`)
  const svg = readFileSync(value.path, 'utf8')
  assert.match(svg, /width="\d+(\.\d+)?"/)
  assert.match(svg, /fill="#1b1b1b"/)
  assert.match(svg, /<rect /)
  assert.equal(svg.includes('#000000'), false)
  assert.equal(svg.includes('black'), false)
  const work = path.join(here, 'sandbox', 'work')
  assert.equal(existsSync(work) ? readdirSync(work).length : 0, 0, 'runtime directory must be cleaned up')
  console.log('PASS native driver via doubles:', value.width + 'x' + value.height, 'engine=' + value.engine)
}

// 2. declared backend that cannot run → MathJax fallback with a reason
{
  const tool = load({ engine: 'tex', outputDir: 'out', tex: { driver: 'native', latex: 'no-such-latex-binary', dvisvgm: fakeDvisvgm } })
  const value = await tool.execute({ latex: 'x^2' }, exec)
  assert.equal(value.engine, 'mathjax')
  assert.ok(value.fallback.length > 0)
  console.log('PASS fallback:', value.fallback.slice(0, 90))
}

// 3. failing TeX run → MathJax fallback
{
  process.env.FAKE_LATEX_FAIL = '1'
  const tool = load({ engine: 'tex', outputDir: 'out', tex: { driver: 'native', latex: fakeLatex, dvisvgm: fakeDvisvgm } })
  const value = await tool.execute({ latex: 'y^2 + 1' }, exec)
  assert.equal(value.engine, 'mathjax')
  assert.match(value.fallback, /latex failed: Undefined control sequence/u)
  delete process.env.FAKE_LATEX_FAIL
  console.log('PASS failing TeX falls back:', value.fallback.slice(0, 70))
}

// 4. default auto configuration on this machine (TeX blocked) → MathJax, no throw
{
  const tool = load({})
  const value = await tool.execute({ latex: 'a^2+b^2=c^2' }, exec)
  assert.equal(value.engine, 'mathjax')
  assert.ok(typeof value.fallback === 'string')
  console.log('PASS auto on this machine:', value.fallback.split(';')[0].slice(0, 100))
}

// 5. path mapping + SVG normalization edge cases
assert.equal(toWslPath('D:\\project\\IPYT pysic\\x'), '/mnt/d/project/IPYT pysic/x')
assert.equal(toWslPath('relative/path'), null)
{
  const out = normalizeTexSvg("<svg width='10pt' height='5pt' viewBox='0 0 10 5'><path fill='#000'/></svg>", { theme: 'dark', padding: 0 })
  assert.equal(out.width, Math.round((10 * 96 / 72) * 100) / 100)
  assert.match(out.svg, /fill="#e8eaed"/)
  assert.equal(out.svg.includes('<rect'), false)
  console.log('PASS normalization + wsl path mapping')
}

console.log('ALL CHECKS PASSED')

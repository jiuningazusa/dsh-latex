// TeX -> standalone SVG, rendered by MathJax's TeX engine (pure JavaScript).
//
// The machine's TeX Live binaries are blocked by Smart App Control, so this
// module never spawns a process: it typesets with MathJax and emits one
// self-contained SVG file per formula (fonts as vector outlines, no external
// references), which the conversation displays through its local-image route.

import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { mathjax } = require('mathjax-full/js/mathjax.js')
const { TeX } = require('mathjax-full/js/input/tex.js')
const { SVG } = require('mathjax-full/js/output/svg.js')
const { liteAdaptor } = require('mathjax-full/js/adaptors/liteAdaptor.js')
const { RegisterHTMLHandler } = require('mathjax-full/js/handlers/html.js')
const { AllPackages } = require('mathjax-full/js/input/tex/AllPackages.js')

/** Ink and paper for one rendering theme; `paper: null` means a transparent background. */
export const THEMES = {
  paper: { ink: '#1b1b1b', paper: '#ffffff' },
  dark: { ink: '#e8eaed', paper: null },
  transparent: { ink: '#1b1b1b', paper: null },
}

let cached

function runtime() {
  if (cached !== undefined) return cached
  const adaptor = liteAdaptor()
  RegisterHTMLHandler(adaptor)
  // A single bad macro should fail the call instead of rendering a red box the
  // model mistakes for success; `renderFormula` detects `mjx-merror` and throws.
  const input = new TeX({ packages: AllPackages, processEscapes: true })
  const output = new SVG({ fontCache: 'none' })
  const document = mathjax.document('', { InputJax: input, OutputJax: output })
  cached = { adaptor, document }
  return cached
}

/** Remove `$…$`, `$$…$$`, `\[…\]`, `\(…\)` wrappers and a fenced code block. */
export function normalizeTex(source) {
  let text = String(source ?? '').trim()
  const fence = /^```(?:latex|tex|math)?\s*\n([\s\S]*?)\n```$/u.exec(text)
  if (fence !== null) text = fence[1].trim()
  const pairs = [['$$', '$$'], ['\\[', '\\]'], ['\\(', '\\)'], ['$', '$']]
  for (const [open, close] of pairs) {
    if (text.length > open.length + close.length && text.startsWith(open) && text.endsWith(close)) {
      text = text.slice(open.length, text.length - close.length).trim()
      break
    }
  }
  return text
}

function pixel(value) {
  return Math.round(value * 100) / 100
}

/**
 * Typeset one TeX expression into a standalone SVG document.
 * @param options - TeX source and rendering choices.
 * @returns the SVG markup plus its pixel dimensions.
 */
export function renderFormula({ tex, display = true, fontSize = 22, padding = 8, maxWidth = 900, theme = 'paper', ink, paper, scale = 1 }) {
  const palette = THEMES[theme] ?? THEMES.paper
  const inkColor = ink ?? palette.ink
  const paperColor = paper ?? palette.paper
  const em = Math.min(96, Math.max(10, Number(fontSize) || 22))
  const { adaptor, document } = runtime()
  const node = document.convert(tex, { display, em, ex: em * 0.442, containerWidth: Math.max(240, Number(maxWidth) || 900) })
  const html = adaptor.outerHTML(node)
  const open = html.indexOf('<svg')
  const close = html.lastIndexOf('</svg>')
  if (open < 0 || close < 0) throw new Error('MathJax produced no SVG output')
  let markup = html.slice(open, close + 6)
  if (markup.includes('mjx-merror') || markup.includes('data-mjx-error')) {
    const message = /data-mjx-error="([^"]*)"/u.exec(markup)?.[1] ?? 'TeX parse error'
    throw new Error(`LaTeX error in "${tex}": ${message.replace(/&quot;/g, '"').replace(/&amp;/g, '&')}`)
  }
  const viewBox = /viewBox="([^"]+)"/u.exec(markup)
  if (viewBox === null) throw new Error('MathJax SVG output has no viewBox')
  const [x, y, width, height] = viewBox[1].trim().split(/[\s,]+/u).map(Number)
  const unit = em / 1000
  const pad = Math.max(0, Number(padding) || 0) / unit
  const box = { x: x - pad, y: y - pad, width: width + pad * 2, height: height + pad * 2 }
  const factor = Number.isFinite(Number(scale)) && Number(scale) > 0 ? Math.min(8, Number(scale)) : 1
  const px = { width: pixel(box.width * unit * factor), height: pixel(box.height * unit * factor) }
  const label = tex.replace(/\s+/gu, ' ').slice(0, 160).replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/"/gu, '&quot;')
  const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${px.width}" height="${px.height}" viewBox="${pixel(box.x)} ${pixel(box.y)} ${pixel(box.width)} ${pixel(box.height)}" role="img" aria-label="LaTeX: ${label}">`
  const body = markup.slice(markup.indexOf('>') + 1)
  const background = paperColor === null || paperColor === undefined
    ? ''
    : `<rect x="${pixel(box.x)}" y="${pixel(box.y)}" width="${pixel(box.width)}" height="${pixel(box.height)}" fill="${paperColor}"/>`
  const svg = `${head}${background}${body}`.replaceAll('currentColor', inkColor)
  return { svg, width: px.width, height: px.height }
}

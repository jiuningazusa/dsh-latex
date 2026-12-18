// External TeX backends for the `latex` tool.
//
// Two drivers produce the same artifact (one standalone SVG per formula):
//   native — `latex` + `dvisvgm` on the Windows PATH;
//   wsl    — the same tools inside the default WSL distribution (`wsl -e bash -lc`).
//
// `engine: auto` probes native, then WSL, then falls back to MathJax. Nothing
// here assumes a distribution exists: an unreachable backend reports a reason
// and the caller keeps working with MathJax.

import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'

import { THEMES } from './render.js'

const PROBE_TTL_MS = 60_000
const probes = new Map()

/** Decode a Windows console stream that may be UTF-16LE (wsl.exe, dism.exe). */
function decodeConsole(buffer) {
  let zeros = 0
  const sample = Math.min(buffer.length, 400)
  for (let index = 1; index < sample; index += 2) {
    if (buffer[index] === 0) zeros += 1
  }
  return buffer.length > 8 && zeros > sample / 8 ? buffer.toString('utf16le') : buffer.toString('utf8')
}

/** Run one command without a shell, capturing bounded output. */
function run(command, args, { cwd, timeoutMs = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(command, args, { cwd, windowsHide: true, shell: false })
    } catch (error) {
      reject(error)
      return
    }
    const stdout = []
    const stderr = []
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* already gone */
      }
      reject(new Error(`${command} timed out after ${timeoutMs} ms`))
    }, timeoutMs)
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < 64) stdout.push(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 64) stderr.push(chunk)
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({
        code,
        stdout: decodeConsole(Buffer.concat(stdout)).slice(0, 20_000),
        stderr: decodeConsole(Buffer.concat(stderr)).slice(0, 20_000),
      })
    })
  })
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`
}

/** Map a Windows drive path onto its WSL `/mnt/<drive>/…` form. */
export function toWslPath(winPath) {
  const match = /^([A-Za-z]):[\\/](.*)$/u.exec(winPath)
  if (match === null) return null
  return `/mnt/${match[1].toLowerCase()}/${match[2].replaceAll('\\', '/')}`
}

const PREAMBLE = [
  '\\usepackage[T1]{fontenc}',
  '\\usepackage{amsmath,amssymb,amsfonts}',
  '\\usepackage{esint}',
  '\\usepackage{color}',
]

/** Accept `"latex"` or `["C:\\path\\latex.exe", ...fixedArgs]` as one command. */
export function commandOf(spec, fallback) {
  if (Array.isArray(spec) && spec.length > 0) {
    return { file: String(spec[0]), args: spec.slice(1).map(String) }
  }
  if (typeof spec === 'string' && spec.trim().length > 0) return { file: spec.trim(), args: [] }
  return { file: fallback, args: [] }
}

function labelOf(spec) {
  return commandOf(spec, '').file
}

/** Wrap formula source in the smallest article that typesets it on one page. */
export function texDocument({ tex, display = true, fontSize = 22, preamble = [] }) {
  const points = Math.min(48, Math.max(8, Math.round((Number(fontSize) || 22) * 0.75)))
  const body = display ? `\\displaystyle ${tex}` : tex
  const extra = Array.isArray(preamble) ? preamble.map((line) => String(line)).filter((line) => line.trim().length > 0) : []
  return [
    `\\documentclass[${points}pt]{article}`,
    ...PREAMBLE,
    ...extra,
    '\\pagestyle{empty}',
    '\\begin{document}',
    '\\noindent$' + body + '$',
    '\\end{document}',
    '',
  ].join('\n')
}

/** Read the first real TeX error out of a LaTeX log. */
function texError(log) {
  const lines = log.split(/\r?\n/u)
  const line = lines.find((entry) => entry.startsWith('! '))
  return line === undefined ? log.slice(-400).trim() : line.slice(2).trim()
}

/** Scale a dvisvgm `pt`-based SVG into an explicit pixel box, themed and padded. */
export function normalizeTexSvg(svg, { theme = 'paper', ink, paper, padding = 8, scale = 1 } = {}) {
  const palette = THEMES[theme] ?? THEMES.paper
  const inkColor = ink ?? palette.ink
  const paperColor = paper ?? palette.paper
  const open = /<svg\b[^>]*>/u.exec(svg)
  if (open === null) throw new Error('TeX produced an SVG without a root element')
  const openTag = open[0]
  const attribute = (name) => new RegExp(`${name}\\s*=\\s*['"]([^'"]+)['"]`, 'u').exec(openTag)?.[1]
  const width = attribute('width') ?? ''
  const height = attribute('height') ?? ''
  const viewBox = attribute('viewBox')
  const ptPerUnit = /pt$/u.test(width) || /pt$/u.test(height) ? 96 / 72 : 1
  let box
  if (viewBox !== undefined) {
    const [x, y, w, h] = viewBox.trim().split(/[\s,]+/u).map(Number)
    box = { x, y, width: w, height: h }
  } else {
    const w = Number.parseFloat(width)
    const h = Number.parseFloat(height)
    if (!Number.isFinite(w) || !Number.isFinite(h)) throw new Error('TeX produced an SVG without a usable size')
    box = { x: 0, y: 0, width: w, height: h }
  }
  const pad = Math.max(0, Number(padding) || 0) / ptPerUnit
  const padded = { x: box.x - pad, y: box.y - pad, width: box.width + pad * 2, height: box.height + pad * 2 }
  const factor = Number.isFinite(Number(scale)) && Number(scale) > 0 ? Math.min(8, Number(scale)) : 1
  const px = {
    width: Math.round(padded.width * ptPerUnit * factor * 100) / 100,
    height: Math.round(padded.height * ptPerUnit * factor * 100) / 100,
  }
  const round = (value) => Math.round(value * 100) / 100
  const head = openTag
    .replace(/\swidth\s*=\s*['"][^'"]*['"]/u, '')
    .replace(/\sheight\s*=\s*['"][^'"]*['"]/u, '')
    .replace(/\sviewBox\s*=\s*['"][^'"]*['"]/u, '')
    .replace(/\s*fill\s*=\s*['"][^'"]*['"]/u, '')
    .replace(/>$/u, ` width="${px.width}" height="${px.height}" viewBox="${round(padded.x)} ${round(padded.y)} ${round(padded.width)} ${round(padded.height)}" fill="${inkColor}">`)
  const background = paperColor === null || paperColor === undefined
    ? ''
    : `<rect x="${round(padded.x)}" y="${round(padded.y)}" width="${round(padded.width)}" height="${round(padded.height)}" fill="${paperColor}"/>`
  const body = svg.slice(open.index + openTag.length)
    .replaceAll('#000000', inkColor)
    .replaceAll('#000', inkColor)
    .replaceAll('black', inkColor)
  return { svg: `${head}${background}${body}`, width: px.width, height: px.height }
}

async function probe(key, check) {
  const cached = probes.get(key)
  if (cached !== undefined && Date.now() - cached.at < PROBE_TTL_MS) return cached.result
  let result
  try {
    result = await check()
  } catch (error) {
    result = { ok: false, reason: error?.message ?? String(error) }
  }
  probes.set(key, { at: Date.now(), result })
  return result
}

/** Human label for a process exit code, naming Windows code-integrity refusals. */
function exitLabel(code) {
  if (code === null || code === undefined) return 'unknown'
  if (code > 255 || code < 0) {
    const hex = `0x${(code >>> 0).toString(16).toUpperCase()}`
    return `${hex} — Windows refused to start it (code-integrity policy such as Smart App Control blocks unsigned builds)`
  }
  return String(code)
}

/** Probe the Windows PATH for a working latex + dvisvgm pair. */
export function probeNative(tex) {
  return probe(`native:${labelOf(tex.latex)}:${labelOf(tex.dvisvgm)}`, async () => {
    const latexCommand = commandOf(tex.latex, 'latex')
    const svgCommand = commandOf(tex.dvisvgm, 'dvisvgm')
    const latex = await run(latexCommand.file, [...latexCommand.args, '--version'], { timeoutMs: 8_000 })
    if (latex.code !== 0) return { ok: false, reason: `${latexCommand.file} is not runnable (exit ${exitLabel(latex.code)}${latex.stderr.trim() ? `: ${latex.stderr.trim().slice(0, 200)}` : ''})` }
    const dvisvgm = await run(svgCommand.file, [...svgCommand.args, '--version'], { timeoutMs: 8_000 })
    if (dvisvgm.code !== 0) return { ok: false, reason: `${svgCommand.file} is not runnable (exit ${exitLabel(dvisvgm.code)})` }
    return { ok: true, driver: 'native', version: latex.stdout.split('\n')[0].trim() }
  })
}

/** Probe the default WSL distribution for latex + dvisvgm. */
export function probeWsl(tex) {
  const latexCommand = commandOf(tex.latex, 'latex')
  const svgCommand = commandOf(tex.dvisvgm, 'dvisvgm')
  return probe(`wsl:${tex.distro}:${latexCommand.file}:${svgCommand.file}`, async () => {
    const script = `command -v ${shellQuote(latexCommand.file)} >/dev/null 2>&1 && command -v ${shellQuote(svgCommand.file)} >/dev/null 2>&1 && ${shellQuote(latexCommand.file)} --version | head -n 1`
    const args = tex.distro.length > 0 ? ['-d', tex.distro, '-e', 'bash', '-lc', script] : ['-e', 'bash', '-lc', script]
    const result = await run('wsl', args, { timeoutMs: 15_000 })
    if (result.code !== 0) {
      // wsl.exe answers in the system language; a localized refusal is always
      // the same fact, so report that fact instead of a half-decoded sentence.
      const first = (result.stderr || result.stdout).trim().split('\n')[0] ?? ''
      if (/[^\x00-\x7F]/u.test(first)) {
        return { ok: false, reason: 'WSL is not installed or its default distribution has no TeX (run `wsl --install`)' }
      }
      const detail = first.replace(/\s+/gu, ' ').trim()
      return { ok: false, reason: detail.length >= 8 ? `WSL has no usable TeX (${detail.slice(0, 160)})` : 'WSL is not installed or its default distribution has no TeX (run `wsl --install`)' }
    }
    return { ok: true, driver: 'wsl', version: result.stdout.trim().split('\n')[0] }
  })
}

/**
 * Decide which backend renders this call.
 * @returns `{ mode: 'tex', driver }`, or `{ mode: 'mathjax', reason }`.
 */
export async function selectEngine(engine, tex) {
  if (engine === 'mathjax') return { mode: 'mathjax', reason: 'configured' }
  const order = tex.driver === 'native' ? ['native'] : tex.driver === 'wsl' ? ['wsl'] : ['native', 'wsl']
  const reasons = []
  for (const driver of order) {
    const result = driver === 'native' ? await probeNative(tex) : await probeWsl(tex)
    if (result.ok) return { mode: 'tex', driver: result.driver, version: result.version }
    reasons.push(result.reason)
  }
  return { mode: 'mathjax', reason: reasons.join('; ') }
}

async function compileNative({ directory, tex, display, fontSize, preamble, command, timeoutMs }) {
  await writeFile(path.join(directory, 'formula.tex'), texDocument({ tex, display, fontSize, preamble }), 'utf8')
  const latex = commandOf(command.latex, 'latex')
  const svg = commandOf(command.dvisvgm, 'dvisvgm')
  const latexRun = await run(latex.file, [...latex.args, '-interaction=nonstopmode', '-halt-on-error', 'formula.tex'], { cwd: directory, timeoutMs })
  if (latexRun.code !== 0) {
    let log = ''
    try {
      log = await readFile(path.join(directory, 'formula.log'), 'utf8')
    } catch {
      log = latexRun.stdout + latexRun.stderr
    }
    throw new Error(`latex failed: ${texError(log)}`)
  }
  const svgRun = await run(svg.file, [...svg.args, '--no-fonts', '--exact-bbox', '--page=1', '-o', 'formula.svg', 'formula.dvi'], { cwd: directory, timeoutMs })
  if (svgRun.code !== 0) throw new Error(`dvisvgm failed: ${(svgRun.stderr || svgRun.stdout).trim().slice(0, 300)}`)
  return readFile(path.join(directory, 'formula.svg'), 'utf8')
}

async function compileWsl({ directory, tex, display, fontSize, preamble, command, distro, timeoutMs }) {
  await writeFile(path.join(directory, 'formula.tex'), texDocument({ tex, display, fontSize, preamble }), 'utf8')
  const wslDir = toWslPath(directory)
  if (wslDir === null) throw new Error(`cannot map "${directory}" into WSL`)
  const latex = commandOf(command.latex, 'latex')
  const svg = commandOf(command.dvisvgm, 'dvisvgm')
  const latexLine = [latex.file, ...latex.args].map(shellQuote).join(' ')
  const svgLine = [svg.file, ...svg.args].map(shellQuote).join(' ')
  const script = [
    `cd ${shellQuote(wslDir)}`,
    `${latexLine} -interaction=nonstopmode -halt-on-error formula.tex`,
    `${svgLine} --no-fonts --exact-bbox --page=1 -o formula.svg formula.dvi`,
  ].join(' && ')
  const args = distro.length > 0 ? ['-d', distro, '-e', 'bash', '-lc', script] : ['-e', 'bash', '-lc', script]
  const result = await run('wsl', args, { timeoutMs })
  if (result.code !== 0) {
    let log = ''
    try {
      log = await readFile(path.join(directory, 'formula.log'), 'utf8')
    } catch {
      log = result.stdout + result.stderr
    }
    throw new Error(`WSL TeX failed: ${texError(log)}`)
  }
  return readFile(path.join(directory, 'formula.svg'), 'utf8')
}

/**
 * Render one formula through an external TeX toolchain.
 * @returns the normalized SVG plus its pixel size.
 */
export async function renderWithTex({ driver, tex, display, fontSize, padding, theme, preamble, texConfig, scale = 1 }) {
  await mkdir(texConfig.workDir, { recursive: true })
  const directory = path.join(texConfig.workDir, `run-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`)
  await mkdir(directory, { recursive: true })
  const command = { latex: texConfig.latex, dvisvgm: texConfig.dvisvgm }
  const options = { directory, tex, display, fontSize, preamble, command, distro: texConfig.distro, timeoutMs: texConfig.timeoutMs }
  try {
    const raw = driver === 'wsl' ? await compileWsl(options) : await compileNative(options)
    const normalized = normalizeTexSvg(raw, { theme, padding, scale })
    return { ...normalized, driver }
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

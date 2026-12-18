// `@local/dsh-latex` — typeset LaTeX formulas for the conversation.
//
// One tool (`latex`) turns TeX math into a standalone SVG beside the workspace
// and returns a ready-to-paste Markdown image. A prompt section keeps the model
// using it for every formula, so what the reader sees is a real LaTeX formula
// rather than raw TeX.

import { createHash } from 'node:crypto'
import { mkdir, writeFile, stat } from 'node:fs/promises'
import path from 'node:path'

import { normalizeTex, renderFormula, THEMES } from './render.js'
import { renderWithTex, selectEngine } from './engines.js'

export const name = '@local/dsh-latex'
export const inject = ['tools']

const DEFAULTS = {
  outputDir: 'latex/formulas',
  theme: 'paper',
  fontSize: 22,
  padding: 8,
  maxWidth: 900,
  engine: 'auto',
  prompt: 'both',
  scale: 1.75,
  attachImages: true,
  imageLink: false,
  tex: {
    driver: 'auto',
    latex: 'latex',
    dvisvgm: 'dvisvgm',
    distro: '',
    timeoutMs: 60_000,
    preamble: [],
    workDir: '.latex-work',
  },
}

const PROMPT_TAIL = `- Options: \`display\` (true by default), \`theme\` (\`paper\` = dark ink on white, \`dark\` = light ink on transparent for the dark UI, \`transparent\` = dark ink on transparent), \`font_size\`, \`padding\`.
- Identical TeX plus options returns the same cached file, so re-rendering is cheap; still, render each formula once per reply.
- Slide/deck/PPT or designed-document work: emit only the image and omit the \`$$…$$\` block unless the user asks for the source.
- This is a math typesetter, not a document compiler: it accepts formula source and AMS-TeX constructs (\`\\frac\`, \`\\begin{aligned}\`, \`\\text\`, \`\\newcommand\`, \`\\begin{pmatrix}\`), not \`\\documentclass\` documents.`

const PROMPT_BOTH = `### Formulas: typeset them with the \`latex\` tool
Every mathematical formula in a reply must be BOTH written as TeX in the reply text AND typeset by the \`latex\` tool. Call the tool with the TeX source, then show the formula itself plus the image it returns — a reply that shows only the image is wrong, because the reader must be able to read and copy the TeX.
- The chat does not typeset inline \`$…$\`; \`$$…$$\` renders only as a standalone block. Keep the TeX source as text and use the image to guarantee the typeset form.
- Inline formula in a sentence: keep the TeX inline (\`$…$\`) at that position, then put the returned image Markdown immediately after it.
- Display formula: write the \`$$…$$\` block first (copyable source), then the image Markdown on the next line. Never emit the image without its corresponding \`$$…$$\` block.
` + PROMPT_TAIL

const PROMPT_IMAGE = `### Formulas: typeset them with the \`latex\` tool
Every mathematical formula in a reply must be typeset by the \`latex\` tool: call it with the TeX source and embed the \`markdown\` field it returns. The conversation renders local SVG images inline, so the reader sees the formula even though the chat does not typeset inline \`$…$\`.
- The image replaces the formula text: do not also write the formula as raw \`$…$\` or \`$$…$$\`, and do not print TeX source unless the user explicitly asks for it.
- Inline formula in a sentence: put the returned image Markdown inline at that exact position.
- Display formula: put the image on its own line.
` + PROMPT_TAIL

const PROMPT_OFF = `### Formulas: typeset only on request
Do not typeset formulas or attach formula images in ordinary replies. Write the TeX directly instead: \`$$…$$\` for a display formula, \`$…$\` inline.
- Call the \`latex\` tool only when the user explicitly asks for a typeset formula, an image, a screenshot of the formula, or a printable file.
` + PROMPT_TAIL

/** Which prompt variant to register: 'both' keeps the TeX text beside the image, 'image' replaces it, no images at all when attach is false. */
function promptFor(mode, attach = true) {
  if (attach === false) return PROMPT_OFF
  return mode === 'image' ? PROMPT_IMAGE : PROMPT_BOTH
}

function positive(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : fallback
}

function workspaceOf(exec) {
  const cwd = exec?.agent?.session?.header?.cwd
  return typeof cwd === 'string' && cwd.length > 0 ? cwd : process.cwd()
}

function slug(tex) {
  const words = tex
    .replace(/\\[a-zA-Z]+/gu, ' ')
    .replace(/[^a-zA-Z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .toLowerCase()
    .slice(0, 40)
  return words.length > 0 ? words : 'formula'
}

function markdownPath(file) {
  return file.split(path.sep).join('/')
}

/** Merge the `tex` block and resolve its paths against the session workspace. */
function texSettingsOf(config, cwd) {
  const raw = config.tex ?? {}
  const text = (value, fallback) => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback)
  const command = (value, fallback) =>
    typeof value === 'string' && value.trim().length > 0
      ? value.trim()
      : Array.isArray(value) && value.length > 0
        ? value.map(String)
        : fallback
  const workDir = text(raw.workDir, DEFAULTS.tex.workDir)
  return {
    driver: ['auto', 'native', 'wsl'].includes(raw.driver) ? raw.driver : 'auto',
    latex: command(raw.latex, DEFAULTS.tex.latex),
    dvisvgm: command(raw.dvisvgm, DEFAULTS.tex.dvisvgm),
    distro: text(raw.distro, ''),
    timeoutMs: Math.min(300_000, Math.max(5_000, Number(raw.timeoutMs) || DEFAULTS.tex.timeoutMs)),
    preamble: Array.isArray(raw.preamble) ? raw.preamble.map(String) : [],
    workDir: path.isAbsolute(workDir) ? workDir : path.resolve(cwd, workDir),
  }
}

export function apply(ctx, rawConfig) {
  const supplied = rawConfig ?? {}
  const config = {
    ...DEFAULTS,
    ...supplied,
    tex: { ...DEFAULTS.tex, ...(supplied.tex ?? {}) },
  }
  const engineSetting = ['auto', 'tex', 'mathjax'].includes(config.engine) ? config.engine : 'auto'
  const promptMode = config.prompt === 'image' ? 'image' : 'both'
  const attachImages = config.attachImages !== false
  const imageLink = config.imageLink === true

  ctx.effect(
    () =>
      ctx.tools.register({
        name: 'latex',
        description:
          'Typeset a LaTeX math formula and save it as an SVG image next to the workspace; the conversation displays it inline. Returns an absolute path and a ready Markdown image (`markdown`) to paste into the reply. Use it for every formula you show — inline `$…$` is not rendered by the chat. Accepts formula source (`$…$`, `$$…$$`, `\\[…\\]` wrappers are stripped) and AMS-TeX constructs; it does not compile `\\documentclass` documents. Renders with a real TeX toolchain (latex + dvisvgm, including WSL) when one is reachable and falls back to MathJax otherwise; the result names the engine used. Identical input returns the cached file.',
        parameters: {
          type: 'object',
          properties: {
            latex: {
              type: 'string',
              description: 'TeX math source, for example "\\frac{a^2+b^2}{c^2} = 1" or "\\begin{aligned} ... \\end{aligned}".',
            },
            display: {
              type: 'boolean',
              description: 'Display style (default true). Pass false for an inline-style formula that sits inside a sentence.',
            },
            theme: {
              type: 'string',
              enum: Object.keys(THEMES),
              description: 'Color scheme: paper (dark ink on white, default), dark (light ink on transparent), transparent.',
            },
            font_size: {
              type: 'integer',
              description: 'Ink size in pixels, 10–96; defaults to the plugin setting.',
            },
            padding: {
              type: 'number',
              description: 'Blank margin around the formula in pixels, 0–64; defaults to the plugin setting.',
            },
            output_dir: {
              type: 'string',
              description: 'Directory for the SVG; relative paths resolve against the session working directory.',
            },
            scale: {
              type: 'number',
              description: 'Render scale for the image (1 = native, default from the plugin setting). Raise it to make the formula bigger; the output stays vector, so it stays sharp.',
            },
          },
          required: ['latex'],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: true,
            properties: {
              latex: { type: 'string', description: 'Normalized TeX source actually rendered.' },
              path: { type: 'string', description: 'Absolute path of the SVG file.' },
              markdown: { type: 'string', description: 'Markdown image ready to paste into the reply.' },
              width: { type: 'number', description: 'Rendered width in pixels.' },
              height: { type: 'number', description: 'Rendered height in pixels.' },
              theme: { type: 'string', description: 'Theme used for this rendering.' },
              engine: { type: 'string', description: 'Typesetter that produced the file: `tex` or `mathjax`.' },
              fallback: { type: 'string', description: 'Why TeX could not be used, when the MathJax fallback ran.' },
              cached: { type: 'boolean', description: 'True when the file already existed for this exact input.' },
            },
          },
          render: (_args, value) => [
            {
              type: 'text',
              text: [
                `LaTeX rendered (${value.width}x${value.height}px, ${value.theme}, ${value.engine}${value.cached === true ? ', cached' : ''}): ${value.path}`,
                ...(value.fallback ? [`TeX backend unavailable, used MathJax: ${value.fallback}`] : []),
                `Paste this image after the formula: ${value.markdown}`,
              ].join('\n'),
            },
          ],
        },
        isConcurrencySafe: () => true,
        presentCall(args) {
          const tex = typeof args?.latex === 'string' ? args.latex : ''
          return {
            card: 'generic',
            title: `LaTeX ${tex.replace(/\s+/gu, ' ').slice(0, 80)}`,
            kind: 'other',
          }
        },
        async execute(args, exec) {
          const tex = normalizeTex(args.latex)
          if (tex.length === 0) throw new Error('latex is empty: pass the TeX source of the formula')
          const theme = typeof args.theme === 'string' && args.theme in THEMES ? args.theme : (config.theme in THEMES ? config.theme : 'paper')
          const fontSize = Math.min(96, Math.max(10, positive(args.font_size, positive(config.fontSize, 22))))
          const padding = Math.min(64, Math.max(0, Number.isFinite(Number(args.padding)) ? Number(args.padding) : positive(config.padding, 8)))
          const display = args.display !== false
          const scale = Math.min(8, Math.max(0.5, Number.isFinite(Number(args.scale)) ? Number(args.scale) : positive(config.scale, 1.75)))
          const cwd = workspaceOf(exec)
          const texSettings = texSettingsOf(config, cwd)

          let engine = 'mathjax'
          let fallback = ''
          let rendered = null
          if (engineSetting !== 'mathjax') {
            const chosen = await selectEngine(engineSetting, texSettings)
            if (chosen.mode === 'tex') {
              try {
                rendered = await renderWithTex({
                  driver: chosen.driver,
                  tex,
                  display,
                  fontSize,
                  padding,
                  theme,
                  preamble: texSettings.preamble,
                  texConfig: texSettings,
                  scale,
                })
                engine = 'tex'
              } catch (error) {
                fallback = error?.message ?? String(error)
              }
            } else {
              fallback = chosen.reason ?? ''
            }
          }
          if (rendered === null) {
            rendered = renderFormula({ tex, display, fontSize, padding, maxWidth: positive(config.maxWidth, 900), theme, scale })
          }

          const requested = typeof args.output_dir === 'string' && args.output_dir.trim().length > 0 ? args.output_dir.trim() : config.outputDir
          const directory = path.isAbsolute(requested) ? requested : path.resolve(cwd, requested)
          await mkdir(directory, { recursive: true })
          const digest = createHash('sha256').update(JSON.stringify([tex, display, fontSize, padding, theme, engine, scale])).digest('hex').slice(0, 12)
          const file = path.join(directory, `${slug(tex)}-${digest}.svg`)
          let cached = true
          try {
            await stat(file)
          } catch {
            cached = false
            await writeFile(file, rendered.svg, 'utf8')
          }
          return {
            latex: tex,
            path: file,
            markdown: imageLink
              ? `[![LaTeX formula](<${markdownPath(file)}>)](<${markdownPath(file)}>)`
              : `![LaTeX formula](<${markdownPath(file)}>)`,
            width: rendered.width,
            height: rendered.height,
            theme,
            engine,
            ...(fallback.length > 0 && engine === 'mathjax' ? { fallback } : {}),
            cached,
          }
        },
      }),
    'latex: tool',
  )

  const prompts = ctx.get('systemPrompt')
  if (prompts === undefined) return
  ctx.effect(
    () => prompts.section({ name: 'tool:latex', order: 122, text: promptFor(promptMode, attachImages) }),
    'latex: prompt section',
  )
}

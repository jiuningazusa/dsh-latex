# DSH LaTeX

A LaTeX formula plugin for [DeepSeek Harness](https://github.com/deepseek-ai): a `latex` tool, an optional system-prompt rule, and a click-to-zoom viewer for formula images.

## Features

- **Tool `latex`** — typesets TeX math and writes a standalone SVG beside the workspace, returning an absolute path plus ready-to-paste Markdown image syntax. The conversation renders local SVG files inline.
- **Prompt section `tool:latex`** — keeps formula output consistent across conversations: formula source plus image by default (`prompt: both`), or image only (`prompt: image`); `attachImages: false` limits images to explicit requests.
- **Engines** — uses a real TeX toolchain when available, falls back to MathJax when not.
- **Click-to-zoom** — clicking a formula image opens a full-screen overlay with mouse-wheel zoom, drag-to-pan, `−` / `+` / reset buttons, and Esc / click-outside to close (client half of the plugin).
- **Caching** — identical TeX + options reuse the same SVG file.

## Installation (DeepSeek Harness)

Clone the repository anywhere on disk, then install the directory as a bundle in the current DSH profile:

```
D:\path\to\dsh-latex
```

In the DSH plugin manager use **install bundle** with the repository directory as target (or via the plugin manager tool: `install_bundle` with the absolute package directory). The client half is loaded after refreshing the DSH window (Ctrl+R) or restarting DSH.

The package name is `@local/dsh-latex`. Keep the checkout in place: DSH installs local bundles as links.

## Engines

`engine: auto` (default) probes in this order and uses the first toolchain that works:

1. **`tex` / `native`** — `latex` + `dvisvgm` on the Windows PATH. Real TeX Live/MiKTeX output, glyphs as vector paths (`--no-fonts --exact-bbox`).
2. **`tex` / `wsl`** — the same two tools inside the default WSL distribution (`wsl -e bash -lc`). Linux binaries are not subject to Windows code-integrity policy.
3. **`mathjax`** — the bundled pure-JavaScript TeX engine ([render.js](render.js)). Always available; no process is spawned.

The tool result names the engine used and adds `fallback` (the reason TeX was skipped) whenever MathJax ran instead.

### Native TeX requirements

- `latex` and `dvisvgm` on PATH (TeX Live or MiKTeX; `esint` package is loaded by default for `\oiint` etc.).
- On Windows, Smart App Control or an equivalent code-integrity policy can block unsigned TeX binaries before they start. In that case `engine: auto` falls back to MathJax; installing TeX through WSL avoids the Windows policy issue.

### WSL setup

```powershell
# 1. elevated: enable the WSL features (needs a reboot)
wsl --install --no-distribution
# 2. after reboot: install a distribution
wsl --install -d Ubuntu
# 3. inside it:
sudo apt-get update && sudo apt-get install -y texlive-latex-recommended texlive-latex-extra dvisvgm
```

Then either leave `tex.driver: auto` or pin it to `wsl`.

## Configuration

| key | default | meaning |
| --- | --- | --- |
| `outputDir` | `latex/formulas` | where SVGs go, relative to the session workspace |
| `theme` | `paper` | `paper`, `dark`, or `transparent` |
| `fontSize` | `22` | ink size in pixels |
| `padding` | `8` | blank margin in pixels |
| `maxWidth` | `900` | wrap width in pixels for long formulas (MathJax only) |
| `engine` | `auto` | `auto`, `tex`, `mathjax` |
| `prompt` | `both` | `both` = formula source next to the image, `image` = image only |
| `scale` | `1.75` | image render scale (vector, stays sharp when larger) |
| `attachImages` | `true` | attach formula images in ordinary replies; `false` = only when explicitly asked |
| `imageLink` | `false` | wrap the image in a link to the SVG (fallback when no lightbox/overlay) |
| `tex.driver` | `auto` | `auto`, `native`, `wsl` |
| `tex.latex` | `latex` | command or `[command, ...args]` |
| `tex.dvisvgm` | `dvisvgm` | command or `[command, ...args]` |
| `tex.distro` | `""` | WSL distribution name, empty = default |
| `tex.timeoutMs` | `60000` | per-command timeout |
| `tex.preamble` | `[]` | extra `\usepackage` lines |
| `tex.workDir` | `.latex-work` | scratch directory for the TeX run |

Tool arguments: `latex` (required), `display` (bool), `theme`, `font_size`, `padding`, `output_dir`, `scale`.

## Tool result

```json
{
  "latex": "\\frac{a}{b}",
  "path": "C:\\\\...\\\\latex\\\\formulas\\\\a-b-....svg",
  "markdown": "![LaTeX formula](<...>)",
  "width": 120.5,
  "height": 60.2,
  "theme": "paper",
  "engine": "tex",
  "cached": false
}
```

And the rendered content contains the text summary with the Markdown image to paste.

## Files

- `index.js` — tool registration, prompt section, prompt variants, caching.
- `engines.js` — TeX drivers (native / WSL), probing, SVG normalization.
- `render.js` — TeX → standalone SVG via MathJax, theme colors, dimensions.
- `client.js` — click-to-zoom overlay for formula images (wheel zoom, pan).
- `test/run-test.mjs` — native driver test doubles, fallback and cleanup checks (`node test/run-test.mjs`).
- `cordis.patch.yml` — loader entry and defaults.
- `locale/*.json` — plugin manager title/description (English / Chinese).
- `icon.svg` — plugin icon.

## Notes

- Formula rendering is for math expressions, not full documents: AMS-TeX constructs (`\frac`, `\begin{aligned}`, `\text`, `\newcommand`, `\begin{pmatrix}`) are supported; `\documentclass` documents are not.
- The output SVG contains vector outlines; formulas remain sharp when scaled or zoomed.
- The client overlay targets SVG images served through `/api/file?path=…`.

## License

MIT

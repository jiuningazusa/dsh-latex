// Client half of @local/dsh-latex: click a formula image to open a zoomable overlay.
//
// The Host half writes one SVG per formula; the chat renders it through the
// authenticated /api/file route. This deployment provides no `fileImages`
// capability for local Markdown images, so the host lightbox never appears for
// them and the sidebar preview has no zoom. This module supplies a minimal
// overlay: click to open, wheel to zoom, drag to pan, Esc / click-outside to close.

window.__ModuleLoader__.load({
  id: '@local/dsh-latex',
  factory() {
    const STYLE_ID = 'dsh-latex-zoom-style'
    const STYLE = `
.dsh-latex-zoom{position:fixed;inset:0;z-index:2147483600;display:flex;align-items:center;justify-content:center;
  background:rgba(8,10,14,.9);padding:2vmin;cursor:grabbing;backdrop-filter:blur(2px);overflow:hidden;
  touch-action:none;user-select:none}
.dsh-latex-zoom img{max-width:92vw;max-height:88vh;width:auto;height:auto;background:#fff;border-radius:10px;
  padding:12px 16px;box-shadow:0 12px 48px rgba(0,0,0,.55);cursor:grab;transform-origin:center center;
  will-change:transform}
.dsh-latex-zoom__bar{position:fixed;left:50%;bottom:2vh;transform:translateX(-50%);display:flex;gap:8px;
  align-items:center;font:12px/1.6 system-ui,sans-serif;color:#d8dee9;opacity:.9}
.dsh-latex-zoom__bar button{font:12px/1 system-ui,sans-serif;color:#d8dee9;background:rgba(255,255,255,.12);
  border:1px solid rgba(255,255,255,.18);border-radius:6px;padding:5px 9px;cursor:pointer}
.dsh-latex-zoom__bar button:hover{background:rgba(255,255,255,.2)}
`
    return {
      apply(ctx) {
        if (typeof document === 'undefined') return
        let overlay = null
        let img = null
        let scale = 1
        let dragging = false
        let startX = 0
        let startY = 0
        let originX = 0
        let originY = 0
        let panX = 0
        let panY = 0

        if (!document.getElementById(STYLE_ID)) {
          const style = document.createElement('style')
          style.id = STYLE_ID
          style.textContent = STYLE
          document.head.appendChild(style)
        }

        const paint = () => {
          if (img === null) return
          img.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`
          const label = overlay === null ? null : overlay.querySelector('[data-zoom-level]')
          if (label !== null) label.textContent = `${Math.round(scale * 100)}%`
        }

        const close = () => {
          if (overlay === null) return
          overlay.remove()
          overlay = null
          img = null
          document.removeEventListener('keydown', onKey, true)
        }

        const onKey = (event) => {
          if (event.key === 'Escape') close()
        }

        const onWheel = (event) => {
          event.preventDefault()
          const next = scale * (event.deltaY < 0 ? 1.12 : 0.89)
          scale = Math.min(12, Math.max(0.25, next))
          paint()
        }

        const onDown = (event) => {
          dragging = true
          startX = event.clientX
          startY = event.clientY
          originX = panX
          originY = panY
          overlay.style.cursor = 'grabbing'
        }

        const onMove = (event) => {
          if (!dragging) return
          panX = originX + (event.clientX - startX)
          panY = originY + (event.clientY - startY)
          paint()
        }

        const onUp = () => {
          dragging = false
          if (overlay !== null) overlay.style.cursor = 'grab'
        }

        const open = (src, alt) => {
          close()
          overlay = document.createElement('div')
          overlay.className = 'dsh-latex-zoom'
          overlay.setAttribute('role', 'dialog')
          overlay.setAttribute('aria-modal', 'true')
          overlay.setAttribute('aria-label', alt || 'formula')
          overlay.addEventListener('click', (event) => {
            if (event.target === overlay) close()
          })
          overlay.addEventListener('wheel', onWheel, { passive: false })
          overlay.addEventListener('mousedown', onDown)
          window.addEventListener('mousemove', onMove)
          window.addEventListener('mouseup', onUp)

          const el = document.createElement('img')
          el.src = src
          el.alt = alt || ''
          el.draggable = false
          el.addEventListener('dragstart', (event) => event.preventDefault())
          img = el
          overlay.appendChild(el)

          const bar = document.createElement('div')
          bar.className = 'dsh-latex-zoom__bar'
          const out = document.createElement('button')
          out.type = 'button'
          out.textContent = '−'
          out.title = '缩小'
          out.addEventListener('click', (event) => {
            event.stopPropagation()
            scale = Math.max(0.25, scale * 0.8)
            paint()
          })
          const level = document.createElement('span')
          level.dataset.zoomLevel = '1'
          level.textContent = '100%'
          const fit = document.createElement('button')
          fit.type = 'button'
          fit.textContent = '适应'
          fit.addEventListener('click', (event) => {
            event.stopPropagation()
            scale = 1
            panX = 0
            panY = 0
            paint()
          })
          const into = document.createElement('button')
          into.type = 'button'
          into.textContent = '+'
          into.title = '放大'
          into.addEventListener('click', (event) => {
            event.stopPropagation()
            scale = Math.min(12, scale * 1.25)
            paint()
          })
          const hint = document.createElement('span')
          hint.textContent = '滚轮缩放 · 拖动平移 · Esc 关闭'
          bar.append(out, level, into, fit, hint)
          overlay.appendChild(bar)

          document.body.appendChild(overlay)
          document.addEventListener('keydown', onKey, true)
          scale = 1
          panX = 0
          panY = 0
          paint()
        }

        const isFormulaImage = (node) => {
          const raw = node.currentSrc || node.src || ''
          let decoded = raw
          try {
            decoded = decodeURIComponent(raw)
          } catch {
            /* keep raw */
          }
          return /\/api\/file\?path=/i.test(decoded) && /\.svg(\?|$)/i.test(decoded)
        }

        const onClick = (event) => {
          if (overlay !== null) return
          const target = event.target
          if (!(target instanceof Element)) return
          const node = target.closest('img')
          if (node === null || !isFormulaImage(node)) return
          event.preventDefault()
          event.stopPropagation()
          open(node.currentSrc || node.src, node.alt)
        }

        document.addEventListener('click', onClick, true)
        window.__dshLatexZoomActive = true
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => () => {
            document.removeEventListener('click', onClick, true)
            window.removeEventListener('mousemove', onMove)
            window.removeEventListener('mouseup', onUp)
            close()
            window.__dshLatexZoomActive = false
          })
        }
      },
    }
  },
})

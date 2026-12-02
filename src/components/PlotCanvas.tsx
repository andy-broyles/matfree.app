'use client'

import { useRef, useEffect, useCallback, useState } from 'react'
import type { PlotFigure, PlotSeries, SubplotCell } from '@/engine/plot'
import { PALETTE } from '@/engine/plot'

interface Props {
  figure: PlotFigure
  onExport?: () => void
  inLightbox?: boolean
}

const DARK = {
  bg: '#13131d', axis: '#3a3a52', grid: '#1e1e2e', text: '#a0a0b8',
  titleText: '#e4e4ef', tick: '#666680', plotBg: '#0e0e16',
  crosshair: 'rgba(99,102,241,0.4)', zoomBox: 'rgba(99,102,241,0.15)',
  zoomBorder: 'rgba(99,102,241,0.6)', annotBg: '#1e1e2e',
}

type ZoomState = { xMin: number; xMax: number; yMin: number; yMax: number } | null

export default function PlotCanvas({ figure, inLightbox = false }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [tooltip, setTooltip] = useState<{ x: number; y: number; text: string } | null>(null)
  const [dims, setDims] = useState({ w: figure.width, h: figure.height })
  const [zoom, setZoom] = useState<ZoomState>(null)
  const [zoomStack, setZoomStack] = useState<ZoomState[]>([])
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null)
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null)
  const [isPanning, setIsPanning] = useState(false)
  const [panStart, setPanStart] = useState<{ mx: number; my: number; zoom: ZoomState } | null>(null)
  const [crosshair, setCrosshair] = useState<{ x: number; y: number; dataX: number; dataY: number } | null>(null)

  // Responsive resize
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const obs = new ResizeObserver((entries) => {
      const { width } = entries[0].contentRect
      if (width > 100) setDims({ w: Math.floor(width), h: Math.floor(width * 0.625) })
    })
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  // Reset zoom when figure changes
  useEffect(() => { setZoom(null); setZoomStack([]) }, [figure])

  const getPadding = useCallback(() => {
    const pad = { top: 48, right: 24, bottom: 52, left: 64 }
    if (figure.title) pad.top = 56
    if (figure.legend && figure.series.some(s => s.label)) pad.right = 140
    return pad
  }, [figure])

  const getBounds = useCallback(() => {
    if (zoom) return zoom
    return computeAxesBounds(figure)
  }, [figure, zoom])

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = dims.w * dpr
    canvas.height = dims.h * dpr
    canvas.style.width = `${dims.w}px`
    canvas.style.height = `${dims.h}px`
    ctx.scale(dpr, dpr)

    const W = dims.w, H = dims.h

    // Background
    ctx.fillStyle = DARK.bg
    ctx.fillRect(0, 0, W, H)

    // Multi-axes subplot mode
    const subplotLayout = figure.subplotLayout ?? ((figure as any).__subplotLayout as [number, number] | undefined)
    const subplots = figure.subplots ?? ((figure as any).__subplots as Record<number, SubplotCell> | undefined)
    if (subplotLayout && subplots && Object.keys(subplots).length > 0) {
      const [nRows, nCols] = subplotLayout
      const cellW = W / nCols, cellH = H / nRows
      for (let r = 0; r < nRows; r++) {
        for (let c = 0; c < nCols; c++) {
          const idx = r * nCols + c + 1
          const sub = subplots[idx]
          if (!sub) continue
          const ox = c * cellW, oy = r * cellH
          const subPad = { top: sub.title ? 30 : 18, right: 16, bottom: sub.xlabel ? 34 : 24, left: sub.ylabel ? 52 : 44 }
          const spw = Math.max(20, cellW - subPad.left - subPad.right)
          const sph = Math.max(20, cellH - subPad.top - subPad.bottom)
          renderAxes(ctx, sub, ox + subPad.left, oy + subPad.top, spw, sph, figure.grid, false, null)
        }
      }
      return
    }

    const pad = getPadding()
    const pw = W - pad.left - pad.right, ph = H - pad.top - pad.bottom

    ctx.fillStyle = DARK.plotBg
    roundRect(ctx, pad.left, pad.top, pw, ph, 4)
    ctx.fill()

    if (figure.series.length === 0) {
      ctx.fillStyle = DARK.text; ctx.font = '14px sans-serif'; ctx.textAlign = 'center'
      ctx.fillText('No data to plot', W / 2, H / 2); return
    }

    // Check for heatmap mode (imagesc)
    const heatmapData = (figure as any).__heatmapData as number[] | undefined
    if (heatmapData && figure.series[0]?.label === '__heatmap__') {
      const nRows = (figure as any).__heatmapRows as number
      const nCols = (figure as any).__heatmapCols as number
      let minV = Infinity, maxV = -Infinity
      for (let i = 0; i < heatmapData.length; i++) {
        const hv = heatmapData[i]
        if (Number.isFinite(hv)) {
          if (hv < minV) minV = hv
          if (hv > maxV) maxV = hv
        }
      }
      if (!Number.isFinite(minV)) { minV = 0; maxV = 1 }
      const range = maxV - minV || 1
      const cellW = pw / nCols, cellH = ph / nRows
      // Matrix.data is row-major (r * nCols + c)
      for (let r = 0; r < nRows; r++) {
        for (let c = 0; c < nCols; c++) {
          const v = (heatmapData[r * nCols + c] - minV) / range
          ctx.fillStyle = viridis(v)
          ctx.fillRect(pad.left + c * cellW, pad.top + r * cellH, cellW + 0.5, cellH + 0.5)
        }
      }
      // Colorbar
      const cbX = pad.left + pw + 8, cbW = 14
      for (let y = 0; y < ph; y++) {
        ctx.fillStyle = viridis(1 - y / ph)
        ctx.fillRect(cbX, pad.top + y, cbW, 1.5)
      }
      ctx.fillStyle = DARK.text; ctx.font = '10px var(--font-mono, monospace)'; ctx.textAlign = 'left'
      ctx.fillText(formatTick(maxV), cbX + cbW + 4, pad.top + 10)
      ctx.fillText(formatTick(minV), cbX + cbW + 4, pad.top + ph)
      if (figure.title) { ctx.fillStyle = DARK.titleText; ctx.font = 'bold 15px var(--font-sans, sans-serif)'; ctx.textAlign = 'center'; ctx.fillText(figure.title, pad.left + pw / 2, 28) }
      return
    }

    const bounds = getBounds()
    renderAxes(ctx, figure, pad.left, pad.top, pw, ph, figure.grid, figure.legend, bounds, !!zoom, H)
    const { xMin, xMax, yMin, yMax } = bounds
    const toX = (v: number) => pad.left + ((v - xMin) / (xMax - xMin)) * pw
    const toY = (v: number) => pad.top + ph - ((v - yMin) / (yMax - yMin)) * ph

    // Annotations
    const annotations = (figure as any).__annotations as { x: number; y: number; text: string }[] | undefined
    if (annotations) {
      ctx.font = '12px var(--font-sans, sans-serif)'
      for (const ann of annotations) {
        const px = toX(ann.x), py = toY(ann.y)
        const tw = ctx.measureText(ann.text).width
        ctx.fillStyle = DARK.annotBg; ctx.globalAlpha = 0.85
        roundRect(ctx, px - 2, py - 14, tw + 8, 18, 4); ctx.fill()
        ctx.globalAlpha = 1
        ctx.fillStyle = '#e4e4ef'
        ctx.textAlign = 'left'; ctx.fillText(ann.text, px + 2, py)
      }
    }

    // Crosshair
    if (crosshair) {
      const { x, y } = crosshair
      if (x >= pad.left && x <= pad.left + pw && y >= pad.top && y <= pad.top + ph) {
        ctx.strokeStyle = DARK.crosshair; ctx.lineWidth = 1; ctx.setLineDash([4, 3])
        ctx.beginPath(); ctx.moveTo(x, pad.top); ctx.lineTo(x, pad.top + ph); ctx.stroke()
        ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(pad.left + pw, y); ctx.stroke()
        ctx.setLineDash([])
      }
    }

    // Zoom selection box
    if (dragStart && dragCurrent && !isPanning) {
      const x1 = Math.min(dragStart.x, dragCurrent.x), y1 = Math.min(dragStart.y, dragCurrent.y)
      const x2 = Math.max(dragStart.x, dragCurrent.x), y2 = Math.max(dragStart.y, dragCurrent.y)
      ctx.fillStyle = DARK.zoomBox
      ctx.fillRect(x1, y1, x2 - x1, y2 - y1)
      ctx.strokeStyle = DARK.zoomBorder; ctx.lineWidth = 1
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1)
    }

    // Zoom indicator
    if (zoom) {
      ctx.fillStyle = 'rgba(99,102,241,0.7)'; ctx.font = '10px var(--font-mono, monospace)'; ctx.textAlign = 'left'
      ctx.fillText('Zoomed (dbl-click to reset)', pad.left + 4, pad.top + 14)
    }
  }, [figure, dims, zoom, crosshair, dragStart, dragCurrent, isPanning, getPadding, getBounds])

  useEffect(() => { draw() }, [draw])

  const pixToData = useCallback((mx: number, my: number) => {
    const pad = getPadding()
    const pw = dims.w - pad.left - pad.right, ph = dims.h - pad.top - pad.bottom
    const bounds = getBounds()
    const dataX = bounds.xMin + ((mx - pad.left) / pw) * (bounds.xMax - bounds.xMin)
    const dataY = bounds.yMax - ((my - pad.top) / ph) * (bounds.yMax - bounds.yMin)
    return { dataX, dataY }
  }, [dims, getPadding, getBounds])

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    const canvas = canvasRef.current
    if (!canvas || figure.series.length === 0) return
    const rect = canvas.getBoundingClientRect()
    const mx = e.clientX - rect.left, my = e.clientY - rect.top

    // Crosshair tracking
    const { dataX, dataY } = pixToData(mx, my)
    setCrosshair({ x: mx, y: my, dataX, dataY })

    // Pan
    if (isPanning && panStart && panStart.zoom) {
      const dxPix = mx - panStart.mx, dyPix = my - panStart.my
      const pad = getPadding()
      const pw = dims.w - pad.left - pad.right, ph = dims.h - pad.top - pad.bottom
      const z = panStart.zoom
      const dxData = -dxPix / pw * (z.xMax - z.xMin)
      const dyData = dyPix / ph * (z.yMax - z.yMin)
      setZoom({ xMin: z.xMin + dxData, xMax: z.xMax + dxData, yMin: z.yMin + dyData, yMax: z.yMax + dyData })
      return
    }

    // Drag (zoom selection)
    if (dragStart) {
      setDragCurrent({ x: mx, y: my })
      return
    }

    // Tooltip: nearest point
    let best = Infinity, bestText = ''
    const bounds = getBounds()
    const pad = getPadding()
    const pw = dims.w - pad.left - pad.right, ph = dims.h - pad.top - pad.bottom
    const toX = (v: number) => pad.left + ((v - bounds.xMin) / (bounds.xMax - bounds.xMin)) * pw
    const toY = (v: number) => pad.top + ph - ((v - bounds.yMin) / (bounds.yMax - bounds.yMin)) * ph
    for (const s of figure.series) {
      if (s.label === '__heatmap__') continue
      for (let i = 0; i < s.x.length; i++) {
        const px = toX(s.x[i]), py = toY(s.y[i])
        const d = Math.hypot(mx - px, my - py)
        if (d < best && d < 20) {
          best = d
          const dispX = figure.xScale === 'log' ? Math.pow(10, s.x[i]) : s.x[i]
          const dispY = figure.yScale === 'log' ? Math.pow(10, s.y[i]) : s.y[i]
          bestText = s.label ? `${s.label}: (${fmtVal(dispX)}, ${fmtVal(dispY)})` : `(${fmtVal(dispX)}, ${fmtVal(dispY)})`
        }
      }
    }
    setTooltip(bestText ? { x: mx, y: my, text: bestText } : null)
  }, [figure, dims, dragStart, isPanning, panStart, pixToData, getPadding, getBounds])

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const mx = e.clientX - rect.left, my = e.clientY - rect.top
    const pad = getPadding()
    const pw = dims.w - pad.left - pad.right, ph = dims.h - pad.top - pad.bottom
    if (mx < pad.left || mx > pad.left + pw || my < pad.top || my > pad.top + ph) return

    if (e.button === 1 || e.shiftKey) {
      // Middle mouse or shift+click = pan
      e.preventDefault()
      setIsPanning(true)
      setPanStart({ mx, my, zoom: zoom || getBounds() })
    } else if (e.button === 0) {
      // Left click = zoom selection
      setDragStart({ x: mx, y: my })
      setDragCurrent({ x: mx, y: my })
    }
  }, [dims, zoom, getPadding, getBounds])

  const handleMouseUp = useCallback((e: React.MouseEvent) => {
    if (isPanning) { setIsPanning(false); setPanStart(null); return }
    if (!dragStart || !dragCurrent) return

    const dx = Math.abs(dragCurrent.x - dragStart.x)
    const dy = Math.abs(dragCurrent.y - dragStart.y)
    setDragStart(null); setDragCurrent(null)

    if (dx < 5 && dy < 5) return // Too small, not a zoom

    const x1 = Math.min(dragStart.x, dragCurrent.x)
    const y1 = Math.min(dragStart.y, dragCurrent.y)
    const x2 = Math.max(dragStart.x, dragCurrent.x)
    const y2 = Math.max(dragStart.y, dragCurrent.y)
    const d1 = pixToData(x1, y2) // bottom-left
    const d2 = pixToData(x2, y1) // top-right
    setZoomStack(prev => [...prev, zoom])
    setZoom({ xMin: d1.dataX, xMax: d2.dataX, yMin: d1.dataY, yMax: d2.dataY })
  }, [dragStart, dragCurrent, isPanning, pixToData, zoom])

  const handleDoubleClick = useCallback(() => {
    if (zoomStack.length > 0) {
      setZoom(zoomStack[zoomStack.length - 1])
      setZoomStack(prev => prev.slice(0, -1))
    } else {
      setZoom(null)
    }
  }, [zoomStack])

  // Mouse wheel zoom
  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault()
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const mx = e.clientX - rect.left, my = e.clientY - rect.top
    const { dataX, dataY } = pixToData(mx, my)
    const bounds = zoom || getBounds()
    const factor = e.deltaY > 0 ? 1.2 : 1 / 1.2
    const newXMin = dataX - (dataX - bounds.xMin) * factor
    const newXMax = dataX + (bounds.xMax - dataX) * factor
    const newYMin = dataY - (dataY - bounds.yMin) * factor
    const newYMax = dataY + (bounds.yMax - dataY) * factor
    setZoom({ xMin: newXMin, xMax: newXMax, yMin: newYMin, yMax: newYMax })
  }, [zoom, pixToData, getBounds])

  const exportPNG = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const link = document.createElement('a')
    link.download = `matfree-plot-${figure.id}.png`
    link.href = canvas.toDataURL('image/png')
    link.click()
  }, [figure.id])

  const exportCSV = useCallback(() => {
    let csv = ''
    const subplotCells = figure.subplots ? Object.entries(figure.subplots) : []
    if (subplotCells.length > 0) {
      for (const [subIdx, cell] of subplotCells) {
        for (const s of cell.series) {
          csv += `# subplot_${subIdx}_${s.label || s.type}\nx,y\n`
          for (let i = 0; i < s.x.length; i++) csv += `${s.x[i]},${s.y[i] ?? ''}\n`
          csv += '\n'
        }
      }
    } else {
      for (const s of figure.series) {
        csv += `# ${s.label || s.type}\nx,y\n`
        for (let i = 0; i < s.x.length; i++) csv += `${s.x[i]},${s.y[i] ?? ''}\n`
        csv += '\n'
      }
    }
    const blob = new Blob([csv], { type: 'text/csv' })
    const link = document.createElement('a')
    link.download = `matfree-data-${figure.id}.csv`
    link.href = URL.createObjectURL(blob)
    link.click()
  }, [figure])

  const exportVectorSVG = useCallback(() => {
    const svg = buildFigureSVG(figure, dims.w, dims.h, zoom)
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
    const link = document.createElement('a')
    link.download = `matfree-plot-${figure.id}.svg`
    link.href = URL.createObjectURL(blob)
    link.click()
  }, [figure, dims, zoom])

  return (
    <>
      <div ref={containerRef} style={{ position: 'relative', width: '100%', maxWidth: inLightbox ? 1120 : 800 }}>
        <canvas
          ref={canvasRef}
          onMouseMove={handleMouseMove}
          onMouseDown={handleMouseDown}
          onMouseUp={handleMouseUp}
          onMouseLeave={() => { setTooltip(null); setCrosshair(null); setDragStart(null); setIsPanning(false) }}
          onDoubleClick={handleDoubleClick}
          onWheel={handleWheel}
          style={{ display: 'block', borderRadius: 8, cursor: isPanning ? 'grabbing' : dragStart ? 'crosshair' : 'crosshair' }}
        />
        {tooltip && (
          <div style={{
            position: 'absolute', left: tooltip.x + 12, top: tooltip.y - 28,
            background: '#1e1e2e', color: '#e4e4ef', padding: '4px 10px',
            borderRadius: 6, fontSize: 12, fontFamily: 'var(--font-mono)',
            pointerEvents: 'none', border: '1px solid #3a3a52', whiteSpace: 'nowrap',
            zIndex: 10,
          }}>{tooltip.text}</div>
        )}
        <div style={{ position: 'absolute', top: 6, right: 6, display: 'flex', gap: 4 }}>
          <button onClick={exportPNG} style={{
            background: 'rgba(30,30,46,0.85)', border: '1px solid #3a3a52', color: '#a0a0b8',
            padding: '3px 10px', borderRadius: 5, fontSize: 11, cursor: 'pointer', fontFamily: 'var(--font-mono)',
          }} title="Download as PNG">PNG</button>
          <button onClick={exportVectorSVG} style={{
            background: 'rgba(30,30,46,0.85)', border: '1px solid #3a3a52', color: '#a0a0b8',
            padding: '3px 10px', borderRadius: 5, fontSize: 11, cursor: 'pointer', fontFamily: 'var(--font-mono)',
          }} title="Download crisp vector SVG">SVG</button>
          <button onClick={exportCSV} style={{
            background: 'rgba(30,30,46,0.85)', border: '1px solid #3a3a52', color: '#a0a0b8',
            padding: '3px 10px', borderRadius: 5, fontSize: 11, cursor: 'pointer', fontFamily: 'var(--font-mono)',
          }} title="Export data as CSV">CSV</button>
          {!inLightbox && (
            <button onClick={() => setExpanded(true)} style={{
              background: 'rgba(30,30,46,0.85)', border: '1px solid #3a3a52', color: '#a0a0b8',
              padding: '3px 9px', borderRadius: 5, fontSize: 11, cursor: 'pointer', fontFamily: 'var(--font-mono)',
            }} title="Expand plot fullscreen">Expand</button>
          )}
          {zoom && <button onClick={() => { setZoom(null); setZoomStack([]) }} style={{
            background: 'rgba(99,102,241,0.2)', border: '1px solid rgba(99,102,241,0.4)', color: '#818cf8',
            padding: '3px 10px', borderRadius: 5, fontSize: 11, cursor: 'pointer', fontFamily: 'var(--font-mono)',
          }} title="Reset zoom">Reset</button>}
        </div>
      </div>

      {expanded && !inLightbox && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.78)',
            zIndex: 1200,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            backdropFilter: 'blur(4px)',
          }}
          onClick={() => setExpanded(false)}
        >
          <div
            style={{ width: 'min(1120px, 94vw)', position: 'relative' }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <span style={{ color: '#e4e4ef', fontSize: 13, fontFamily: 'var(--font-mono)' }}>
                {figure.title || `Figure ${figure.id}`} — Drag to zoom · Shift+drag to pan · Double-click to reset
              </span>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                style={{
                  background: '#1e1e2e',
                  border: '1px solid #3a3a52',
                  color: '#e4e4ef',
                  padding: '4px 12px',
                  borderRadius: 6,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                Close ×
              </button>
            </div>
            <PlotCanvas figure={figure} inLightbox />
          </div>
        </div>
      )}
    </>
  )
}

// Axes bounds + rendering helpers (shared between single-plot and subplot grids)
function computeAxesBounds(axes: SubplotCell | PlotFigure): { xMin: number; xMax: number; yMin: number; yMax: number } {
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity
  const inclX = (v: number) => { if (Number.isFinite(v)) { if (v < xMin) xMin = v; if (v > xMax) xMax = v } }
  const inclY = (v: number) => { if (Number.isFinite(v)) { if (v < yMin) yMin = v; if (v > yMax) yMax = v } }

  for (const s of axes.series) {
    if (s.type === 'boxplot' && s.groups && s.groups.length > 0) {
      inclX(0.5)
      inclX(s.groups.length + 0.5)
      for (const g of s.groups) for (const v of g) inclY(v)
      continue
    }
    for (let i = 0; i < s.x.length; i++) inclX(s.x[i])
    for (let i = 0; i < s.y.length; i++) inclY(s.y[i])
    if (s.type === 'errorbar' && s.e) {
      for (let i = 0; i < s.y.length; i++) {
        const err = Math.abs(s.e[i] ?? 0)
        inclY(s.y[i] - err)
        inclY(s.y[i] + err)
      }
    }
    if (s.type === 'quiver' && s.u && s.v) {
      for (let i = 0; i < s.x.length; i++) {
        inclX(s.x[i] + (s.u[i] ?? 0))
        inclY(s.y[i] + (s.v[i] ?? 0))
      }
    }
    if (s.type === 'bar' || s.type === 'stem' || s.type === 'hist') {
      inclY(0)
    }
  }
  if (!Number.isFinite(xMin)) { xMin = 0; xMax = 1 }
  if (!Number.isFinite(yMin)) { yMin = 0; yMax = 1 }
  if (axes.xRange) { xMin = axes.xRange[0]; xMax = axes.xRange[1] }
  if (axes.yRange) { yMin = axes.yRange[0]; yMax = axes.yRange[1] }
  const xPad = axes.xRange ? 0 : ((xMax - xMin) * 0.05 || 1)
  const yPad = axes.yRange ? 0 : ((yMax - yMin) * 0.08 || 1)
  return { xMin: xMin - xPad, xMax: xMax + xPad, yMin: yMin - yPad, yMax: yMax + yPad }
}

function renderAxes(
  ctx: CanvasRenderingContext2D,
  axes: SubplotCell | PlotFigure,
  left: number,
  top: number,
  pw: number,
  ph: number,
  showGrid: boolean,
  showLegend: boolean,
  overrideBounds: { xMin: number; xMax: number; yMin: number; yMax: number } | null,
  isZoomed = false,
  fullCanvasH?: number,
) {
  ctx.fillStyle = DARK.plotBg
  roundRect(ctx, left, top, pw, ph, 4)
  ctx.fill()

  // Special case: circular pie chart
  if (axes.series.length === 1 && axes.series[0].type === 'pie') {
    drawPie(ctx, axes.series[0], left, top, pw, ph)
    if (axes.title) {
      ctx.fillStyle = DARK.titleText
      ctx.font = fullCanvasH ? 'bold 15px var(--font-sans, sans-serif)' : 'bold 12px var(--font-sans, sans-serif)'
      ctx.textAlign = 'center'
      ctx.fillText(axes.title, left + pw / 2, fullCanvasH ? 28 : top - 8)
    }
    return
  }

  const bounds = overrideBounds ?? computeAxesBounds(axes)
  const { xMin, xMax, yMin, yMax } = bounds
  const toX = (v: number) => left + ((v - xMin) / (xMax - xMin || 1)) * pw
  const toY = (v: number) => top + ph - ((v - yMin) / (yMax - yMin || 1)) * ph
  const baselineY = Math.min(top + ph, Math.max(top, toY(0)))
  const isPolar = axes.series.some(s => s.polar)

  if (showGrid) {
    if (isPolar) {
      drawPolarGrid(ctx, left, top, pw, ph, xMin, xMax, yMin, yMax, toX, toY)
    }
    const baseXMin = isZoomed ? xMin : xMin + (xMax - xMin) * 0.05
    const baseXMax = isZoomed ? xMax : xMax - (xMax - xMin) * 0.05
    const baseYMin = isZoomed ? yMin : yMin + (yMax - yMin) * 0.08
    const baseYMax = isZoomed ? yMax : yMax - (yMax - yMin) * 0.08
    const xTicks = axes.xScale === 'log' ? logScaleTicks(baseXMin, baseXMax) : niceScale(baseXMin, baseXMax, Math.max(3, Math.floor(pw / 65)))
    const yTicks = axes.yScale === 'log' ? logScaleTicks(baseYMin, baseYMax) : niceScale(baseYMin, baseYMax, Math.max(3, Math.floor(ph / 45)))
    ctx.strokeStyle = DARK.grid; ctx.lineWidth = 1
    for (const t of xTicks) { const x = toX(t); if (x >= left && x <= left + pw) { ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, top + ph); ctx.stroke() } }
    for (const t of yTicks) { const y = toY(t); if (y >= top && y <= top + ph) { ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + pw, y); ctx.stroke() } }

    ctx.fillStyle = DARK.tick; ctx.font = '11px var(--font-mono, monospace)'; ctx.textAlign = 'center'
    for (const t of xTicks) {
      const x = toX(t)
      if (x >= left - 2 && x <= left + pw + 2) ctx.fillText(axes.xScale === 'log' ? formatLogTick(t) : formatTick(t), x, top + ph + 16)
    }
    ctx.textAlign = 'right'
    for (const t of yTicks) {
      const y = toY(t)
      if (y >= top - 2 && y <= top + ph + 2) ctx.fillText(axes.yScale === 'log' ? formatLogTick(t) : formatTick(t), left - 6, y + 4)
    }
  }

  ctx.strokeStyle = DARK.axis; ctx.lineWidth = 1.5
  ctx.strokeRect(left, top, pw, ph)

  ctx.save()
  ctx.beginPath()
  ctx.rect(left, top, pw, ph)
  ctx.clip()
  const barSeriesCount = axes.series.filter(s => s.type === 'bar').length || 1
  let barIdx = 0
  axes.series.forEach((s, i) => {
    const color = s.color || PALETTE[i % PALETTE.length]
    const lw = s.lineWidth ?? 2
    switch (s.type) {
      case 'line': drawLine(ctx, s, toX, toY, color, lw); break
      case 'scatter': drawScatter(ctx, s, toX, toY, color, s.markerSize ?? 4); break
      case 'bar': drawBar(ctx, s, toX, toY, baselineY, color, barSeriesCount, barIdx++, pw); break
      case 'stem': drawStem(ctx, s, toX, toY, baselineY, color, lw); break
      case 'stairs': drawStairs(ctx, s, toX, toY, color, lw); break
      case 'area': drawArea(ctx, s, toX, toY, baselineY, color, lw, s.fillAlpha ?? 0.3); break
      case 'hist': drawBar(ctx, s, toX, toY, top + ph, color, 1, 0, pw); break
      case 'errorbar': drawErrorbar(ctx, s, toX, toY, color, lw); break
      case 'quiver': drawQuiver(ctx, s, toX, toY, color, lw); break
      case 'boxplot': drawBoxplot(ctx, s, toX, toY, pw, color); break
    }
  })
  ctx.restore()

  if (axes.title) {
    ctx.fillStyle = DARK.titleText
    ctx.font = fullCanvasH ? 'bold 15px var(--font-sans, sans-serif)' : 'bold 12px var(--font-sans, sans-serif)'
    ctx.textAlign = 'center'
    ctx.fillText(axes.title, left + pw / 2, fullCanvasH ? 28 : top - 8)
  }
  if (axes.xlabel) {
    ctx.fillStyle = DARK.text; ctx.font = '12px var(--font-sans, sans-serif)'; ctx.textAlign = 'center'
    ctx.fillText(axes.xlabel, left + pw / 2, fullCanvasH ? fullCanvasH - 8 : top + ph + 30)
  }
  if (axes.ylabel) {
    ctx.save(); ctx.fillStyle = DARK.text; ctx.font = '12px var(--font-sans, sans-serif)'; ctx.textAlign = 'center'
    ctx.translate(fullCanvasH ? 16 : left - 34, top + ph / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(axes.ylabel, 0, 0); ctx.restore()
  }
  if (showLegend && axes.series.some(s => s.label)) {
    const legendX = left + pw + 12, legendY = top + 8
    ctx.font = '11px var(--font-sans, sans-serif)'
    axes.series.forEach((s, i) => {
      if (!s.label || s.label === '__heatmap__') return
      const color = s.color || PALETTE[i % PALETTE.length]
      const y = legendY + i * 20
      ctx.fillStyle = color; ctx.fillRect(legendX, y, 14, 3)
      if (s.type === 'scatter') { ctx.beginPath(); ctx.arc(legendX + 7, y + 1.5, 4, 0, Math.PI * 2); ctx.fill() }
      ctx.fillStyle = DARK.text; ctx.textAlign = 'left'
      ctx.fillText(s.label, legendX + 20, y + 5)
    })
  }
}

// Drawing helpers
function drawLine(ctx: CanvasRenderingContext2D, s: PlotSeries, toX: (v: number) => number, toY: (v: number) => number, color: string, lw: number) {
  if (s.lineStyle !== 'none') {
    ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.lineJoin = 'round'; ctx.lineCap = 'round'
    if (s.lineStyle === 'dashed') ctx.setLineDash([8, 4])
    else if (s.lineStyle === 'dotted') ctx.setLineDash([2, 4])
    else ctx.setLineDash([])
    ctx.beginPath()
    let started = false
    for (let i = 0; i < s.x.length; i++) {
      if (!isFinite(s.x[i]) || !isFinite(s.y[i])) { started = false; continue }
      if (!started) { ctx.moveTo(toX(s.x[i]), toY(s.y[i])); started = true }
      else ctx.lineTo(toX(s.x[i]), toY(s.y[i]))
    }
    ctx.stroke(); ctx.setLineDash([])
  }
  if (s.marker && s.marker !== 'none') drawMarkers(ctx, s, toX, toY, color, s.markerSize ?? 3)
}

function drawScatter(ctx: CanvasRenderingContext2D, s: PlotSeries, toX: (v: number) => number, toY: (v: number) => number, color: string, size: number) {
  ctx.fillStyle = color
  for (let i = 0; i < s.x.length; i++) {
    if (!isFinite(s.x[i]) || !isFinite(s.y[i])) continue
    ctx.beginPath(); ctx.arc(toX(s.x[i]), toY(s.y[i]), size, 0, Math.PI * 2); ctx.fill()
  }
}

function drawBar(ctx: CanvasRenderingContext2D, s: PlotSeries, toX: (v: number) => number, toY: (v: number) => number, baseline: number, color: string, totalSeries: number, seriesIdx: number, pw = 400) {
  const n = s.x.length
  if (n === 0) return
  const barGroupWidth = n >= 2 ? Math.abs(toX(s.x[1]) - toX(s.x[0])) * 0.75 : pw * 0.25
  const barWidth = Math.max(2, barGroupWidth / totalSeries)
  ctx.fillStyle = color
  for (let i = 0; i < n; i++) {
    const x = toX(s.x[i]) - barGroupWidth / 2 + seriesIdx * barWidth
    const y = toY(s.y[i])
    ctx.globalAlpha = 0.85
    roundRect(ctx, x, Math.min(y, baseline), Math.max(1, barWidth - 1), Math.abs(baseline - y), 2)
    ctx.fill()
    ctx.globalAlpha = 1
  }
}

function drawErrorbar(ctx: CanvasRenderingContext2D, s: PlotSeries, toX: (v: number) => number, toY: (v: number) => number, color: string, lw: number) {
  drawLine(ctx, { ...s, marker: s.marker ?? 'circle', markerSize: s.markerSize ?? 3 }, toX, toY, color, lw)
  const errs = s.e ?? []
  const capHalf = 4
  ctx.strokeStyle = color
  ctx.lineWidth = Math.max(1, lw * 0.75)
  for (let i = 0; i < s.x.length; i++) {
    const xv = s.x[i], yv = s.y[i], ev = Math.abs(errs[i] ?? 0)
    if (!isFinite(xv) || !isFinite(yv) || !isFinite(ev)) continue
    const px = toX(xv), pyTop = toY(yv + ev), pyBot = toY(yv - ev)
    ctx.beginPath()
    ctx.moveTo(px, pyTop); ctx.lineTo(px, pyBot)
    ctx.moveTo(px - capHalf, pyTop); ctx.lineTo(px + capHalf, pyTop)
    ctx.moveTo(px - capHalf, pyBot); ctx.lineTo(px + capHalf, pyBot)
    ctx.stroke()
  }
}

function drawQuiver(ctx: CanvasRenderingContext2D, s: PlotSeries, toX: (v: number) => number, toY: (v: number) => number, color: string, lw: number) {
  const u = s.u ?? [], v = s.v ?? []
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = Math.max(1.2, lw * 0.8)
  for (let i = 0; i < s.x.length; i++) {
    const x0 = s.x[i], y0 = s.y[i], dx = u[i] ?? 0, dy = v[i] ?? 0
    if (!isFinite(x0) || !isFinite(y0) || !isFinite(dx) || !isFinite(dy)) continue
    const px0 = toX(x0), py0 = toY(y0)
    const px1 = toX(x0 + dx), py1 = toY(y0 + dy)
    const len = Math.hypot(px1 - px0, py1 - py0)
    if (len < 0.5) continue
    ctx.beginPath()
    ctx.moveTo(px0, py0)
    ctx.lineTo(px1, py1)
    ctx.stroke()

    const headLen = Math.min(8, Math.max(4, len * 0.28))
    const angle = Math.atan2(py1 - py0, px1 - px0)
    ctx.beginPath()
    ctx.moveTo(px1, py1)
    ctx.lineTo(px1 - headLen * Math.cos(angle - Math.PI / 6), py1 - headLen * Math.sin(angle - Math.PI / 6))
    ctx.lineTo(px1 - headLen * Math.cos(angle + Math.PI / 6), py1 - headLen * Math.sin(angle + Math.PI / 6))
    ctx.closePath()
    ctx.fill()
  }
}

function drawBoxplot(ctx: CanvasRenderingContext2D, s: PlotSeries, toX: (v: number) => number, toY: (v: number) => number, pw: number, color: string) {
  const groups = s.groups ?? []
  if (groups.length === 0) return
  const boxHalfW = Math.min(24, Math.max(8, (pw / (groups.length + 1)) * 0.28))

  const quantile = (sorted: number[], p: number) => {
    const idx = p * (sorted.length - 1)
    const lo = Math.floor(idx), hi = Math.ceil(idx)
    return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
  }

  groups.forEach((raw, gIdx) => {
    const vals = raw.filter(Number.isFinite).sort((a, b) => a - b)
    if (vals.length === 0) return
    const q1 = quantile(vals, 0.25)
    const med = quantile(vals, 0.5)
    const q3 = quantile(vals, 0.75)
    const iqr = q3 - q1
    const loFence = q1 - 1.5 * iqr
    const hiFence = q3 + 1.5 * iqr
    const inliers = vals.filter(v => v >= loFence && v <= hiFence)
    const wLo = inliers.length > 0 ? inliers[0] : q1
    const wHi = inliers.length > 0 ? inliers[inliers.length - 1] : q3
    const outliers = vals.filter(v => v < loFence || v > hiFence)

    const cx = toX(gIdx + 1)
    const yQ1 = toY(q1), yQ3 = toY(q3), yMed = toY(med), yLo = toY(wLo), yHi = toY(wHi)

    // Whiskers
    ctx.strokeStyle = color; ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(cx, yQ3); ctx.lineTo(cx, yHi)
    ctx.moveTo(cx, yQ1); ctx.lineTo(cx, yLo)
    ctx.moveTo(cx - boxHalfW * 0.5, yHi); ctx.lineTo(cx + boxHalfW * 0.5, yHi)
    ctx.moveTo(cx - boxHalfW * 0.5, yLo); ctx.lineTo(cx + boxHalfW * 0.5, yLo)
    ctx.stroke()

    // IQR Box
    ctx.fillStyle = color; ctx.globalAlpha = 0.22
    ctx.fillRect(cx - boxHalfW, Math.min(yQ1, yQ3), boxHalfW * 2, Math.max(1, Math.abs(yQ1 - yQ3)))
    ctx.globalAlpha = 1
    ctx.strokeRect(cx - boxHalfW, Math.min(yQ1, yQ3), boxHalfW * 2, Math.max(1, Math.abs(yQ1 - yQ3)))

    // Median line
    ctx.strokeStyle = '#f43f5e'; ctx.lineWidth = 2
    ctx.beginPath(); ctx.moveTo(cx - boxHalfW, yMed); ctx.lineTo(cx + boxHalfW, yMed); ctx.stroke()

    // Outliers
    ctx.strokeStyle = color; ctx.lineWidth = 1.2
    for (const ov of outliers) {
      ctx.beginPath(); ctx.arc(cx, toY(ov), 3, 0, Math.PI * 2); ctx.stroke()
    }
  })
}

function drawStem(ctx: CanvasRenderingContext2D, s: PlotSeries, toX: (v: number) => number, toY: (v: number) => number, baseline: number, color: string, lw: number) {
  ctx.strokeStyle = color; ctx.lineWidth = lw
  ctx.fillStyle = color
  for (let i = 0; i < s.x.length; i++) {
    const x = toX(s.x[i]), y = toY(s.y[i])
    ctx.beginPath(); ctx.moveTo(x, baseline); ctx.lineTo(x, y); ctx.stroke()
    ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill()
  }
}

function drawStairs(ctx: CanvasRenderingContext2D, s: PlotSeries, toX: (v: number) => number, toY: (v: number) => number, color: string, lw: number) {
  if (s.x.length < 2) return
  ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.beginPath()
  ctx.moveTo(toX(s.x[0]), toY(s.y[0]))
  for (let i = 1; i < s.x.length; i++) {
    ctx.lineTo(toX(s.x[i]), toY(s.y[i - 1]))
    ctx.lineTo(toX(s.x[i]), toY(s.y[i]))
  }
  ctx.stroke()
}

function drawArea(ctx: CanvasRenderingContext2D, s: PlotSeries, toX: (v: number) => number, toY: (v: number) => number, baseline: number, color: string, lw: number, alpha: number) {
  ctx.fillStyle = color; ctx.globalAlpha = alpha
  ctx.beginPath(); ctx.moveTo(toX(s.x[0]), baseline)
  for (let i = 0; i < s.x.length; i++) ctx.lineTo(toX(s.x[i]), toY(s.y[i]))
  ctx.lineTo(toX(s.x[s.x.length - 1]), baseline); ctx.closePath(); ctx.fill()
  ctx.globalAlpha = 1
  drawLine(ctx, s, toX, toY, color, lw)
}

function drawMarkers(ctx: CanvasRenderingContext2D, s: PlotSeries, toX: (v: number) => number, toY: (v: number) => number, color: string, size: number) {
  ctx.fillStyle = color; ctx.strokeStyle = color; ctx.lineWidth = 1.5
  for (let i = 0; i < s.x.length; i++) {
    const x = toX(s.x[i]), y = toY(s.y[i])
    if (!isFinite(x) || !isFinite(y)) continue
    switch (s.marker) {
      case 'circle': ctx.beginPath(); ctx.arc(x, y, size, 0, Math.PI * 2); ctx.fill(); break
      case 'square': ctx.fillRect(x - size, y - size, size * 2, size * 2); break
      case 'diamond': ctx.beginPath(); ctx.moveTo(x, y - size * 1.3); ctx.lineTo(x + size, y); ctx.lineTo(x, y + size * 1.3); ctx.lineTo(x - size, y); ctx.closePath(); ctx.fill(); break
      case 'triangle': ctx.beginPath(); ctx.moveTo(x, y - size * 1.2); ctx.lineTo(x + size, y + size * 0.8); ctx.lineTo(x - size, y + size * 0.8); ctx.closePath(); ctx.fill(); break
      case 'x': ctx.beginPath(); ctx.moveTo(x - size, y - size); ctx.lineTo(x + size, y + size); ctx.moveTo(x + size, y - size); ctx.lineTo(x - size, y + size); ctx.stroke(); break
      case 'plus': ctx.beginPath(); ctx.moveTo(x - size, y); ctx.lineTo(x + size, y); ctx.moveTo(x, y - size); ctx.lineTo(x, y + size); ctx.stroke(); break
    }
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath()
}

function niceScale(min: number, max: number, maxTicks: number): number[] {
  const range = max - min; if (range === 0) return [min]
  const roughStep = range / maxTicks
  const mag = Math.pow(10, Math.floor(Math.log10(roughStep)))
  const norm = roughStep / mag
  let step: number
  if (norm <= 1.5) step = 1 * mag
  else if (norm <= 3) step = 2 * mag
  else if (norm <= 7) step = 5 * mag
  else step = 10 * mag
  const ticks: number[] = []
  let v = Math.ceil(min / step) * step
  while (v <= max + step * 0.001) { ticks.push(v); v += step }
  return ticks
}

function logScaleTicks(minExp: number, maxExp: number): number[] {
  const eLo = Math.ceil(minExp - 1e-9), eHi = Math.floor(maxExp + 1e-9)
  if (eHi >= eLo && eHi - eLo <= 10) {
    const ticks: number[] = []
    for (let e = eLo; e <= eHi; e++) ticks.push(e)
    return ticks
  }
  return niceScale(minExp, maxExp, 6)
}

function formatLogTick(expVal: number): string {
  const rounded = Math.round(expVal)
  if (Math.abs(expVal - rounded) < 1e-6) {
    if (rounded >= -2 && rounded <= 3) return String(Math.pow(10, rounded))
    return `10^${rounded}`
  }
  return formatTick(Math.pow(10, expVal))
}

function formatTick(v: number): string {
  if (Math.abs(v) < 1e-10) return '0'
  if (Math.abs(v) >= 1e6 || (Math.abs(v) < 0.01 && v !== 0)) return v.toExponential(1)
  if (Number.isInteger(v)) return v.toString()
  return v.toPrecision(4).replace(/0+$/, '').replace(/\.$/, '')
}

function fmtVal(v: number): string {
  if (Number.isInteger(v)) return v.toString()
  return v.toPrecision(6)
}

// Viridis colormap (perceptually uniform, colorblind-friendly)
function viridis(t: number): string {
  t = Math.max(0, Math.min(1, t))
  const colors: [number, number, number][] = [
    [68, 1, 84], [72, 23, 105], [72, 43, 115], [67, 62, 133],
    [57, 82, 139], [47, 100, 142], [38, 118, 142], [31, 135, 141],
    [25, 152, 138], [33, 170, 127], [58, 186, 111], [94, 201, 97],
    [137, 213, 72], [184, 222, 41], [225, 227, 24], [253, 231, 37],
  ]
  const idx = t * (colors.length - 1)
  const lo = Math.floor(idx), hi = Math.min(lo + 1, colors.length - 1)
  const f = idx - lo
  const r = Math.round(colors[lo][0] + f * (colors[hi][0] - colors[lo][0]))
  const g = Math.round(colors[lo][1] + f * (colors[hi][1] - colors[lo][1]))
  const b = Math.round(colors[lo][2] + f * (colors[hi][2] - colors[lo][2]))
  return `rgb(${r},${g},${b})`
}

function drawPie(ctx: CanvasRenderingContext2D, s: PlotSeries, left: number, top: number, pw: number, ph: number) {
  const vals = s.y.map(v => Math.max(0, Number.isFinite(v) ? v : 0))
  const total = vals.reduce((a, b) => a + b, 0)
  if (total <= 0) return
  const cx = left + pw / 2
  const cy = top + ph / 2
  const radius = Math.max(16, Math.min(pw, ph) * 0.38)
  let angle = -Math.PI / 2
  vals.forEach((v, idx) => {
    if (v <= 0) return
    const sweep = (v / total) * Math.PI * 2
    const color = PALETTE[idx % PALETTE.length]
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.arc(cx, cy, radius, angle, angle + sweep)
    ctx.closePath()
    ctx.fillStyle = color
    ctx.fill()
    ctx.strokeStyle = DARK.plotBg
    ctx.lineWidth = 2
    ctx.stroke()

    const pct = (v / total) * 100
    if (pct >= 4) {
      const mid = angle + sweep / 2
      const lx = cx + Math.cos(mid) * (radius * 1.18)
      const ly = cy + Math.sin(mid) * (radius * 1.18)
      ctx.fillStyle = DARK.titleText
      ctx.font = '11px var(--font-mono, monospace)'
      ctx.textAlign = Math.cos(mid) >= 0 ? 'left' : 'right'
      ctx.fillText(`${pct.toFixed(1)}%`, lx, ly + 4)
    }
    angle += sweep
  })
}

function drawPolarGrid(
  ctx: CanvasRenderingContext2D,
  left: number,
  top: number,
  pw: number,
  ph: number,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  toX: (v: number) => number,
  toY: (v: number) => number,
) {
  ctx.save()
  ctx.beginPath()
  ctx.rect(left, top, pw, ph)
  ctx.clip()
  const cx = toX(0), cy = toY(0)
  const rMax = Math.max(Math.abs(xMin), Math.abs(xMax), Math.abs(yMin), Math.abs(yMax))
  ctx.strokeStyle = 'rgba(99,102,241,0.22)'
  ctx.lineWidth = 1
  for (let k = 1; k <= 4; k++) {
    const rk = (rMax * k) / 4
    const rx = Math.abs(toX(rk) - cx)
    const ry = Math.abs(toY(rk) - cy)
    ctx.beginPath()
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
    ctx.stroke()
  }
  for (let deg = 0; deg < 180; deg += 30) {
    const rad = (deg * Math.PI) / 180
    const dx = Math.cos(rad) * rMax, dy = Math.sin(rad) * rMax
    ctx.beginPath()
    ctx.moveTo(toX(-dx), toY(-dy))
    ctx.lineTo(toX(dx), toY(dy))
    ctx.stroke()
  }
  ctx.restore()
}

function escXml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function buildFigureSVG(
  figure: PlotFigure,
  W: number,
  H: number,
  zoom: ZoomState = null,
): string {
  const parts: string[] = []
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="monospace, sans-serif">`)
  parts.push(`<rect width="${W}" height="${H}" fill="${DARK.bg}"/>`)

  const renderPanelSVG = (axes: SubplotCell | PlotFigure, left: number, top: number, pw: number, ph: number, isMain: boolean) => {
    parts.push(`<rect x="${left}" y="${top}" width="${pw}" height="${ph}" rx="4" fill="${DARK.plotBg}" stroke="${DARK.axis}" stroke-width="1.5"/>`)
    if (axes.series.length === 1 && axes.series[0].type === 'pie') {
      const vals = axes.series[0].y.map(v => Math.max(0, Number.isFinite(v) ? v : 0))
      const total = vals.reduce((a, b) => a + b, 0)
      if (total > 0) {
        const cx = left + pw / 2, cy = top + ph / 2, r = Math.max(16, Math.min(pw, ph) * 0.38)
        let ang = -Math.PI / 2
        vals.forEach((v, idx) => {
          if (v <= 0) return
          const sw = (v / total) * Math.PI * 2
          const x1 = cx + r * Math.cos(ang), y1 = cy + r * Math.sin(ang)
          const x2 = cx + r * Math.cos(ang + sw), y2 = cy + r * Math.sin(ang + sw)
          const large = sw > Math.PI ? 1 : 0
          const col = PALETTE[idx % PALETTE.length]
          parts.push(`<path d="M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${col}" stroke="${DARK.plotBg}" stroke-width="2"/>`)
          ang += sw
        })
      }
      if (axes.title) parts.push(`<text x="${left + pw / 2}" y="${isMain ? 28 : top - 8}" fill="${DARK.titleText}" font-size="${isMain ? 15 : 12}" font-weight="bold" text-anchor="middle">${escXml(axes.title)}</text>`)
      return
    }

    const bounds = (isMain && zoom) ? zoom : computeAxesBounds(axes)
    const { xMin, xMax, yMin, yMax } = bounds
    const toX = (v: number) => left + ((v - xMin) / (xMax - xMin || 1)) * pw
    const toY = (v: number) => top + ph - ((v - yMin) / (yMax - yMin || 1)) * ph
    const baseY = Math.min(top + ph, Math.max(top, toY(0)))

    if (figure.grid) {
      const xTicks = axes.xScale === 'log' ? logScaleTicks(xMin, xMax) : niceScale(xMin, xMax, Math.max(3, Math.floor(pw / 65)))
      const yTicks = axes.yScale === 'log' ? logScaleTicks(yMin, yMax) : niceScale(yMin, yMax, Math.max(3, Math.floor(ph / 45)))
      for (const t of xTicks) {
        const px = toX(t)
        if (px >= left && px <= left + pw) {
          parts.push(`<line x1="${px.toFixed(2)}" y1="${top}" x2="${px.toFixed(2)}" y2="${top + ph}" stroke="${DARK.grid}" stroke-width="1"/>`)
          parts.push(`<text x="${px.toFixed(2)}" y="${top + ph + 16}" fill="${DARK.tick}" font-size="11" text-anchor="middle">${escXml(axes.xScale === 'log' ? formatLogTick(t) : formatTick(t))}</text>`)
        }
      }
      for (const t of yTicks) {
        const py = toY(t)
        if (py >= top && py <= top + ph) {
          parts.push(`<line x1="${left}" y1="${py.toFixed(2)}" x2="${left + pw}" y2="${py.toFixed(2)}" stroke="${DARK.grid}" stroke-width="1"/>`)
          parts.push(`<text x="${left - 6}" y="${(py + 4).toFixed(2)}" fill="${DARK.tick}" font-size="11" text-anchor="end">${escXml(axes.yScale === 'log' ? formatLogTick(t) : formatTick(t))}</text>`)
        }
      }
    }

    const clipId = `clip_${Math.round(left)}_${Math.round(top)}`
    parts.push(`<defs><clipPath id="${clipId}"><rect x="${left}" y="${top}" width="${pw}" height="${ph}"/></clipPath></defs>`)
    parts.push(`<g clip-path="url(#${clipId})">`)
    const barCount = axes.series.filter(s => s.type === 'bar').length || 1
    let barIdx = 0
    axes.series.forEach((s, i) => {
      const color = s.color || PALETTE[i % PALETTE.length]
      const lw = s.lineWidth ?? 2
      if (s.type === 'line' || s.type === 'area' || s.type === 'errorbar') {
        const segs: string[] = []
        let open = false
        for (let k = 0; k < s.x.length; k++) {
          if (!Number.isFinite(s.x[k]) || !Number.isFinite(s.y[k])) { open = false; continue }
          segs.push(`${open ? 'L' : 'M'}${toX(s.x[k]).toFixed(2)},${toY(s.y[k]).toFixed(2)}`)
          open = true
        }
        if (s.type === 'area' && s.x.length > 0) {
          parts.push(`<path d="M${toX(s.x[0]).toFixed(2)},${baseY.toFixed(2)} ${segs.join(' ').replace(/^M/, 'L')} L${toX(s.x[s.x.length - 1]).toFixed(2)},${baseY.toFixed(2)} Z" fill="${color}" fill-opacity="${s.fillAlpha ?? 0.3}"/>`)
        }
        if (segs.length > 0 && s.lineStyle !== 'none') {
          const dash = s.lineStyle === 'dashed' ? ' stroke-dasharray="8 4"' : s.lineStyle === 'dotted' ? ' stroke-dasharray="2 4"' : ''
          parts.push(`<path d="${segs.join(' ')}" fill="none" stroke="${color}" stroke-width="${lw}"${dash}/>`)
        }
        if (s.type === 'errorbar' && s.e) {
          for (let k = 0; k < s.x.length; k++) {
            const ev = Math.abs(s.e[k] ?? 0)
            if (!Number.isFinite(s.x[k]) || !Number.isFinite(s.y[k]) || !Number.isFinite(ev)) continue
            const px = toX(s.x[k]), py1 = toY(s.y[k] + ev), py2 = toY(s.y[k] - ev)
            parts.push(`<line x1="${px.toFixed(2)}" y1="${py1.toFixed(2)}" x2="${px.toFixed(2)}" y2="${py2.toFixed(2)}" stroke="${color}" stroke-width="1.4"/>`)
          }
        }
      } else if (s.type === 'scatter') {
        const r = s.markerSize ?? 4
        for (let k = 0; k < s.x.length; k++) {
          if (!Number.isFinite(s.x[k]) || !Number.isFinite(s.y[k])) continue
          parts.push(`<circle cx="${toX(s.x[k]).toFixed(2)}" cy="${toY(s.y[k]).toFixed(2)}" r="${r}" fill="${color}"/>`)
        }
      } else if (s.type === 'bar' || s.type === 'hist') {
        const totalB = s.type === 'hist' ? 1 : barCount
        const idxB = s.type === 'hist' ? 0 : barIdx++
        const bBase = s.type === 'hist' ? top + ph : baseY
        const groupW = s.x.length >= 2 ? Math.abs(toX(s.x[1]) - toX(s.x[0])) * 0.75 : pw * 0.25
        const bw = Math.max(2, groupW / totalB)
        for (let k = 0; k < s.x.length; k++) {
          const bx = toX(s.x[k]) - groupW / 2 + idxB * bw
          const by = toY(s.y[k])
          parts.push(`<rect x="${bx.toFixed(2)}" y="${Math.min(by, bBase).toFixed(2)}" width="${Math.max(1, bw - 1).toFixed(2)}" height="${Math.abs(bBase - by).toFixed(2)}" fill="${color}" fill-opacity="0.85"/>`)
        }
      } else if (s.type === 'stem') {
        for (let k = 0; k < s.x.length; k++) {
          const px = toX(s.x[k]), py = toY(s.y[k])
          parts.push(`<line x1="${px.toFixed(2)}" y1="${baseY.toFixed(2)}" x2="${px.toFixed(2)}" y2="${py.toFixed(2)}" stroke="${color}" stroke-width="${lw}"/>`)
          parts.push(`<circle cx="${px.toFixed(2)}" cy="${py.toFixed(2)}" r="3.5" fill="${color}"/>`)
        }
      } else if (s.type === 'stairs' && s.x.length >= 2) {
        const segs = [`M${toX(s.x[0]).toFixed(2)},${toY(s.y[0]).toFixed(2)}`]
        for (let k = 1; k < s.x.length; k++) {
          segs.push(`L${toX(s.x[k]).toFixed(2)},${toY(s.y[k - 1]).toFixed(2)}`)
          segs.push(`L${toX(s.x[k]).toFixed(2)},${toY(s.y[k]).toFixed(2)}`)
        }
        parts.push(`<path d="${segs.join(' ')}" fill="none" stroke="${color}" stroke-width="${lw}"/>`)
      } else if (s.type === 'quiver' && s.u && s.v) {
        for (let k = 0; k < s.x.length; k++) {
          const px0 = toX(s.x[k]), py0 = toY(s.y[k])
          const px1 = toX(s.x[k] + (s.u[k] ?? 0)), py1 = toY(s.y[k] + (s.v[k] ?? 0))
          parts.push(`<line x1="${px0.toFixed(2)}" y1="${py0.toFixed(2)}" x2="${px1.toFixed(2)}" y2="${py1.toFixed(2)}" stroke="${color}" stroke-width="1.5"/>`)
        }
      }
    })
    parts.push(`</g>`)

    if (axes.title) parts.push(`<text x="${left + pw / 2}" y="${isMain ? 28 : top - 8}" fill="${DARK.titleText}" font-size="${isMain ? 15 : 12}" font-weight="bold" text-anchor="middle">${escXml(axes.title)}</text>`)
    if (axes.xlabel) parts.push(`<text x="${left + pw / 2}" y="${isMain ? H - 8 : top + ph + 30}" fill="${DARK.text}" font-size="12" text-anchor="middle">${escXml(axes.xlabel)}</text>`)
    if (axes.ylabel) {
      const yx = isMain ? 16 : left - 34, yy = top + ph / 2
      parts.push(`<text x="${yx}" y="${yy}" fill="${DARK.text}" font-size="12" text-anchor="middle" transform="rotate(-90 ${yx} ${yy})">${escXml(axes.ylabel)}</text>`)
    }
  }

  if (figure.subplotLayout && figure.subplots && Object.keys(figure.subplots).length > 0) {
    const [nRows, nCols] = figure.subplotLayout
    const cellW = W / nCols, cellH = H / nRows
    for (let r = 0; r < nRows; r++) {
      for (let c = 0; c < nCols; c++) {
        const sub = figure.subplots[r * nCols + c + 1]
        if (!sub) continue
        const ox = c * cellW, oy = r * cellH
        const subPad = { top: sub.title ? 30 : 18, right: 16, bottom: sub.xlabel ? 34 : 24, left: sub.ylabel ? 52 : 44 }
        renderPanelSVG(sub, ox + subPad.left, oy + subPad.top, Math.max(20, cellW - subPad.left - subPad.right), Math.max(20, cellH - subPad.top - subPad.bottom), false)
      }
    }
  } else {
    const pad = { top: figure.title ? 56 : 48, right: figure.legend && figure.series.some(s => s.label) ? 140 : 24, bottom: 52, left: 64 }
    renderPanelSVG(figure, pad.left, pad.top, Math.max(40, W - pad.left - pad.right), Math.max(40, H - pad.top - pad.bottom), true)
  }

  parts.push(`</svg>`)
  return parts.join('\n')
}

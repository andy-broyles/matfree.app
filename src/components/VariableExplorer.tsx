'use client'

import { useState } from 'react'
import type { VarSummary } from '@/engine/workspace'

interface Props {
  vars: VarSummary[]
  onInspect?: (name: string) => void
  onPlot?: (code: string) => void
}

function toCsv(cells: string[][]): string {
  return cells
    .map(row => row.map(c => (c.includes(',') ? `"${c}"` : c)).join(','))
    .join('\n')
}

function toLatexBmatrix(cells: string[][]): string {
  const body = cells.map(row => '  ' + row.join(' & ')).join(' \\\\\n')
  return `\\begin{bmatrix}\n${body}\n\\end{bmatrix}`
}

export default function VariableExplorer({ vars, onInspect, onPlot }: Props) {
  const [inspecting, setInspecting] = useState<VarSummary | null>(null)
  const [copiedMode, setCopiedMode] = useState<'csv' | 'latex' | null>(null)

  const activeVar = inspecting ? (vars.find(v => v.name === inspecting.name) ?? inspecting) : null

  const copyGrid = (mode: 'csv' | 'latex') => {
    if (!activeVar?.grid) return
    const text = mode === 'csv' ? toCsv(activeVar.grid.cells) : toLatexBmatrix(activeVar.grid.cells)
    navigator.clipboard.writeText(text).then(() => {
      setCopiedMode(mode)
      setTimeout(() => setCopiedMode(null), 1600)
    }).catch(() => {})
  }

  const canPlotVar = (v: VarSummary) => {
    if (v.typeLabel !== 'double') return null
    const r = v.rows ?? 0
    const c = v.cols ?? 0
    if ((r === 1 && c > 1) || (c === 1 && r > 1)) {
      return { label: 'Plot', code: `plot(${v.name}); title('${v.name}')` }
    }
    if (r >= 2 && c >= 2) {
      return { label: 'Heatmap', code: `imagesc(${v.name}); title('${v.name}')` }
    }
    return null
  }

  if (vars.length === 0) {
    return (
      <div style={styles.empty}>
        <div style={styles.emptyIcon}>[ ]</div>
        <div style={styles.emptyText}>No variables in workspace</div>
        <div style={styles.emptyHint}>Run an assignment like A = magic(4)</div>
      </div>
    )
  }

  return (
    <>
      <div style={styles.container}>
        {vars.map(v => {
          const plotAction = onPlot ? canPlotVar(v) : null
          return (
            <div
              key={v.name}
              style={styles.cardRow}
              onClick={() => {
                if (v.grid && (v.rows ?? 0) * (v.cols ?? 0) > 1) setInspecting(v)
                else onInspect?.(v.name)
              }}
              title={v.grid && (v.rows ?? 0) * (v.cols ?? 0) > 1 ? `Click to open ${v.name} in Matrix Inspector` : `Click to print ${v.name}`}
            >
              <div style={styles.rowTop}>
                <span style={styles.tdName}>{v.name}</span>
                <span style={styles.badges}>
                  <span style={styles.sizeBadge}>{v.size}</span>
                  <span style={styles.typeBadge}>{v.typeLabel}</span>
                </span>
              </div>
              <div style={styles.tdPreview}>{v.preview}</div>
              {(v.stats || plotAction || (v.grid && (v.rows ?? 0) * (v.cols ?? 0) > 1)) && (
                <div style={styles.rowFooter} onClick={e => e.stopPropagation()}>
                  {v.stats && (
                    <span style={styles.statsText} title="Min / Mean / Max">
                      [{v.stats.min} .. {v.stats.max}] μ={v.stats.mean}
                    </span>
                  )}
                  <span style={styles.actionGroup}>
                    {v.grid && (v.rows ?? 0) * (v.cols ?? 0) > 1 && (
                      <button
                        type="button"
                        style={styles.miniBtn}
                        onClick={() => setInspecting(v)}
                      >
                        Grid
                      </button>
                    )}
                    {plotAction && onPlot && (
                      <button
                        type="button"
                        style={styles.miniBtnAccent}
                        onClick={() => onPlot(plotAction.code)}
                      >
                        {plotAction.label}
                      </button>
                    )}
                  </span>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {activeVar && activeVar.grid && (
        <div style={styles.modalOverlay} onClick={() => setInspecting(null)}>
          <div style={styles.modal} onClick={e => e.stopPropagation()}>
            <div style={styles.modalHeader}>
              <div>
                <div style={styles.modalTitleRow}>
                  <span style={styles.modalVarName}>{activeVar.name}</span>
                  <span style={styles.sizeBadge}>{activeVar.size}</span>
                  <span style={styles.typeBadge}>{activeVar.typeLabel}</span>
                </div>
                {activeVar.stats && (
                  <div style={styles.modalStats}>
                    Min: <strong>{activeVar.stats.min}</strong> · Mean: <strong>{activeVar.stats.mean}</strong> · Max: <strong>{activeVar.stats.max}</strong>
                    {activeVar.grid.truncated && ' · Showing top-left 40×40 slice'}
                  </div>
                )}
              </div>
              <div style={styles.modalActions}>
                <button type="button" style={styles.modalBtn} onClick={() => copyGrid('csv')}>
                  {copiedMode === 'csv' ? 'Copied CSV!' : 'Copy CSV'}
                </button>
                <button type="button" style={styles.modalBtn} onClick={() => copyGrid('latex')}>
                  {copiedMode === 'latex' ? 'Copied LaTeX!' : 'Copy LaTeX'}
                </button>
                {onPlot && canPlotVar(activeVar) && (
                  <button
                    type="button"
                    style={styles.modalBtnPrimary}
                    onClick={() => {
                      const act = canPlotVar(activeVar)
                      if (act) onPlot(act.code)
                      setInspecting(null)
                    }}
                  >
                    {canPlotVar(activeVar)?.label}
                  </button>
                )}
                {onInspect && (
                  <button
                    type="button"
                    style={styles.modalBtn}
                    onClick={() => {
                      onInspect(activeVar.name)
                      setInspecting(null)
                    }}
                  >
                    disp()
                  </button>
                )}
                <button type="button" style={styles.closeBtn} onClick={() => setInspecting(null)} aria-label="Close">
                  ×
                </button>
              </div>
            </div>

            <div style={styles.gridScroll}>
              <table style={styles.gridTable}>
                <thead>
                  <tr>
                    <th style={styles.cornerTh}>#</th>
                    {activeVar.grid.cells[0]?.map((_, cIdx) => (
                      <th key={cIdx} style={styles.colTh}>{cIdx + 1}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {activeVar.grid.cells.map((row, rIdx) => (
                    <tr key={rIdx}>
                      <th style={styles.rowTh}>{rIdx + 1}</th>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} style={styles.gridTd}>{cell}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

const styles: Record<string, React.CSSProperties> = {
  container: { display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontFamily: 'var(--font-mono, monospace)' },
  empty: { padding: '24px 12px', textAlign: 'center' },
  emptyIcon: { fontSize: 16, color: 'var(--text-muted)', marginBottom: 6, fontFamily: 'var(--font-mono)', opacity: 0.5 },
  emptyText: { color: 'var(--text-muted)', fontSize: 12, marginBottom: 4 },
  emptyHint: { color: 'var(--text-muted)', fontSize: 11, opacity: 0.7, fontFamily: 'var(--font-mono)' },
  cardRow: {
    padding: '7px 9px',
    borderRadius: 6,
    border: '1px solid var(--border)',
    background: 'var(--bg)',
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  },
  rowTop: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 },
  tdName: { color: 'var(--accent-light)', fontWeight: 700, fontSize: 12.5 },
  badges: { display: 'inline-flex', gap: 4, alignItems: 'center' },
  sizeBadge: { fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'var(--bg-elevated)', color: 'var(--text-muted)' },
  typeBadge: { fontSize: 10, color: 'var(--text-muted)', fontStyle: 'italic' },
  tdPreview: { color: 'var(--text)', fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  rowFooter: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4, marginTop: 2 },
  statsText: { fontSize: 10, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  actionGroup: { display: 'inline-flex', gap: 4, marginLeft: 'auto' },
  miniBtn: {
    background: 'var(--bg-elevated)',
    border: '1px solid var(--border)',
    color: 'var(--text-muted)',
    borderRadius: 4,
    padding: '1px 6px',
    fontSize: 10,
    cursor: 'pointer',
    fontFamily: 'var(--font-sans)',
  },
  miniBtnAccent: {
    background: 'var(--accent-glow)',
    border: '1px solid var(--accent)',
    color: 'var(--accent-light)',
    borderRadius: 4,
    padding: '1px 6px',
    fontSize: 10,
    cursor: 'pointer',
    fontFamily: 'var(--font-sans)',
    fontWeight: 600,
  },
  modalOverlay: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(0, 0, 0, 0.62)',
    zIndex: 1100,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
    backdropFilter: 'blur(3px)',
  },
  modal: {
    width: 'min(860px, 94vw)',
    maxHeight: '82vh',
    background: 'var(--bg-card)',
    border: '1px solid var(--border)',
    borderRadius: 12,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    boxShadow: '0 24px 64px rgba(0,0,0,0.45)',
  },
  modalHeader: {
    padding: '12px 16px',
    borderBottom: '1px solid var(--border)',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    flexWrap: 'wrap',
  },
  modalTitleRow: { display: 'flex', alignItems: 'center', gap: 8 },
  modalVarName: { fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 700, color: 'var(--accent-light)' },
  modalStats: { fontSize: 12, color: 'var(--text-muted)', marginTop: 4 },
  modalActions: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  modalBtn: {
    background: 'var(--bg-elevated)',
    border: '1px solid var(--border)',
    color: 'var(--text)',
    padding: '5px 10px',
    borderRadius: 6,
    fontSize: 12,
    cursor: 'pointer',
  },
  modalBtnPrimary: {
    background: 'var(--accent)',
    border: 'none',
    color: '#fff',
    padding: '6px 12px',
    borderRadius: 6,
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
  closeBtn: {
    background: 'none',
    border: 'none',
    color: 'var(--text-muted)',
    fontSize: 20,
    cursor: 'pointer',
    padding: '0 6px',
    lineHeight: 1,
  },
  gridScroll: { flex: 1, overflow: 'auto' },
  gridTable: { borderCollapse: 'collapse', width: 'max-content', minWidth: '100%', fontFamily: 'var(--font-mono)', fontSize: 12 },
  cornerTh: {
    position: 'sticky',
    top: 0,
    left: 0,
    zIndex: 3,
    background: 'var(--bg-elevated)',
    borderBottom: '1px solid var(--border)',
    borderRight: '1px solid var(--border)',
    padding: '6px 10px',
    color: 'var(--text-muted)',
    fontSize: 11,
  },
  colTh: {
    position: 'sticky',
    top: 0,
    zIndex: 2,
    background: 'var(--bg-elevated)',
    borderBottom: '1px solid var(--border)',
    borderRight: '1px solid var(--border)',
    padding: '6px 12px',
    color: 'var(--text-muted)',
    fontWeight: 600,
    textAlign: 'right',
    fontSize: 11,
  },
  rowTh: {
    position: 'sticky',
    left: 0,
    zIndex: 1,
    background: 'var(--bg-elevated)',
    borderRight: '1px solid var(--border)',
    borderBottom: '1px solid var(--border)',
    padding: '5px 10px',
    color: 'var(--text-muted)',
    fontWeight: 600,
    textAlign: 'right',
    fontSize: 11,
  },
  gridTd: {
    padding: '5px 12px',
    borderBottom: '1px solid var(--border)',
    borderRight: '1px solid var(--border)',
    textAlign: 'right',
    color: 'var(--text)',
    whiteSpace: 'nowrap',
  },
}
